// Keeps runs at full speed in hidden tabs, shows a system notification when a run finishes,
// brings its tab forward when the notification is clicked, and talks to the Magic ReWrite app.

const TITLES = {
  done: 'Humanization complete',
  partial: 'Humanization incomplete',
  error: 'Humanization stopped',
};

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  // Timer for the page script. Chrome throttles timers in hidden tabs (down to once a minute),
  // but not here, and the reply wakes the tab right away. Each message also keeps this worker alive.
  if (msg.type === 'sw-sleep') {
    setTimeout(() => sendResponse(true), Math.max(0, Math.min(msg.ms, 60000)));
    return true; // reply asynchronously
  }

  // Magic ReWrite: fetch a job from the app, or send it a part's result. The app listens on
  // 127.0.0.1 only; this script makes the requests because a page script may not reach it.
  if (msg.type === 'mrw-job' || msg.type === 'mrw-report') {
    if (!sender.tab || !/^https:\/\/(app\.)?stealthwriter\.ai\//.test(sender.tab.url || '')) return;
    bridgeRequest(msg).then(sendResponse, (e) => sendResponse({ error: e.message }));
    return true; // reply asynchronously
  }

  // Magic ReWrite, second pass: the first tab hands its results to a new StealthWriter tab.
  if (String(msg.type).startsWith('mrw-second-')) {
    if (!sender.tab || !/^https:\/\/(app\.)?stealthwriter\.ai\//.test(sender.tab.url || '')) return;
    secondTab(msg, sender.tab).then(sendResponse, (e) => sendResponse({ error: e.message }));
    return true; // reply asynchronously
  }

  if (msg.type !== 'sw-finished' || !sender.tab) return;
  const { state, message } = msg.status;
  chrome.notifications.create(`sw-${sender.tab.id}-${Date.now()}`, {
    type: 'basic',
    iconUrl: 'icons/icon128.png',
    title: TITLES[state] || 'StealthWriter Sessions',
    message,
    priority: 2,
  });
});

// Jobs handed to a second tab: tab id -> { job, taken }. Kept in memory only, for the few seconds
// until the new tab takes its job; the first tab asks every second, which keeps this worker alive.
const secondJobs = new Map();

async function secondTab({ type, job, tabId }, from) {
  if (type === 'mrw-second-open') {
    const tab = await chrome.tabs.create({
      url: `${new URL(from.url).origin}/dashboard/humanizer#mrw-second`,
      windowId: from.windowId,
      index: from.index + 1,
      openerTabId: from.id,
      active: from.active, // in front only if the first tab was: never over what the user is reading
    });
    secondJobs.set(tab.id, { job, taken: false });
    return { tabId: tab.id };
  }
  if (type === 'mrw-second-take') {
    const entry = secondJobs.get(from.id);
    if (!entry || entry.taken) return {};
    entry.taken = true;
    return { job: entry.job };
  }
  // 'mrw-second-taken' or 'mrw-second-cancel', from the first tab.
  const taken = !!secondJobs.get(tabId)?.taken;
  if (taken || type === 'mrw-second-cancel') secondJobs.delete(tabId);
  return { taken };
}

async function bridgeRequest({ type, port, token, report }) {
  if (!Number.isInteger(port) || port < 1024 || port > 65535 || !/^[0-9a-f]{32}$/.test(token)) {
    throw new Error('Not a Magic ReWrite job.');
  }
  const base = `http://127.0.0.1:${port}/mrw/job/${token}`;
  if (type === 'mrw-job') {
    const res = await fetch(base, { cache: 'no-store' });
    if (!res.ok) throw new Error(`Magic ReWrite answered ${res.status}.`);
    const job = await res.json();
    if (job.app !== 'magic-rewrite' || !Array.isArray(job.parts)) throw new Error('Not a Magic ReWrite job.');
    const { model, level } = job.settings || {};
    if (!['mini', 'pro'].includes(model) || !(level >= 1 && level <= 10)) throw new Error('Not a Magic ReWrite job.');
    return { job };
  }
  const res = await fetch(`${base}/report`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(report),
  });
  return { ok: res.ok };
}

chrome.notifications.onClicked.addListener(async (id) => {
  const tabId = Number(id.split('-')[1]);
  chrome.notifications.clear(id);
  try {
    const tab = await chrome.tabs.update(tabId, { active: true });
    await chrome.windows.update(tab.windowId, { focused: true });
  } catch {
    // The tab was closed in the meantime.
  }
});
