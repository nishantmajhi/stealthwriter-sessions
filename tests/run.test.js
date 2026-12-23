'use strict';
// content.js: one run on a Humanizer page, as the popup starts it. Humanize when there is no
// result, then red sentences, then unchanged ones when asked, then dashes.
const test = require('node:test');
const assert = require('node:assert/strict');
const { Browser, HUMANIZER_URL } = require('./support/browser.js');
const { red, green } = require('./support/humanizer.js');

const EM = String.fromCharCode(0x2014);
const EN = String.fromCharCode(0x2013);

const onPage = (page) => {
  const browser = new Browser();
  const tab = browser.openTab(HUMANIZER_URL, page);
  return { browser, tab, page: tab.page };
};
const texts = (page) => page.result.filter((s) => typeof s !== 'string').map((s) => s.text);

// ---------- humanizing ----------
test('with no result it humanizes the input and ends green', async () => {
  const { browser, tab, page } = onPage({ input: 'One here. Two here.' });
  const end = await browser.run(tab);
  assert.deepEqual(page.humanized.map((h) => h.text), ['One here. Two here.']);
  assert.equal(page.text, 'Reworded: One here. Reworded: Two here.');
  assert.deepEqual([end.state, end.message, end.green, end.total, end.humanized], ['done', 'All 2 sentences are green.', 2, 2, true]);
  assert.deepEqual(browser.notifications.map((n) => [n.title, n.message]), [['Humanization complete', 'All 2 sentences are green.']]);
});

test('with a result already there it does not spend a humanization', async () => {
  const { browser, tab, page } = onPage({ input: 'One here.', result: [green('Done already.')] });
  const end = await browser.run(tab);
  assert.equal(page.humanized.length, 0);
  assert.deepEqual([end.state, end.humanized], ['done', false]);
});

test('an empty input is an error, not a press of Humanize', async () => {
  const { browser, tab, page } = onPage({ input: '  \n ' });
  const end = await browser.run(tab);
  assert.deepEqual([end.state, end.message], ['error', 'Insert your text into the input box first.']);
  assert.equal(page.humanized.length, 0);
  assert.equal(browser.notifications[0].title, 'Humanization stopped');
});

test('a page without the editor is an error', async () => {
  const { browser, tab } = onPage({ readyAfterMs: Infinity });
  assert.equal((await browser.run(tab)).message, 'Humanizer not found on this page.');
});

test('a used-up day is found before pressing Humanize, with the reset time', async () => {
  const { browser, tab, page } = onPage({ input: 'One here.', used: 10, limit: 10 });
  const end = await browser.run(tab);
  assert.deepEqual([end.state, end.message], ['error', 'Humanization limit reached. Try again at 5:45 AM (19h 2m).']);
  assert.equal(page.humanized.length, 0);
});

test('without a reset time on the page the message leaves it out', async () => {
  const { browser, tab } = onPage({ input: 'One here.', used: 10, limit: 10, resets: 'resets soon' });
  assert.equal((await browser.run(tab)).message, 'Humanization limit reached.');
});

test("StealthWriter's own limit window is caught and dismissed when the numbers are stale", async () => {
  const { browser, tab, page } = onPage({ input: 'One here.', used: 3, limit: 10, refuse: true });
  const end = await browser.run(tab);
  assert.deepEqual([end.state, end.message], ['error', 'Humanization limit reached. Try again at 5:45 AM (19h 2m).']);
  assert.equal(page.document.querySelector('[role="alertdialog"]'), null);
});

test('unknown usage does not stop a run', async () => {
  const failed = onPage({ input: 'One here.', used: 10, limit: 10, usageFails: true });
  assert.equal((await failed.browser.run(failed.tab)).state, 'done');
  const noLimit = onPage({ input: 'One here.', used: 10, limit: 0 });
  assert.equal((await noLimit.browser.run(noLimit.tab)).state, 'done');
});

test('the Free plan takes 1,000 words and no more; other plans are not checked', async () => {
  const words = (n) => Array(n).fill('word').join(' ');
  const run = async (n, plan) => {
    const { browser, tab, page } = onPage({ input: words(n), plan });
    return [(await browser.run(tab)).message, page.humanized.length];
  };
  assert.deepEqual(await run(1000, 'Free'), ['All 1 sentences are green.', 1]);
  assert.deepEqual(await run(1001, 'Free'), ["This text has 1,001 words. StealthWriter's Free plan takes up to 1,000 per run.", 0]);
  assert.deepEqual(await run(1001, 'Starter'), ['All 1 sentences are green.', 1]);
});

test('a Humanize button that is off is an error', async () => {
  const { browser, tab, page } = onPage({ input: 'One here.' });
  page.button.disabled = true;
  assert.equal((await browser.run(tab)).message, 'Humanize is unavailable right now.');
});

test('a result that never comes times out after two minutes', async () => {
  const { browser, tab } = onPage({ input: 'One here.', delayMs: 1e9 });
  const from = browser.clock.now;
  assert.equal((await browser.run(tab)).message, 'Timed out waiting for the humanized result.');
  const took = browser.clock.now - from;
  assert.ok(took >= 120000 && took < 125000, `${took} ms`);
});

// ---------- red sentences ----------
test('a red sentence gets a green option, a dash-free one first, never Original or a copy of it', async () => {
  const { browser, tab, page } = onPage({
    result: [red('Bad one here.'), ' ', green('Fine.')],
    alternatives: { 'Bad one here.': [[
      ['Original', 'The input.', 'emerald'],
      ['Option 1', '  the   INPUT. ', 'emerald'],
      ['Option 2', 'Still red.', 'red'],
      ['Option 3', `Green ${EM} with a dash.`, 'emerald'],
      ['Option 4', 'Green and plain.', 'emerald'],
    ]] },
  });
  const end = await browser.run(tab);
  assert.deepEqual(page.chosen, [{ from: 'Bad one here.', to: 'Green and plain.' }]);
  assert.equal(page.text, 'Green and plain. Fine.');
  assert.deepEqual([end.state, end.stats.redStart, end.stats.fixed, end.stats.newAlts], ['done', 1, 1, 0]);
});

test('a green option with a dash is taken when it is the only green one', async () => {
  const { browser, tab, page } = onPage({
    result: [red('Bad.')],
    alternatives: { 'Bad.': [[['Option 1', `Green ${EN} dashed.`, 'emerald']]] },
  });
  const end = await browser.run(tab);
  assert.equal(page.text, `Green ${EN} dashed.`);
  assert.equal(end.message, 'All 1 sentences are green. 1 still contains dashes.');
});

test('with no green option it asks for new alternatives until there is one', async () => {
  const none = [['Original', 'Bad.', 'red'], ['Option 1', 'No.', 'red']];
  const { browser, tab, page } = onPage({
    result: [red('Bad.')], alternatives: { 'Bad.': [none, none, [['Option 1', 'Yes.', 'emerald']]] },
  });
  const end = await browser.run(tab);
  assert.equal(page.text, 'Yes.');
  assert.deepEqual([page.generated, end.stats.newAlts, end.state], [2, 2, 'done']);
  assert.ok(browser.statuses.some((s) => s.step.attempt === 2 && s.message === 'No green option, requesting new alternatives (2/5)...'));
});

test('it gives up after 5 rounds, leaves the sentence, and goes on to the next', async () => {
  const { browser, tab, page } = onPage({
    result: [red('Bad.'), ' ', red('Worse.')],
    alternatives: { 'Bad.': [[['Option 1', 'No.', 'red']]], 'Worse.': [[['Option 1', 'Yes.', 'emerald']]] },
  });
  const end = await browser.run(tab);
  assert.equal(page.generated, 5);
  assert.equal(page.text, 'Bad. Yes.');
  assert.deepEqual(page.windows, ['Bad.', 'Worse.']);
  assert.deepEqual([end.state, end.message, end.skipped], ['partial', '1 sentence stayed red after 5 tries each.', 1]);
  assert.equal(page.document.querySelector('[role="dialog"]'), null);
});

test('every red sentence is fixed, two with the same text included', async () => {
  const { browser, tab, page } = onPage({
    result: [red('Same.'), ' ', red('Same.'), '\n\n', red('Other.')],
    alternatives: { 'Same.': [[['Option 1', 'New.', 'emerald']]], 'Other.': [[['Option 1', 'New too.', 'emerald']]] },
  });
  const end = await browser.run(tab);
  assert.equal(page.text, 'New. New.\n\nNew too.');
  assert.deepEqual([end.stats.redStart, end.stats.fixed, end.message], [3, 3, 'All 3 sentences are green.']);
});

test('regression: a sentence that stays red whatever is chosen is given up on, not tried for ever', async () => {
  const { browser, tab, page } = onPage({
    result: [red('Bad.'), ' ', green('Fine.')], ignoreChoice: true,
    alternatives: { 'Bad.': [[['Option 1', 'Yes.', 'emerald']]] },
  });
  const end = await browser.run(tab);
  assert.equal(page.chosen.length, 5);
  assert.deepEqual([end.state, end.stats.fixed, end.message], ['partial', 0, '1 sentence stayed red after 5 tries each.']);
});

test('regression: options that turn red once chosen do not keep the run from the dashes', async () => {
  const dashed = `Green ${EM} dashed.`;
  const { browser, tab, page } = onPage({
    result: [red('Bad 0.'), ' ', green(dashed)],
    alternatives: { [dashed]: [[['Option 1', 'Plain.', 'emerald']]] },
  });
  // The page takes each option, then colours its text red.
  for (let i = 0; i < 50; i++) page.alternatives[`Bad ${i}.`] = [[['Option 1', `Bad ${i + 1}.`, 'emerald']]];
  const draw = page.drawResult.bind(page);
  page.drawResult = () => {
    for (const s of page.result) if (/^Bad/.test(s.text)) s.color = 'red';
    draw();
  };
  const end = await browser.run(tab);
  assert.deepEqual(texts(page), ['Bad 5.', 'Plain.']);
  assert.deepEqual([end.state, end.stats.fixed, end.stats.dashesRemoved], ['partial', 0, 1]);
});

test('skipRed leaves the red sentences and does the steps after them', async () => {
  const dashed = `Green ${EM} dashed.`;
  const same = 'This one came back unchanged.';
  const { browser, tab, page } = onPage({
    input: same,
    result: [red('Bad.'), ' ', green(same), ' ', green(dashed)],
    alternatives: {
      'Bad.': [[['Option 1', 'Yes.', 'emerald']]],
      [same]: [[['Original', same, 'emerald'], ['Option 1', 'New words.', 'emerald']]],
      [dashed]: [[['Option 1', 'Plain.', 'emerald']]],
    },
  });
  const end = await browser.run(tab, { skipRed: true, checkOriginal: true });
  assert.deepEqual(texts(page), ['Bad.', 'New words.', 'Plain.']);
  assert.deepEqual([end.state, end.message], ['partial', '1 red sentence left to fix.']);
});

// ---------- unchanged sentences ----------
const LONG = 'This sentence came back as it was.';
const unchangedPage = () => ({
  input: `Heading Two Words. ${LONG} Something else.`,
  result: [green('Heading Two Words.'), ' ', green(LONG), ' ', green('Quite different now, all of it.')],
  alternatives: {
    [LONG]: [[['Original', LONG, 'emerald'], ['Option 1', LONG, 'emerald']], [['Original', LONG, 'emerald'], ['Option 1', 'It reads anew.', 'emerald']]],
  },
});

test('unchanged sentences are left alone unless asked for', async () => {
  const { browser, tab, page } = onPage(unchangedPage());
  const end = await browser.run(tab);
  assert.deepEqual([page.windows, end.unchanged, end.checkOriginal, end.state], [[], 0, false, 'done']);
});

test('asked for, a green sentence of 4 or more words still as in the input is replaced', async () => {
  const { browser, tab, page } = onPage(unchangedPage());
  const end = await browser.run(tab, { checkOriginal: true });
  assert.deepEqual(page.windows, [LONG]); // not the 3-word heading
  assert.deepEqual(texts(page), ['Heading Two Words.', 'It reads anew.', 'Quite different now, all of it.']);
  assert.deepEqual([end.stats.unchangedStart, end.stats.replaced, end.unchanged, end.message], [1, 1, 0, 'All 3 sentences are green.']);
});

test('an unchanged sentence with no other green option is tried once and counted at the end', async () => {
  const { browser, tab, page } = onPage({
    ...unchangedPage(), alternatives: { [LONG]: [[['Original', LONG, 'emerald'], ['Option 1', 'No.', 'red']]] },
  });
  const end = await browser.run(tab, { checkOriginal: true });
  assert.deepEqual([page.windows.length, page.generated], [1, 5]);
  assert.deepEqual([end.state, end.unchanged, end.message], ['done', 1, 'All 3 sentences are green. 1 sentence still reads as the original.']);
});

test('a sentence the window does not confirm as the original is not touched', async () => {
  const { browser, tab, page } = onPage({
    ...unchangedPage(), alternatives: { [LONG]: [[['Original', 'Another sentence.', 'emerald'], ['Option 1', 'New.', 'emerald']]] },
  });
  await browser.run(tab, { checkOriginal: true });
  assert.deepEqual([page.windows, page.chosen, page.generated], [[LONG], [], 0]);
});

// ---------- dashes ----------
test('a green sentence with a dash is swapped only for a green one without', async () => {
  const dashed = `Green ${EM} dashed.`;
  const { browser, tab, page } = onPage({
    result: [green(dashed), ' ', green('Well-known hyphens stay.')],
    alternatives: { [dashed]: [
      [['Option 1', `Other ${EN} dash.`, 'emerald'], ['Option 2', 'Plain but red.', 'red']],
      [['Option 1', 'Plain and green.', 'emerald']],
    ] },
  });
  const end = await browser.run(tab);
  assert.deepEqual(texts(page), ['Plain and green.', 'Well-known hyphens stay.']);
  assert.deepEqual([page.windows.length, end.stats.dashStart, end.stats.dashesRemoved, end.dashed], [1, 1, 1, 0]);
});

test('dashes that cannot be removed are tried once each and counted at the end', async () => {
  const [a, b] = [`One ${EM} dash.`, `Two ${EN} dash.`];
  const none = [[['Option 1', 'No.', 'red']]];
  const { browser, tab, page } = onPage({ result: [green(a), ' ', green(b)], alternatives: { [a]: none, [b]: none } });
  const end = await browser.run(tab);
  assert.deepEqual(page.windows, [a, b]);
  assert.deepEqual([end.state, end.message], ['done', 'All 2 sentences are green. 2 still contain dashes.']);
});

// ---------- stopping, timing, pasting ----------
test('Stop ends the run, closes the window it had open, and sends no notification', async () => {
  const { browser, tab, page } = onPage({ result: [red('Bad.')], alternatives: { 'Bad.': [[['Option 1', 'No.', 'red']]] } });
  await browser.ask(tab, 'sw-start');
  await browser.clock.until(() => page.generated === 2, 'the second round');
  const { status } = await browser.ask(tab, 'sw-stop');
  assert.equal(status.state, 'stopping');
  await browser.finish();
  assert.deepEqual([browser.lastStatus.state, browser.lastStatus.message], ['idle', 'Stopped.']);
  assert.equal(page.document.querySelector('[role="dialog"]'), null);
  assert.equal(browser.notifications.length, 0);
  assert.equal(page.generated, 2);
});

test('a second Start during a run does nothing', async () => {
  const { browser, tab, page } = onPage({ input: 'One here.' });
  await browser.ask(tab, 'sw-start');
  await browser.clock.pass(1000);
  await browser.ask(tab, 'sw-start');
  await browser.finish();
  await browser.clock.pass(60000);
  assert.equal(page.humanized.length, 1);
  assert.equal(browser.notifications.length, 1);
});

test('waits go through the background script, and through the page when that is gone', async () => {
  const { browser, tab } = onPage({ input: 'One here.' });
  assert.equal((await browser.run(tab)).state, 'done');
  assert.ok(browser.sleeps > 5);

  const alone = onPage({ input: 'One here.' });
  alone.browser.stopBackground();
  assert.equal((await alone.browser.run(alone.tab)).state, 'done');
});

test('pasted text reaches React, and not during a run', async () => {
  const { browser, tab, page } = onPage({});
  const { page: info } = await browser.ask(tab, 'sw-paste', { text: 'Pasted text.' });
  assert.equal(page.input, 'Pasted text.');
  assert.deepEqual(info, { onHumanizer: true, hasResult: false, hasInput: true, limit: null });
  await browser.ask(tab, 'sw-start');
  await browser.ask(tab, 'sw-paste', { text: 'Too late.' });
  assert.equal(page.input, 'Pasted text.');
});

// ---------- what the popup is told ----------
test('the page check reports what is there', async () => {
  const check = async (page) => {
    const { browser, tab } = onPage(page);
    return (await browser.ask(tab, 'sw-ping')).page;
  };
  assert.deepEqual(await check({ readyAfterMs: Infinity }), { onHumanizer: false, hasResult: false, hasInput: false, limit: null });
  assert.deepEqual(await check({}), { onHumanizer: true, hasResult: false, hasInput: false, limit: null });
  assert.deepEqual(await check({ input: 'x', plan: 'Free', used: 10, limit: 10 }), {
    onHumanizer: true, hasResult: false, hasInput: true,
    limit: { resetAt: '5:45 AM', resetIn: '19h 2m', allowance: 10, plan: 'Free' },
  });
  // With a result to fix the quota does not matter, so it is not looked up.
  assert.equal((await check({ result: [red('Bad.')], used: 10, limit: 10 })).limit, null);
});

test('sentences are counted by colour, dashes only among the green', async () => {
  const { browser, tab } = onPage({
    result: [red(`Red ${EM} one.`), ' ', green(`Green ${EM} one.`), ' ', green('Plain.')],
  });
  const { status } = await browser.ask(tab, 'sw-ping');
  assert.deepEqual([status.state, status.total, status.green, status.dashed], ['idle', 3, 2, 1]);
});

test('an outcome is forgotten once the result on the page is another one', async () => {
  const { browser, tab, page } = onPage({ result: [green('One.')] });
  await browser.run(tab);
  assert.equal((await browser.ask(tab, 'sw-ping')).status.state, 'done');
  page.show([green('One.'), ' ', red('Two.')]);
  const { status } = await browser.ask(tab, 'sw-ping');
  assert.deepEqual([status.state, status.message, status.total, status.green], ['idle', 'Ready', 2, 1]);
});

test('the page script injected twice runs once', async () => {
  const { browser, tab } = onPage({});
  browser.injectContent(tab);
  assert.equal(tab.messages.listeners.length, 1);
});
