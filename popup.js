const HUMANIZER_URL = 'https://stealthwriter.ai/dashboard/humanizer';
const BUSY = ['humanizing', 'running', 'stopping'];
const MAX_RETRIES = 5;

const $ = (id) => document.getElementById(id);
let tabId = null;
let busy = false;
let lastPage = null;
let actions = {}; // button id -> handler, for whatever is on screen

// ---------- small helpers ----------
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

const ICONS = {
  info: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/></svg>',
  warn: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3 2 20h20L12 3z"/><path d="M12 10v4M12 17h.01"/></svg>',
  bad: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="m9 9 6 6M15 9l-6 6"/></svg>',
  ok: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12 5 5 9-10"/></svg>',
  loading: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M12 3a9 9 0 1 0 9 9"/></svg>',
  play: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>',
  stop: '<svg viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="6" width="12" height="12" rx="2"/></svg>',
  paste: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="8" y="3" width="8" height="4" rx="1"/><path d="M8 5H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2"/></svg>',
};

// ---------- building blocks ----------
// A button; `run` is called on click. The popup closes afterwards unless `run` returns false.
function button(style, label, run, icon = '') {
  const id = `b${Object.keys(actions).length}`;
  actions[id] = run;
  return `<button id="${id}" class="btn ${style}">${icon ? ICONS[icon] : ''}${esc(label)}</button>`;
}

const notice = (kind, title, text) =>
  `<div class="notice"><div class="tile ${kind}">${ICONS[kind]}</div>
   <div><h2>${esc(title)}</h2>${text ? `<p>${esc(text)}</p>` : ''}</div></div>`;

function progress(status) {
  const { total, green, dashed = 0, unchanged = 0 } = status;
  const red = total - green;
  const clean = green - dashed - unchanged;
  const seg = (cls, n) => (n ? `<b class="${cls}" style="flex-grow:${n}"></b>` : '');
  const legend = [
    `<span class="g">${clean} green</span>`,
    unchanged && `<span class="u">${unchanged} green but unchanged</span>`,
    dashed && `<span class="d">${dashed} green with dashes</span>`,
    red && `<span class="r">${red} red</span>`,
  ].filter(Boolean).join('');
  return `<div class="ratio"><strong>${green}</strong><span>of ${plural(total, 'sentence')} green</span></div>
    <div class="bar">${seg('g', clean)}${seg('u', unchanged)}${seg('d', dashed)}${seg('r', red)}</div>
    <div class="legend">${legend}</div>`;
}

// Step tracker: Humanize text, Fix red sentences, Replace unchanged sentences (only when the run
// checks for them: Magic ReWrite with highlighted text), Remove dashes.
function steps(status) {
  const order = ['humanize', 'fix', 'original', 'dashes'];
  const current = order.indexOf(status.phase);
  const { index, of, attempt } = status.step || {};
  const asking = attempt ? ` · asking for new alternatives (${attempt}/${MAX_RETRIES})` : '';
  const stats = status.stats || {};

  const rows = [
    ['Humanize text', {
      now: 'Waiting for StealthWriter...',
      done: status.humanized ? 'Done' : 'Skipped, result already there',
    }],
    ['Fix red sentences', {
      now: `Sentence ${index} of ${of}${asking}`,
      done: stats.redStart ? `${stats.fixed} of ${stats.redStart} fixed` : 'Nothing to fix',
    }],
    ['Replace unchanged sentences', {
      now: `Sentence ${index} of ${of}${asking}`,
      done: stats.unchangedStart ? `${stats.replaced} of ${stats.unchangedStart} replaced` : 'None left unchanged',
    }],
    ['Remove dashes', {
      now: `Sentence ${index} of ${of}${asking}`,
      done: stats.dashStart ? `${stats.dashesRemoved} of ${stats.dashStart} replaced` : 'Nothing to replace',
    }],
  ];
  if (status.skipRed) rows[1] = null;
  if (!status.checkOriginal) rows[2] = null;
  return `<ol class="steps">${rows.map((row, i) => {
    if (!row) return '';
    const [title, sub] = row;
    const state = i > current ? 'pending' : i === current ? 'now' : 'done';
    const text = state === 'pending' ? '' : sub[state];
    return `<li class="${state}"><span class="dot"></span><div><div class="t">${title}</div>${text ? `<div class="s">${esc(text)}</div>` : ''}</div></li>`;
  }).join('')}</ol>`;
}

// Reset time card: small label, the time large (AM/PM smaller), countdown as a chip.
function resetPanel(at, inText) {
  const [, clock, ampm] = String(at).match(/^(\d{1,2}:\d{2})\s*([AP]M)?$/i) || [null, at, ''];
  return `<div class="reset"><div><div class="label">Resets at</div>
    <div class="time">${esc(clock)}${ampm ? `<small>${esc(ampm.toUpperCase())}</small>` : ''}</div></div>
    ${inText ? `<span class="in">in ${esc(inText)}</span>` : ''}</div>`;
}

function render(pill, html) {
  $('pill').hidden = !pill;
  if (pill) {
    $('pill').className = `pill ${pill[0]}`;
    $('pillText').textContent = pill[1];
  }
  $('view').innerHTML = html;
  for (const [id, run] of Object.entries(actions)) {
    const el = $(id);
    if (el) el.onclick = async () => { if ((await run()) !== false) window.close(); };
  }
}

// A screen that explains itself (no pill): icon, heading, explanation, optional action.
function showNotice(kind, title, text, actionHtml = '') {
  actions = {};
  const body = notice(kind, title, text) + (typeof actionHtml === 'function' ? actionHtml() : actionHtml);
  render(null, body);
}

// ---------- page detection ----------
function classify(url) {
  if (!url) return 'other'; // no host permission => not StealthWriter
  const u = new URL(url);
  if (!/^(app\.)?stealthwriter\.ai$/.test(u.hostname)) return 'other';
  return u.pathname.startsWith('/dashboard/humanizer') ? 'humanizer' : 'stealthwriter';
}

async function ping() {
  try {
    return await chrome.tabs.sendMessage(tabId, { type: 'sw-ping' });
  } catch {
    // Tab was open before the extension was installed/reloaded: inject and retry once.
    try {
      await chrome.scripting.executeScript({ target: { tabId }, files: ['content.js'] });
      return await chrome.tabs.sendMessage(tabId, { type: 'sw-ping' });
    } catch {
      return null;
    }
  }
}

let shownMain = false;
async function refresh() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  tabId = tab?.id ?? null;
  const kind = classify(tab?.url);

  if (kind === 'other') {
    return showNotice('info', 'Not available on this page', 'This extension only works on the StealthWriter.',
      () => `<div class="actions">${button('inverted', 'Open Humanizer', () => chrome.tabs.create({ url: HUMANIZER_URL }))}</div>`);
  }
  if (kind === 'stealthwriter') {
    return showNotice('info', 'Open the Humanizer', "You're on StealthWriter, but this extension only runs on the Humanizer page.",
      () => `<div class="actions">${button('inverted', 'Go to Humanizer', () => chrome.tabs.update(tabId, { url: HUMANIZER_URL }))}</div>`);
  }
  if (tab.status !== 'complete') {
    shownMain = false;
    return showNotice('loading', 'Page is loading...', 'Waiting for the Humanizer to finish loading.');
  }

  // The page check can take a moment (it looks up today's usage), so say what is happening.
  // Only when nothing else is on screen yet, so a live run view never flickers.
  if (!shownMain) showNotice('loading', 'Checking this page', "Reading your text and today's humanization usage...");
  const res = await ping();
  if (!res) {
    shownMain = false;
    return showNotice('warn', "Can't reach the page", 'Reload the Humanizer tab and try again.',
      () => `<div class="actions">${button('inverted', 'Reload page', () => chrome.tabs.reload(tabId))}</div>`);
  }
  const idle = !BUSY.includes(res.status.state);
  if (!res.page.onHumanizer && idle) {
    shownMain = false;
    return showNotice('warn', 'Humanizer not found',
      "The Humanizer editor isn't on this page. Make sure you're signed in to StealthWriter.");
  }
  // With no result to fix, a used-up daily quota blocks everything else.
  if (!res.page.hasResult && res.page.limit && idle) {
    shownMain = false;
    return showLimit(res.page.limit);
  }
  if (!res.page.hasResult && !res.page.hasInput && idle) {
    shownMain = false;
    return showNoText();
  }
  showMain(res.status, res.page);
}

function showLimit({ resetAt, resetIn, allowance, plan }) {
  const text = allowance
    ? `Your ${plan ? plan.toLowerCase() + ' ' : ''}plan allows ${plural(allowance, 'humanization')} a day.`
    : 'You have used all of today\'s humanizations.';
  showNotice('warn', 'Daily humanization limit reached', text, () =>
    (resetAt
      ? resetPanel(resetAt, resetIn)
      : '')
    + `<div class="actions">${button('secondary', 'Close this tab', () => chrome.tabs.remove(tabId))}</div>`);
}

function showNoText(text = 'Insert your text into the input box first.') {
  showNotice('info', 'No text detected', text,
    () => `<div class="actions">${button('inverted', 'Paste from clipboard', pasteFromClipboard, 'paste')}</div>`);
}

async function pasteFromClipboard() {
  let text = '';
  try {
    text = await navigator.clipboard.readText();
  } catch {
    // Clipboard access denied or unavailable: treat as empty.
  }
  if (!text.trim()) {
    showNoText('Your recent copy was not a text. Copy your text and try again.');
    return false;
  }
  const res = await chrome.tabs.sendMessage(tabId, { type: 'sw-paste', text }).catch(() => null);
  if (res) showMain(res.status, res.page);
  else refresh();
  return false; // keep the popup open so the user can press Humanize & fix
}

// ---------- main view (Humanizer page with something to show) ----------
async function send(type, extra = {}) {
  const res = await chrome.tabs.sendMessage(tabId, { type, ...extra }).catch(() => null);
  if (res) showMain(res.status, res.page);
  else refresh();
  return false; // stay open to follow the run
}
const startButton = (label) => `<div class="actions">${button('primary', label, () => send('sw-start'), 'play')}</div>`;
// A run that also replaces green sentences still worded as the input. Popup runs skip that step
// because it opens every such sentence; this button asks for it.
const checkButton = (style, label) =>
  `<div class="actions">${button(style, label, () => send('sw-start', { checkOriginal: true }), 'play')}</div>`;
const hint = (text) => `<div class="hint">${esc(text)}</div>`;
// With red sentences left, the next step can still go ahead without them: the user may prefer to
// fix the last few by hand. One step at a time: dashes, then the unchanged sentences. A finished
// run ('partial') has tried every dash, so any it could not remove do not hold back the check.
function nextStepButton(status) {
  const dashesTried = status.state === 'partial' && !status.checkOriginal;
  let label = '';
  const extra = { skipRed: true };
  if (status.dashed && !dashesTried) {
    label = `Remove dashes from ${plural(status.dashed, 'sentence')}`;
  } else if (status.unchanged || !status.checkOriginal) {
    label = status.unchanged ? `Replace ${plural(status.unchanged, 'unchanged sentence')}` : 'Check for unchanged sentences';
    extra.checkOriginal = true;
  }
  return label && `<div class="actions">${button('primary', label, () => send('sw-start', extra), 'play')}</div>`;
}
// The button for the red sentences: red beside a next step, green when it is the only one.
const redButton = (label, next) =>
  `<div class="actions">${button(next ? 'danger' : 'primary', label, () => send('sw-start'), 'play')}</div>`;
// What the last run did: one result a line, its number at the end. Zeros are dimmed.
function runSummary({ stats: s = {}, checkOriginal, skipRed }) {
  const rows = [
    !skipRed && ['Red sentences fixed', s.fixed],
    checkOriginal && ['Unchanged sentences replaced', s.replaced],
    ['Dashes removed', s.dashesRemoved],
    ['New alternatives requested', s.newAlts],
  ].filter(Boolean);
  return `<div class="summary run"><h3>This run</h3>${rows.map(([label, n = 0]) =>
    `<div class="row${n ? '' : ' none'}"><span>${label}</span> <b>${n}</b></div>`).join(' ')}</div>`;
}

function showMain(status, page) {
  shownMain = true;
  if (page) lastPage = page;
  if (lastPage && status.total) lastPage.hasResult = true; // result appeared during a run
  page = lastPage || {};
  busy = BUSY.includes(status.state);
  actions = {};

  const red = status.total - status.green;
  const isLimit = /limit reached/i.test(status.message);
  let pill, html;

  if (busy) {
    const stopping = status.state === 'stopping';
    pill = stopping ? ['warn', 'Stopping'] : ['warn', 'Running'];
    html = (status.total ? progress(status) : '') + steps(status)
      + (stopping ? hint('Finishing the current step...')
                  : `<div class="actions">${button('secondary', 'Stop', () => send('sw-stop'), 'stop')}</div>`);
  } else if (status.state === 'error') {
    pill = ['bad', 'Error'];
    if (isLimit) {
      // e.g. "Humanization limit reached. Try again at 5:45 AM (18h 31m)."
      const m = status.message.match(/at\s+(\d{1,2}:\d{2}\s*[AP]M)\s*\(([^)]+)\)/i);
      html = notice('warn', 'Daily humanization limit reached', 'StealthWriter stopped the run before humanizing.')
        + (m ? resetPanel(m[1], m[2]) : '');
    } else {
      html = notice('bad', "The run didn't finish", status.message) + startButton('Try again');
    }
  } else if (!page.hasResult) {
    pill = ['ok', 'Ready'];
    html = notice('info', 'Result is empty', "We'll humanize your text first, then fix any red sentences.")
      + startButton('Humanize & fix'); // the step tracker appears once the run starts
  } else if (red && status.state === 'partial') {
    pill = ['bad', 'Incomplete'];
    const next = nextStepButton(status);
    html = progress(status)
      + (status.skipRed
        ? `<div class="summary"><b>${plural(red, 'red sentence')}</b> left. Click ${red === 1 ? 'it' : 'them'} on the page to fix by hand, or try again here.</div>`
        : `<div class="summary"><b>${plural(red, 'sentence')} stayed red</b> after ${MAX_RETRIES} rounds of new alternatives each. Running again often finds new options.</div>`)
      + runSummary(status)
      + redButton(`Try ${plural(red, 'red sentence')} again`, next)
      + next;
  } else if (red) {
    pill = ['ok', 'Ready'];
    const stopped = status.message === 'Stopped.' ? `<div class="summary">Stopped. <b>${plural(red, 'red sentence')}</b> left to fix.</div>` : '';
    const next = nextStepButton(status);
    html = progress(status) + stopped + redButton(`Fix ${plural(red, 'red sentence')}`, next) + next;
  } else if (status.unchanged && status.state !== 'done') {
    pill = ['ok', 'Ready'];
    html = progress(status) + checkButton('primary', `Replace ${plural(status.unchanged, 'unchanged sentence')}`)
      + hint('These still read exactly like your original text');
  } else if (status.dashed && status.state !== 'done') {
    pill = ['ok', 'Ready'];
    html = progress(status) + startButton(`Remove dashes from ${plural(status.dashed, 'sentence')}`)
      + hint('Only swaps to green options without dashes');
  } else {
    pill = ['ok', 'Complete'];
    const summary = status.state === 'done' ? runSummary(status) : '';
    const title = status.total === 1 ? 'Your sentence is green' : `All ${status.total} sentences are green`;
    const notes = [];
    if (status.unchanged) notes.push(status.unchanged === 1 ? '1 sentence still reads as the original.' : `${status.unchanged} sentences still read as the original.`);
    if (status.dashed) notes.push(status.dashed === 1 ? '1 sentence still contains dashes.' : `${status.dashed} sentences still contain dashes.`);
    html = notice('ok', title, notes.join(' ') || (status.checkOriginal ? 'No red sentences, no dashes\nand no unchanged sentences left.' : 'No red sentences and no dashes left.'))
      + summary
      // Not checked for sentences still in their original wording: offer it, for when it matters.
      + (status.checkOriginal ? '' : checkButton('secondary', 'Check for unchanged sentences')
        + hint('Replaces green sentences that still read exactly like your text'));
  }
  render(pill, html);
}

// ---------- events ----------
// Live progress from the content script.
chrome.runtime.onMessage.addListener((msg, sender) => {
  if (msg.type === 'sw-status' && sender.tab?.id === tabId) showMain(msg.status);
});

// Re-check whenever the user switches tabs or the page navigates.
chrome.tabs.onActivated.addListener(() => { shownMain = false; refresh(); });
chrome.tabs.onUpdated.addListener((id, info) => {
  if (id === tabId && (info.url || info.status)) refresh();
});

refresh();
