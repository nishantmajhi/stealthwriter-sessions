'use strict';
// The extension's side of the agreement with the Magic ReWrite desktop app. The other side is
// extension.go there. A test failing here means the two no longer understand each other: the app
// has to change with it.
const test = require('node:test');
const assert = require('node:assert/strict');
const { Browser, HUMANIZER_URL } = require('./support/browser.js');
const { MagicRewrite } = require('./support/magic-rewrite.js');
const { red } = require('./support/humanizer.js');

const TOKEN = '0123456789abcdef0123456789abcdef';
const BASE = `http://127.0.0.1:50123/mrw/job/${TOKEN}`;
const job = { port: 50123, token: TOKEN };

test('a job, from the address to the last report, exactly as it goes over the wire', async () => {
  const app = new MagicRewrite({ parts: [{ index: 0, text: 'First part here.' }, { index: 2, text: 'Third part here.' }] });
  assert.equal(app.url, `https://stealthwriter.ai/dashboard/humanizer#mrw=50123.${TOKEN}`);
  const browser = new Browser({ app });
  browser.openTab(app.url, { humanize: (text, n) => [n === 1 ? { text: `Better: ${text}`, color: 'emerald' } : red('Still red.')] });
  await browser.clock.until(() => browser.notifications.length, 'the job to finish');

  const post = (body) => ({ method: 'POST', url: `${BASE}/report`, headers: { 'Content-Type': 'application/json' }, body });
  assert.deepEqual(app.requests.map((r) => ({ ...r, body: r.body && JSON.parse(r.body) })), [
    { method: 'GET', url: BASE, headers: {}, body: undefined },
    post({ index: 0, state: 'working', pass: 1 }),
    post({ index: 0, state: 'done', pass: 1, text: 'Better: First part here.', message: 'All 1 sentences are green.' }),
    post({ index: 2, state: 'working', pass: 1 }),
    post({ index: 2, state: 'partial', pass: 1, text: 'Still red.', message: '1 sentence stayed red after 5 tries each.' }),
  ]);
  assert.equal(app.reports.length, 4); // the app accepted every one
});

test('a part that failed is reported as an error with the reason and no text', async () => {
  const app = new MagicRewrite({ parts: ['One part.'], settings: { model: 'pro' } });
  const browser = new Browser({ app });
  browser.openTab(app.url, { plan: 'Free' });
  await browser.clock.until(() => browser.notifications.length, 'the job to finish');
  assert.deepEqual(JSON.parse(app.requests.at(-1).body), {
    index: 0, state: 'error',
    message: 'Ghost Pro is not available on this StealthWriter plan. Open the job in the browser signed in to a paid plan, or set Magic ReWrite to Free.',
  });
});

test('the job address: a port the app can have and a 32-digit hex token', async () => {
  const picks = async (hash) => {
    const app = new MagicRewrite({ parts: ['Text.'] });
    app.fetch = async (url) => { app.requests.push(url); throw new TypeError('Failed to fetch'); };
    const browser = new Browser({ app });
    const tab = browser.openTab(HUMANIZER_URL + hash);
    await browser.clock.settle();
    return { asked: app.requests, url: tab.url };
  };
  for (const [hash, port] of [[`#mrw=1024.${TOKEN}`, 1024], [`#mrw=65535.${TOKEN}`, 65535], [`#x=1&mrw=50123.${TOKEN}`, 50123]]) {
    assert.deepEqual(await picks(hash), { asked: [`http://127.0.0.1:${port}/mrw/job/${TOKEN}`], url: HUMANIZER_URL }, hash);
  }
  for (const hash of ['', '#pricing', `#mrw=80.${TOKEN}`, `#mrw=50123.${TOKEN}0`, `#mrw=50123.${TOKEN.toUpperCase()}`, '#mrw=50123.', `#xmrw=50123.${TOKEN}`]) {
    assert.deepEqual(await picks(hash), { asked: [], url: HUMANIZER_URL + hash }, `not a job: ${hash}`);
  }
  assert.deepEqual((await picks(`#mrw=1023.${TOKEN}`)).asked, []);
  assert.deepEqual((await picks(`#mrw=65536.${TOKEN}`)).asked, []);
});

test('the background script asks only 127.0.0.1, and only for a port and token of the right form', async () => {
  const app = new MagicRewrite({ parts: ['Text.'] });
  const browser = new Browser({ app });
  const tab = browser.openTab(HUMANIZER_URL);
  for (const bad of [{ port: 80 }, { port: 65536 }, { port: 50123.5 }, { port: '50123' }, { port: undefined },
    { token: `${TOKEN}/../x` }, { token: TOKEN.slice(1) }, { token: undefined }]) {
    for (const type of ['mrw-job', 'mrw-report']) {
      assert.deepEqual(await browser.send({ type, ...job, report: {}, ...bad }, tab), { error: 'Not a Magic ReWrite job.' });
    }
  }
  assert.equal(app.requests.length, 0);
});

test('only a StealthWriter tab may ask for a job, send a report or hand a job over', async () => {
  const app = new MagicRewrite({ parts: ['Text.'] });
  const browser = new Browser({ app });
  const open = (url) => browser.openTab(url, {}, { scripted: false });
  const no = [undefined, ...['https://example.com/', 'https://stealthwriter.ai.example.com/', 'http://stealthwriter.ai/', 'https://notstealthwriter.ai/'].map(open)];
  const count = browser.tabs.length;
  for (const type of ['mrw-job', 'mrw-report', 'mrw-second-open', 'mrw-second-take', 'mrw-second-taken', 'mrw-second-cancel']) {
    for (const tab of no) assert.equal(await browser.send({ type, ...job, report: {} }, tab), undefined, `${type} from ${tab?.url}`);
  }
  assert.equal(app.requests.length, 0);
  assert.equal(browser.tabs.length, count);
  for (const url of [HUMANIZER_URL, 'https://app.stealthwriter.ai/dashboard/humanizer']) {
    assert.deepEqual(await browser.send({ type: 'mrw-job', ...job }, open(url)), { job: app.job });
  }
});

test('an answer that is not a job is refused', async () => {
  const good = { app: 'magic-rewrite', parts: [{ index: 0, text: 'x' }], settings: { model: 'mini', level: 8 } };
  const ask = async (answer) => {
    const browser = new Browser({ app: { fetch: async () => ({ ok: true, json: async () => answer }) } });
    return browser.send({ type: 'mrw-job', ...job }, browser.openTab(HUMANIZER_URL));
  };
  assert.deepEqual(await ask(good), { job: good });
  assert.deepEqual(await ask({ ...good, settings: { model: 'pro', level: 10 } }), { job: { ...good, settings: { model: 'pro', level: 10 } } });
  for (const bad of [{ app: 'other' }, { app: undefined }, { parts: null }, { parts: {} }, { settings: undefined },
    { settings: { model: 'max', level: 8 } }, { settings: { model: 'mini', level: 0 } }, { settings: { model: 'mini', level: 11 } }, { settings: { model: 'mini' } }]) {
    assert.deepEqual(await ask({ ...good, ...bad }), { error: 'Not a Magic ReWrite job.' }, JSON.stringify(bad));
  }
});

test('an app that refuses or is not there is an answer, not an exception', async () => {
  const app = new MagicRewrite({ parts: ['Text.'] });
  const browser = new Browser({ app });
  const tab = browser.openTab(HUMANIZER_URL);
  const report = { index: 0, state: 'working' };
  assert.deepEqual(await browser.send({ type: 'mrw-report', ...job, report }, tab), { ok: true });
  app.close();
  assert.deepEqual(await browser.send({ type: 'mrw-job', ...job }, tab), { error: 'Magic ReWrite answered 404.' });
  assert.deepEqual(await browser.send({ type: 'mrw-report', ...job, report }, tab), { ok: false });
  app.running = false;
  assert.deepEqual(await browser.send({ type: 'mrw-job', ...job }, tab), { error: 'Failed to fetch' });
  assert.deepEqual(await browser.send({ type: 'mrw-report', ...job, report }, tab), { error: 'Failed to fetch' });
});
