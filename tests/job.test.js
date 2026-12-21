'use strict';
// content.js working through a Magic ReWrite job: the settings, the parts one by one, the second
// round in a second tab, and what the app and the user are told when something goes wrong.
const test = require('node:test');
const assert = require('node:assert/strict');
const { Browser, HUMANIZER_URL } = require('./support/browser.js');
const { MagicRewrite } = require('./support/magic-rewrite.js');
const { red, green } = require('./support/humanizer.js');

const GONE = 'Magic ReWrite is no longer waiting for this text.';
const LIMIT = 'Humanization limit reached. Try again at 5:45 AM (19h 2m).';
const words = (n) => Array(n).fill('word').join(' ');

function start(jobOptions, page = {}, nextPage = {}) {
  const app = new MagicRewrite(jobOptions);
  const browser = new Browser({ app, nextPage });
  const tab = browser.openTab(app.url, page);
  const finished = (count = 1) => browser.clock.until(() => browser.notifications.length >= count, 'the job to finish');
  return { app, browser, tab, page: tab.page, finished };
}
// Reports without the "working" ones, short enough to compare.
const results = (app) => app.reports.filter((r) => r.state !== 'working').map((r) => [r.index, r.state, r.pass, r.text ?? r.message]);
const told = (browser) => browser.notifications.map((n) => [n.title, n.message]);

test('each part is humanized on its own and goes back as soon as it is finished', async () => {
  const { app, browser, tab, page, finished } = start({ parts: ['One here.', 'Two here.\n\nThree here.'] });
  assert.equal(tab.url, HUMANIZER_URL); // a reload must not send the job again
  await browser.clock.until(() => app.reports.length >= 2, 'the first part');
  assert.equal(page.humanized.length, 1);
  await finished();
  assert.deepEqual(page.humanized.map((h) => h.text), ['One here.', 'Two here.\n\nThree here.']);
  assert.deepEqual(results(app), [[0, 'done', 1, 'Reworded: One here.'], [1, 'done', 1, 'Reworded: Two here.\n\nReworded: Three here.']]);
  assert.deepEqual(told(browser), [['Humanization complete', 'Sent 2 of 2 parts back to Magic ReWrite.']]);
});

test('an old result on the page is not mistaken for the new one', async () => {
  const { app, page, finished } = start({ parts: ['One here.'] }, { result: [green('From before.')], delayMs: 30000 });
  await finished();
  assert.equal(page.humanized.length, 1);
  assert.deepEqual(results(app), [[0, 'done', 1, 'Reworded: One here.']]);
});

test('the model and level the app asked for are chosen, by name, before each part', async () => {
  const { page, finished } = start(
    { parts: ['One here.', 'Two here.'], settings: { model: 'pro', level: 10 } },
    { version: '6', humanize: (text, n) => { if (n === 1) { page.level = 3; page.drawSettings(); } return [green(text + n)]; } },
  );
  await finished();
  assert.deepEqual(page.humanized.map((h) => [h.model, h.level]), [['pro', 10], ['pro', 10]]);
});

test('Level 1 is not taken for Level 10', async () => {
  const { page, finished } = start({ parts: ['One here.'], settings: { level: 1 } });
  await finished();
  assert.equal(page.humanized[0].level, 1);
});

test('settings that cannot be chosen fail every part and spend nothing', async () => {
  const failsWith = async (settings, pageOptions, change = () => {}) => {
    const { app, browser, page, finished } = start({ parts: ['One here.', 'Two here.'], settings }, pageOptions);
    change(page);
    await finished();
    assert.equal(page.humanized.length, 0);
    const [[, state, , message], second] = results(app);
    assert.deepEqual([state, second], ['error', [1, 'error', undefined, message]]);
    assert.deepEqual(told(browser), [['Humanization stopped', message]]);
    return message;
  };
  assert.match(await failsWith({ model: 'pro' }, { plan: 'Free' }), /^Ghost Pro is not available on this StealthWriter plan\./);
  assert.equal(await failsWith({ model: 'pro' }, {}, (p) => { p.stuckSettings = true; }), 'Could not switch the Humanizer to Ghost Pro.');
  assert.equal(await failsWith({ level: 9 }, {}, (p) => { p.stuckSettings = true; }), 'Could not set the Humanizer to level 9.');
  assert.equal(await failsWith({}, {}, (p) => p.settings.replaceChildren()), 'Ghost Mini is not on the Humanizer page.');
});

test('the unchanged-sentence step runs when the app asks for it', async () => {
  const text = 'This one came back as it was.';
  const page = { humanize: () => [green(text)], alternatives: { [text]: [[['Original', text, 'emerald'], ['Option 1', 'New.', 'emerald']]] } };
  const on = start({ parts: [text], settings: { checkOriginal: true } }, page);
  await on.finished();
  assert.equal(on.app.reports.at(-1).text, 'New.');
  const off = start({ parts: [text] }, page);
  await off.finished();
  assert.equal(off.app.reports.at(-1).text, text);
});

test('a sentence that stays red makes the part partial, with its text', async () => {
  const { app, browser, finished } = start({ parts: ['One here.'] }, {
    humanize: () => [red('Bad.'), ' ', green('Good.')], alternatives: { 'Bad.': [[['Option 1', 'No.', 'red']]] },
  });
  await finished();
  assert.deepEqual(results(app), [[0, 'partial', 1, 'Bad. Good.']]);
  assert.deepEqual(told(browser), [['Humanization complete', 'Sent the text back to Magic ReWrite.']]);
});

test('a part that fails does not stop the next one', async () => {
  const { app, browser, finished } = start({ parts: [words(1001), 'Two here.'] }, { plan: 'Free', limit: 10 });
  await finished();
  assert.deepEqual(results(app).map((r) => r.slice(0, 2)), [[0, 'error'], [1, 'done']]);
  assert.match(app.reports[1].message, /^This text has 1,001 words\./);
  assert.deepEqual(told(browser), [['Humanization incomplete', 'Sent 1 of 2 parts back to Magic ReWrite. The rest failed.']]);
});

test('the daily limit fails the parts after it as well, without trying them', async () => {
  const { app, browser, page, finished } = start({ parts: ['One here.', 'Two here.', 'Three here.'] }, { used: 9, limit: 10 });
  await finished();
  assert.deepEqual(results(app), [[0, 'done', 1, 'Reworded: One here.'], [1, 'error', undefined, LIMIT], [2, 'error', undefined, LIMIT]]);
  assert.equal(app.reports.filter((r) => r.state === 'working').length, 2);
  assert.equal(page.humanized.length, 1);
  assert.deepEqual(told(browser), [['Humanization incomplete', `Sent 1 of 3 parts back to Magic ReWrite. ${LIMIT}`]]);
});

test('Stop ends the whole job, and Start is ignored while it runs', async () => {
  const { app, browser, tab, page, finished } = start({ parts: ['One here.', 'Two here.'] });
  await browser.clock.until(() => page.humanized.length === 1, 'the first press of Humanize');
  await browser.ask(tab, 'sw-start');
  await browser.ask(tab, 'sw-stop');
  await finished();
  assert.deepEqual(results(app), [[0, 'error', undefined, 'Stopped in StealthWriter.'], [1, 'error', undefined, 'Stopped in StealthWriter.']]);
  assert.equal(page.humanized.length, 1);
});

test('Stop between two parts counts too', async () => {
  const { app, browser, tab, page, finished } = start({ parts: ['One here.', 'Two here.'] });
  app.onReport = (r) => { if (r.state === 'done') browser.ask(tab, 'sw-stop'); };
  await finished();
  assert.equal(page.humanized.length, 1);
  assert.deepEqual(results(app)[1], [1, 'error', undefined, 'Stopped in StealthWriter.']);
});

test('regression: a job arriving in a tab where a run was stopped is still done', async () => {
  const app = new MagicRewrite({ parts: ['One here.'] });
  const browser = new Browser({ app });
  const tab = browser.openTab(HUMANIZER_URL, { input: 'Mine.' });
  await browser.ask(tab, 'sw-start');
  await browser.ask(tab, 'sw-stop');
  await browser.finish();
  browser.changeHash(tab, app.url);
  await browser.clock.until(() => browser.notifications.length, 'the job to finish');
  assert.deepEqual(results(app), [[0, 'done', 1, 'Reworded: One here.']]);
});

test('a job arriving during a run is not started, and leaves the address clean', async () => {
  const app = new MagicRewrite({ parts: ['One here.'] });
  const browser = new Browser({ app });
  const tab = browser.openTab(HUMANIZER_URL, { input: 'Mine.' });
  await browser.ask(tab, 'sw-start');
  browser.changeHash(tab, app.url);
  await browser.finish();
  assert.equal(tab.url, HUMANIZER_URL);
  assert.equal(app.requests.length, 0);
});

test('an app that is not there any more is said to the user', async () => {
  const app = new MagicRewrite({ parts: ['One here.'] });
  app.running = false;
  const browser = new Browser({ app });
  browser.openTab(app.url);
  await browser.clock.until(() => browser.notifications.length, 'the job to finish');
  assert.deepEqual(told(browser), [['Humanization stopped', 'Could not get the text from Magic ReWrite. Press Invoke Extension in the app again.']]);
});

test('an editor that takes a while is waited for; one that never comes fails every part', async () => {
  const slow = start({ parts: ['One here.'] }, { readyAfterMs: 20000 });
  await slow.finished();
  assert.equal(results(slow.app)[0][1], 'done');

  const never = start({ parts: ['One here.', 'Two here.'] }, { readyAfterMs: Infinity });
  await never.finished();
  const why = 'The StealthWriter Humanizer did not open.';
  assert.deepEqual(results(never.app), [[0, 'error', undefined, why], [1, 'error', undefined, why]]);
  assert.deepEqual(told(never.browser), [['Humanization stopped', why]]);
});

test('regression: a result the app did not take is not announced as sent, and the job ends there', async () => {
  const { app, browser, page, finished } = start({ parts: ['One here.', 'Two here.'] });
  app.onReport = () => app.close(); // the document is closed while the first part is humanized
  await finished();
  assert.deepEqual(told(browser), [['Humanization stopped', GONE]]);
  assert.equal(page.humanized.length, 1);
});

// ---------- two rounds ----------
const twice = (parts, settings) => ({ parts, settings: { passes: 2, ...settings } });

test('two rounds: the first tab keeps its results, a second one works from them and reports', async () => {
  const { app, browser, page, finished } = start(twice(['One here.', 'Two here.'], { model: 'pro', level: 7 }));
  await finished();
  assert.equal(browser.tabs.length, 2);
  const second = browser.tabs[1];
  assert.equal(second.url, HUMANIZER_URL);
  assert.deepEqual(page.humanized.map((h) => h.text), ['One here.', 'Two here.']);
  assert.deepEqual(second.page.humanized, [
    { text: 'Reworded: One here.', model: 'pro', level: 7 }, { text: 'Reworded: Two here.', model: 'pro', level: 7 },
  ]);
  assert.deepEqual(app.reports.map((r) => [r.index, r.state, r.pass]), [
    [0, 'working', 1], [1, 'working', 1], [0, 'working', 2], [0, 'done', 2], [1, 'working', 2], [1, 'done', 2],
  ]);
  assert.equal(app.reports[3].text, 'Reworded: Reworded: One here.');
  assert.deepEqual(told(browser), [['Humanization complete', 'Sent 2 of 2 parts back to Magic ReWrite.']]);
  assert.ok(browser.statuses.some((s) => s.message === 'First round done. The second is running in the new tab.'));
});

test('a part that failed in the first round is an error; the others still get their second', async () => {
  const { app, browser, finished } = start(twice([words(1001), 'Two here.']), { plan: 'Free' }, { plan: 'Free' });
  await finished();
  assert.deepEqual(results(app).map((r) => r.slice(0, 3)), [[0, 'error', undefined], [1, 'done', 2]]);
  assert.deepEqual(told(browser), [['Humanization complete', 'Sent the text back to Magic ReWrite.']]);
});

test('a second round that fails gives the app the first result, marked as such', async () => {
  const { app, browser, finished } = start(twice(['One here.']), {}, { used: 10, limit: 10 });
  await finished();
  assert.deepEqual(app.reports.at(-1), { index: 0, state: 'partial', pass: 1, text: 'Reworded: One here.', message: LIMIT });
  assert.deepEqual(told(browser), [['Humanization incomplete', `A part went back to Magic ReWrite with only the first round done. ${LIMIT}`]]);
});

test("regression: the reason given for a part's failed second round is that part's own", async () => {
  // The first part grows past the Free plan's 1,000 words in round one; the second part is fine.
  const humanize = (text) => [green(text === 'One here.' ? words(1001) : 'Fine.')];
  const { app, browser, finished } = start(twice(['One here.', 'Two here.']), { humanize }, { plan: 'Free' });
  await finished();
  assert.deepEqual(results(app).map((r) => r.slice(0, 3)), [[0, 'partial', 1], [1, 'done', 2]]);
  assert.deepEqual(told(browser), [['Humanization incomplete',
    "A part went back to Magic ReWrite with only the first round done. This text has 1,001 words. StealthWriter's Free plan takes up to 1,000 per run."]]);
});

test('a second tab that does not open or does not start: the first results go back', async () => {
  const closed = start(twice(['One here.']));
  closed.browser.refuseTabs = true;
  await closed.finished();
  assert.deepEqual(results(closed.app), [[0, 'partial', 1, 'Reworded: One here.']]);
  assert.deepEqual(told(closed.browser), [['Humanization incomplete',
    "Sent the first round's result back to Magic ReWrite. The second StealthWriter tab did not open."]]);

  const late = start(twice(['One here.']), {}, { loadMs: 90000 });
  await late.finished(2);
  assert.deepEqual(results(late.app), [[0, 'partial', 1, 'Reworded: One here.']]);
  assert.deepEqual(told(late.browser), [
    ['Humanization incomplete', "Sent the first round's result back to Magic ReWrite. The second StealthWriter tab did not start."],
    ['Humanization stopped', 'Could not get the first result from the other StealthWriter tab.'], // it came after all, too late
  ]);
  assert.equal(late.browser.tabs[1].page.humanized.length, 0);
});

test('Stop while waiting for the second tab withdraws the job', async () => {
  const { app, browser, tab, finished } = start(twice(['One here.']), {}, { loadMs: Infinity });
  await browser.clock.until(() => browser.tabs.length === 2, 'the second tab');
  await browser.ask(tab, 'sw-stop');
  await finished();
  assert.equal(app.reports.at(-1).message, 'Stopped in StealthWriter.');
});

test('a second round spends nothing once the app has stopped waiting', async () => {
  const { app, browser, finished } = start(twice(['One here.']));
  await browser.clock.until(() => browser.tabs[1]?.page, 'the second tab');
  app.close();
  await finished();
  assert.equal(browser.tabs[1].page.humanized.length, 0);
  assert.deepEqual(told(browser), [['Humanization stopped', GONE]]);
});

test('regression: a first result the app did not take is not announced as sent either', async () => {
  const { app, browser, finished } = start(twice(['One here.']));
  browser.refuseTabs = true;
  app.onReport = () => app.close();
  await finished();
  assert.deepEqual(told(browser), [['Humanization stopped', GONE]]);
});
