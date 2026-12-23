'use strict';
// popup.js: which screen it shows for which page, what its buttons do, and how it follows a run.
// It talks to the real content.js in a stand-in tab.
const test = require('node:test');
const assert = require('node:assert/strict');
const { Browser, HUMANIZER_URL } = require('./support/browser.js');
const { MagicRewrite } = require('./support/magic-rewrite.js');
const { red, green } = require('./support/humanizer.js');

const EM = String.fromCharCode(0x2014);

async function open(page = {}, { url = HUMANIZER_URL, tab: tabOptions, change, ...popupOptions } = {}) {
  const browser = new Browser();
  const tab = browser.openTab(url, page, tabOptions);
  change?.(browser, tab);
  const popup = await browser.openPopup(popupOptions);
  return { browser, tab, page: tab.page, popup };
}
const closed = (popup) => popup.closed;

// ---------- which screen ----------
test('it tells StealthWriter and its Humanizer from every other address', async () => {
  const { popup } = await open();
  const kind = (url) => popup.call('classify', url);
  for (const url of [undefined, '', 'https://example.com/dashboard/humanizer', 'https://stealthwriter.ai.example.com/dashboard/humanizer', 'https://www.stealthwriter.ai/', 'chrome://extensions']) {
    assert.equal(kind(url), 'other', url);
  }
  for (const url of ['https://stealthwriter.ai/', 'https://app.stealthwriter.ai/dashboard', 'https://stealthwriter.ai/pricing?x=/dashboard/humanizer']) {
    assert.equal(kind(url), 'stealthwriter', url);
  }
  for (const url of [HUMANIZER_URL, 'https://app.stealthwriter.ai/dashboard/humanizer?x=1#y']) assert.equal(kind(url), 'humanizer', url);
});

test('anywhere else it offers to open the Humanizer in a new tab', async () => {
  const { browser, popup } = await open({}, { url: 'https://example.com/', tab: { scripted: false } });
  assert.equal(popup.heading, 'Not available on this page');
  await popup.press('Open Humanizer');
  assert.deepEqual([browser.tabs.length, browser.tabs[1].url, closed(popup)], [2, HUMANIZER_URL, true]);
});

test('elsewhere on StealthWriter it takes this tab there', async () => {
  const { browser, tab, popup } = await open({}, { url: 'https://stealthwriter.ai/pricing' });
  assert.equal(popup.heading, 'Open the Humanizer');
  await popup.press('Go to Humanizer');
  assert.deepEqual([browser.tabs.length, tab.url], [1, HUMANIZER_URL]);
});

test('a page still loading is waited for', async () => {
  const { tab, popup } = await open({ input: 'One.' }, { change: (_, t) => { t.status = 'loading'; } });
  assert.equal(popup.heading, 'Page is loading...');
  tab.status = 'complete';
  popup.tabs.onUpdated.listeners.forEach((fn) => fn(tab.id, { status: 'complete' }));
  await popup.browser.clock.settle();
  assert.equal(popup.heading, 'Result is empty');
});

test('a tab from before the extension was installed gets the page script', async () => {
  const { tab, popup } = await open({ input: 'One.' }, { tab: { scripted: false } });
  assert.deepEqual([...popup.injected], ['content.js']);
  assert.equal(tab.messages.listeners.length, 1);
  assert.equal(popup.heading, 'Result is empty');
});

test('a page that cannot be reached offers a reload', async () => {
  const { tab, popup } = await open({}, { tab: { scripted: false }, change: (b) => { b.refuseScripts = true; } });
  assert.equal(popup.heading, "Can't reach the page");
  await popup.press('Reload page');
  assert.equal(tab.reloaded, true);
});

test('an address of the Humanizer without its editor says so', async () => {
  assert.equal((await open({ readyAfterMs: Infinity })).popup.heading, 'Humanizer not found');
});

test('with an empty input box it offers the clipboard, and says when that holds no text', async () => {
  const { popup, page } = await open({}, { clipboard: 'Copied text.' });
  assert.equal(popup.heading, 'No text detected');
  await popup.press('Paste from clipboard');
  assert.equal(page.input, 'Copied text.');
  assert.deepEqual([popup.heading, popup.labels, closed(popup)], ['Result is empty', ['Humanize & fix'], false]);

  for (const clipboard of ['  \n', new Error('Read permission denied.')]) {
    const empty = await open({}, { clipboard });
    await empty.popup.press('Paste from clipboard');
    assert.match(empty.popup.text, /Your recent copy was not a text/);
    assert.equal(empty.page.input, '');
  }
});

test('a used-up day shows the plan, the reset time and how long that is', async () => {
  const { popup } = await open({ input: 'One.', plan: 'Free', used: 10, limit: 10 });
  assert.match(popup.text, /^Daily humanization limit reached Your free plan allows 10 humanizations a day\. Resets at 5:45 AM in 19h 2m/);
  assert.deepEqual(popup.labels, ['Close this tab']);
});

test('a used-up day does not get in the way of fixing a result', async () => {
  const { popup } = await open({ result: [red('Bad.')], used: 10, limit: 10 });
  assert.deepEqual(popup.labels, ['Fix 1 red sentence', 'Check for unchanged sentences']);
});

test('the button names what there is to do', async () => {
  const label = async (...result) => (await open({ result })).popup.labels;
  assert.deepEqual(await label(red('Bad.'), red('Bad too.'), green('Fine.')), ['Fix 2 red sentences', 'Check for unchanged sentences']);
  assert.deepEqual(await label(green(`A ${EM} b.`), green('Fine.')), ['Remove dashes from 1 sentence']);
  assert.deepEqual(await label(green('Fine.')), ['Check for unchanged sentences']);
});

// ---------- following a run ----------
test('it follows a run from the first step to the summary, and stays open', async () => {
  const { browser, popup } = await open({
    input: 'One here.', humanize: () => [red('Bad.'), ' ', green('Good.')],
    alternatives: { 'Bad.': [[['Option 1', 'No.', 'red']], [['Option 1', 'Yes.', 'emerald']]] },
  });
  await popup.press('Humanize & fix');
  assert.deepEqual([popup.pill, popup.labels, closed(popup)], ['Running', ['Stop'], false]);
  assert.match(popup.text, /Humanize text Waiting for StealthWriter/);
  assert.doesNotMatch(popup.text, /Replace unchanged sentences/); // not part of this run
  await browser.finish();
  const seen = (re) => assert.ok(popup.screens.some((s) => re.test(s)), String(re));
  seen(/1 of 2 sentences green 1 green 1 red Humanize text Done Fix red sentences Sentence 1 of 1 Remove dashes/);
  seen(/Sentence 1 of 1 . asking for new alternatives \(1\/5\)/);
  assert.equal(popup.pill, 'Complete');
  assert.match(popup.text, /All 2 sentences are green No red sentences and no dashes left\. This run Red sentences fixed 1 Dashes removed 0 New alternatives requested 1/);
});

test('Check for unchanged sentences adds that step to the run', async () => {
  const text = 'This one came back as it was.';
  const { browser, page, popup } = await open({
    input: text, result: [green(text)], alternatives: { [text]: [[['Original', text, 'emerald'], ['Option 1', 'New words here now.', 'emerald']]] },
  });
  await popup.press('Check for unchanged sentences');
  assert.match(popup.text, /Replace unchanged sentences/);
  await browser.finish();
  assert.equal(page.text, 'New words here now.');
  assert.match(popup.text, /Your sentence is green No red sentences, no dashes and no unchanged sentences left\. This run Red sentences fixed 0 Unchanged sentences replaced 1 Dashes removed 0/);
  assert.deepEqual(popup.labels, []);
});

test('Stop shows that it is stopping, then what is left', async () => {
  const { browser, popup } = await open({ result: [red('Bad.')], alternatives: { 'Bad.': [[['Option 1', 'No.', 'red']]] } });
  await popup.press('Fix 1 red sentence');
  await popup.press('Stop');
  assert.deepEqual([popup.pill, popup.labels], ['Stopping', []]);
  await browser.finish();
  assert.match(popup.text, /Stopped\. 1 red sentence left to fix\./);
  assert.deepEqual(popup.labels, ['Fix 1 red sentence', 'Check for unchanged sentences']);
});

test('sentences that stayed red can be tried again', async () => {
  const { browser, popup } = await open({ result: [red('Bad.')], alternatives: { 'Bad.': [[['Option 1', 'No.', 'red']]] } });
  await popup.press('Fix 1 red sentence');
  await browser.finish();
  assert.equal(popup.pill, 'Incomplete');
  assert.match(popup.text, /1 sentence stayed red after 5 rounds/);
  assert.deepEqual(popup.labels, ['Try 1 red sentence again', 'Check for unchanged sentences']);
});

test('with red sentences left, dashes and unchanged sentences can go ahead without them', async () => {
  const [dashed, same] = [`Green ${EM} dashed.`, 'This one came back as it was.'];
  const { browser, page, popup } = await open({
    input: same, result: [red('Bad.'), ' ', red('Worse.'), ' ', green(dashed), ' ', green(same)],
    alternatives: {
      [dashed]: [[['Option 1', 'Plain.', 'emerald']]],
      [same]: [[['Original', same, 'emerald'], ['Option 1', 'New words here now.', 'emerald']]],
    },
  });
  // One next step at a time, in green beside a red Fix button.
  assert.deepEqual(popup.labels, ['Fix 2 red sentences', 'Remove dashes from 1 sentence']);
  const styles = () => [...popup.html.matchAll(/class="btn (\w+)"/g)].map((m) => m[1]);
  assert.deepEqual(styles(), ['danger', 'primary']);
  await popup.press('Remove dashes from 1 sentence');
  assert.doesNotMatch(popup.text, /Fix red sentences/);
  await browser.finish();
  assert.equal(page.text, `Bad. Worse. Plain. ${same}`);
  assert.match(popup.text, /2 red sentences left\..*This run Dashes removed 1 New/);
  assert.deepEqual(popup.labels, ['Try 2 red sentences again', 'Check for unchanged sentences']);
  await popup.press('Check for unchanged sentences');
  await browser.finish();
  assert.equal(page.text, 'Bad. Worse. Plain. New words here now.');
  assert.deepEqual(popup.labels, ['Try 2 red sentences again']);
  assert.deepEqual(styles(), ['primary']);
});

test('a dash that could not be removed does not hold back the unchanged check', async () => {
  const dashed = `Green ${EM} dashed.`;
  const { browser, popup } = await open({
    result: [red('Bad.'), ' ', green(dashed)], alternatives: { [dashed]: [[['Option 1', 'No.', 'red']]] },
  });
  await popup.press('Remove dashes from 1 sentence');
  await browser.finish();
  assert.deepEqual(popup.labels, ['Try 1 red sentence again', 'Check for unchanged sentences']);
  await popup.press('Check for unchanged sentences');
  await browser.finish();
  assert.deepEqual(popup.labels, ['Try 1 red sentence again', 'Remove dashes from 1 sentence']);
});

test('a run that failed says why and can be tried again; the daily limit cannot', async () => {
  const failed = await open({ input: 'One here.', delayMs: 1e9 });
  await failed.popup.press('Humanize & fix');
  await failed.browser.finish();
  assert.match(failed.popup.text, /The run didn't finish Timed out waiting for the humanized result\./);
  assert.deepEqual(failed.popup.labels, ['Try again']);

  const limited = await open({ input: 'One here.', used: 3, limit: 10, refuse: true });
  await limited.popup.press('Humanize & fix');
  await limited.browser.finish();
  assert.match(limited.popup.text, /^Daily humanization limit reached StealthWriter stopped the run before humanizing\. Resets at 5:45 AM in 19h 2m/);
  assert.deepEqual(limited.popup.labels, []);
});

test('opened during a Magic ReWrite job it shows the run that is going on', async () => {
  const app = new MagicRewrite({ parts: ['One here.'] });
  const browser = new Browser({ app });
  const tab = browser.openTab(app.url, {});
  await browser.clock.until(() => tab.page.humanized.length, 'the first press of Humanize');
  const popup = await browser.openPopup();
  assert.deepEqual([popup.pill, popup.labels], ['Running', ['Stop']]);
});

test('it ignores runs in other tabs', async () => {
  const { browser, popup } = await open({ result: [green('Mine.')] });
  const before = popup.html;
  const other = browser.openTab(HUMANIZER_URL, { input: 'Theirs.' }, { active: false });
  await browser.ask(other, 'sw-start');
  await browser.finish();
  assert.equal(popup.html, before);
});

test('switching to another tab checks that one', async () => {
  const { browser, popup } = await open({ result: [red('Bad.')] });
  browser.openTab('https://example.com/', {}, { scripted: false });
  popup.tabs.onActivated.listeners.forEach((fn) => fn({}));
  await browser.clock.settle();
  assert.equal(popup.heading, 'Not available on this page');
});

// ---------- drawing ----------
test('text from the page cannot become markup', async () => {
  const { popup } = await open();
  assert.equal(popup.call('esc', '<img src=x onerror="a&b">'), '&lt;img src=x onerror=&quot;a&amp;b&quot;&gt;');
  assert.equal(popup.call('esc', null), '');
  popup.call('showLimit', { resetAt: '<b>', resetIn: '<i>', allowance: 3, plan: '<u>' });
  assert.doesNotMatch(popup.html, /<b>|<i>|<u>/);
});

test('the progress bar splits green into clean, unchanged and dashed', async () => {
  const { popup } = await open();
  const html = popup.call('progress', { total: 10, green: 8, unchanged: 1, dashed: 2 });
  assert.deepEqual([...html.matchAll(/<b class="(\w)" style="flex-grow:(\d+)">/g)].map((m) => [m[1], +m[2]]), [['g', 5], ['u', 1], ['d', 2], ['r', 2]]);
  assert.match(popup.call('progress', { total: 1, green: 1 }), /of 1 sentence green/);
});

test('the reset time card copes with a time it cannot split', async () => {
  const { popup } = await open();
  const text = (...a) => popup.call('resetPanel', ...a).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  assert.equal(text('5:45 am', '19h 2m'), 'Resets at 5:45 AM in 19h 2m');
  assert.equal(text('17:45', ''), 'Resets at 17:45');
  assert.equal(text('noon', ''), 'Resets at noon');
});
