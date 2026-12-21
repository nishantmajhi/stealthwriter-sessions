'use strict';
// background.js: the timer, the notification, the hand-over to a second tab.
// Its requests to Magic ReWrite are in protocol.test.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const { Browser, HUMANIZER_URL } = require('./support/browser.js');

const elapsed = async (browser, msg) => {
  const from = browser.clock.now;
  let answer;
  browser.send(msg).then((a) => { answer = a; });
  await browser.clock.until(() => answer !== undefined, 'the reply');
  assert.equal(answer, true);
  return browser.clock.now - from;
};

test('a sleep is answered after the time asked for, and never more than a minute', async () => {
  const browser = new Browser();
  assert.equal(await elapsed(browser, { type: 'sw-sleep', ms: 300 }), 300);
  assert.equal(await elapsed(browser, { type: 'sw-sleep', ms: -5 }), 0);
  assert.equal(await elapsed(browser, { type: 'sw-sleep', ms: 10 * 60000 }), 60000);
});

test('a finished run gives one notification, titled by how it ended', async () => {
  const browser = new Browser();
  const tab = browser.openTab(HUMANIZER_URL);
  for (const state of ['done', 'partial', 'error', 'something else']) {
    await browser.send({ type: 'sw-finished', status: { state, message: `It is ${state}.` } }, tab);
  }
  assert.deepEqual(browser.notifications.map((n) => [n.title, n.message]), [
    ['Humanization complete', 'It is done.'],
    ['Humanization incomplete', 'It is partial.'],
    ['Humanization stopped', 'It is error.'],
    ['StealthWriter Sessions', 'It is something else.'],
  ]);
  await browser.send({ type: 'sw-finished', status: { state: 'done', message: 'From no tab.' } });
  assert.equal(browser.notifications.length, 4);
});

test('clicking the notification brings its tab and window back', async () => {
  const browser = new Browser();
  const tab = browser.openTab(HUMANIZER_URL, {}, { windowId: 7 });
  const other = browser.openTab('https://example.com/', {}, { scripted: false });
  await browser.send({ type: 'sw-finished', status: { state: 'done', message: 'Done.' } }, tab);
  assert.equal(other.active, true);

  const [{ id }] = browser.notifications;
  for (const fn of browser.notificationClicked.listeners) await fn(id);
  assert.equal(tab.active, true);
  assert.deepEqual(browser.focused, [7]);
  assert.equal(browser.notifications.length, 0);

  browser.tabs = [other]; // the tab was closed: nothing to bring back, and no error
  for (const fn of browser.notificationClicked.listeners) await fn(id);
  assert.deepEqual(browser.focused, [7]);
});

test('the second tab opens beside the first, on the same site, in front only if the first was', async () => {
  const browser = new Browser({ nextPage: { loadMs: Infinity } });
  const first = browser.openTab('https://app.stealthwriter.ai/dashboard/humanizer', {}, { windowId: 3 });
  browser.openTab('https://example.com/', {}, { windowId: 3, scripted: false });

  const { tabId } = await browser.send({ type: 'mrw-second-open', job: {} }, first);
  const second = browser.tabs[1];
  assert.equal(second.id, tabId);
  assert.equal(second.url, 'https://app.stealthwriter.ai/dashboard/humanizer#mrw-second');
  assert.deepEqual([second.windowId, second.openerTabId, second.active], [3, first.id, false]);
});

test('a handed-over job is given once, to the tab it was meant for', async () => {
  const browser = new Browser({ nextPage: { loadMs: Infinity } });
  const first = browser.openTab(HUMANIZER_URL);
  const stranger = browser.openTab(HUMANIZER_URL);
  const job = { port: 50123, token: 'x', parts: [{ index: 0, text: 'One.' }], settings: {} };
  const { tabId } = await browser.send({ type: 'mrw-second-open', job }, first);
  const second = browser.tabs.find((t) => t.id === tabId);

  const taken = () => browser.send({ type: 'mrw-second-taken', tabId }, first);
  assert.deepEqual(await taken(), { taken: false });
  assert.deepEqual(await browser.send({ type: 'mrw-second-take' }, stranger), {});
  assert.deepEqual(await browser.send({ type: 'mrw-second-take' }, second), { job });
  assert.deepEqual(await browser.send({ type: 'mrw-second-take' }, second), {});
  assert.deepEqual(await taken(), { taken: true });
  assert.deepEqual(await taken(), { taken: false }); // told once, then forgotten
});

test('a job that was withdrawn cannot be taken any more', async () => {
  const browser = new Browser({ nextPage: { loadMs: Infinity } });
  const first = browser.openTab(HUMANIZER_URL);
  const { tabId } = await browser.send({ type: 'mrw-second-open', job: {} }, first);
  const second = browser.tabs.find((t) => t.id === tabId);
  assert.deepEqual(await browser.send({ type: 'mrw-second-cancel', tabId }, first), { taken: false });
  assert.deepEqual(await browser.send({ type: 'mrw-second-take' }, second), {});
});

test('a tab that cannot be opened is an error in the answer', async () => {
  const browser = new Browser();
  const first = browser.openTab(HUMANIZER_URL);
  browser.refuseTabs = true;
  assert.deepEqual(await browser.send({ type: 'mrw-second-open', job: {} }, first), { error: 'Tabs cannot be created right now.' });
});
