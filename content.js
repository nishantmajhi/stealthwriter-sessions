// stealthwriter-sessions: runs on StealthWriter pages.
// Selectors match the live humanizer page:
//   result heading "Humanized Result"; sentences are span[role="button"] tinted bg-red-* / bg-emerald-*;
//   the "Choose alternative" modal is [role="dialog"] with option rows button.group, each with a
//   .rounded-full dot (bg-red-500 / bg-emerald-500); "New alternatives" reads "Generating..." while busy.
//   The model switch is [role="tab"] buttons "Ghost 5.2 Mini" / "Ghost 5.2 Pro" (aria-selected; Pro is
//   aria-disabled on the Free plan), and the levels are [role="radio"][aria-label="Level N"].
//   The sentences sit in one whitespace-pre-wrap box, with the paragraph breaks as plain text
//   between them: that box's text is exactly what StealthWriter's Copy button copies.
//
// Magic ReWrite (a desktop app) sends text by opening this page at #mrw=<port>.<token>: see
// startJobFromAddress.

(() => {
  if (window.__swSessions) return;
  window.__swSessions = true;

  const MAX_RETRIES = 5; // "New alternatives" clicks per red sentence before giving up
  const FREE_WORD_LIMIT = 1000; // words per humanization on StealthWriter's Free plan
  const HUMANIZE_TIMEOUT_MS = 120000;

  // phase: which run step is active ('humanize' | 'fix' | 'dashes' | null).
  // step: progress inside that phase; stats: totals for the summary shown after a run.
  // skipRed: this run leaves red sentences alone and only does the steps after them.
  const freshRun = () => ({
    phase: null, humanized: false, skipRed: false,
    step: { index: 0, of: 0, attempt: 0 },
    stats: { fixed: 0, replaced: 0, dashesRemoved: 0, newAlts: 0, redStart: 0, unchangedStart: 0, dashStart: 0 },
  });
  // checkOriginal: whether this run looks for green sentences still in their original wording. It
  // opens each such sentence, which is slow, so only Magic ReWrite turns it on, for text from its
  // Extract Highlighted. Off, nothing is counted as unchanged.
  const status = { state: 'idle', message: 'Ready', green: 0, total: 0, dashed: 0, unchanged: 0, skipped: 0, checkOriginal: false, ...freshRun() };
  let stopRequested = false;
  let jobActive = false; // working through parts sent by Magic ReWrite

  // Wait using the background script's timer so a run keeps full speed while this tab is hidden
  // (Chrome throttles page timers in background tabs). Falls back to a normal timer if the
  // background script can't be reached.
  const sleep = (ms) =>
    chrome.runtime.sendMessage({ type: 'sw-sleep', ms }).catch(() => new Promise((r) => setTimeout(r, ms)));
  const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
  const isRunning = () => ['humanizing', 'running', 'stopping'].includes(status.state);
  const isBusy = () => jobActive || isRunning();

  // ---------- status reporting ----------
  function report(patch) {
    Object.assign(status, patch);
    const card = getResultCard();
    if (card) {
      const spans = sentenceSpans(card);
      status.total = spans.length;
      status.green = spans.filter(isGreen).length;
      Object.assign(status, countKinds(spans));
    }
    chrome.runtime.sendMessage({ type: 'sw-status', status }).catch(() => {}); // popup may be closed
  }

  // Green sentences split into: unchanged (still the input text, only when checked) and with dashes.
  function countKinds(spans) {
    const input = status.checkOriginal ? inputText() : '';
    const unchanged = status.checkOriginal ? spans.filter((s) => isUnchanged(s, input)) : [];
    return {
      unchanged: unchanged.length,
      dashed: spans.filter((s) => isGreen(s) && hasDash(s.textContent) && !unchanged.includes(s)).length,
    };
  }

  // ---------- DOM helpers ----------
  const findButton = (text, root = document) =>
    [...root.querySelectorAll('button')].find((b) => b.innerText.trim() === text);

  function getResultCard() {
    const label = [...document.querySelectorAll('*')].find(
      (e) => e.children.length === 0 && e.textContent.trim() === 'Humanized Result'
    );
    if (!label) return null;
    for (let el = label, i = 0; i < 10 && el.parentElement; i++) {
      el = el.parentElement;
      if (el.querySelector('span[role="button"][class*="bg-"]')) return el;
    }
    return null;
  }

  const sentenceSpans = (card) =>
    card
      ? [...card.querySelectorAll('span[role="button"]')].filter((s) =>
          /\bbg-(red|emerald|green|amber|yellow|orange)-/.test(s.className)
        )
      : [];
  const isGreen = (s) => /\bbg-(emerald|green)-/.test(s.className);
  // The whole result as StealthWriter's Copy button copies it, paragraph breaks included.
  function resultText() {
    const first = sentenceSpans(getResultCard())[0];
    if (!first) return '';
    const box = first.closest('[class*="whitespace-pre"]') || first.parentElement;
    return box.textContent;
  }
  // A green sentence StealthWriter left exactly as it was in the input. Short lines such as
  // "1. Introduction" are left alone: they are usually headings.
  const inputText = () => norm(document.querySelector('textarea')?.value || '');
  const isUnchanged = (s, input = inputText()) =>
    isGreen(s) && s.textContent.trim().split(/\s+/).length >= 4 && input.includes(norm(s.textContent));
  const getDialog = () => document.querySelector('[role="dialog"]');

  async function waitFor(fn, timeoutMs, intervalMs = 300) {
    const t0 = Date.now();
    while (Date.now() - t0 < timeoutMs) {
      if (stopRequested) throw new Error('stopped');
      const v = fn();
      if (v) return v;
      await sleep(intervalMs);
    }
    return null;
  }

  // Em dash (U+2014) and en dash (U+2013); a plain hyphen is fine.
  const hasDash = (text) => /[\u2013\u2014]/.test(text);

  function dialogOptions(dialog) {
    return [...dialog.querySelectorAll('button.group')].map((btn) => {
      const [first = '', ...rest] = btn.innerText.split('\n');
      const label = first.trim();
      const dot = btn.querySelector('.rounded-full[class*="bg-"]');
      const color = dot ? (dot.className.match(/bg-([a-z]+)-\d+/) || [])[1] : null;
      const green = color === 'emerald' || color === 'green';
      return { btn, label, text: rest.join(' ').trim(), color, green, isOriginal: /^original\b/i.test(label) };
    });
  }

  const norm = (t) => t.replace(/\s+/g, ' ').trim().toLowerCase();

  // Green options other than "Original" (or a copy of its text); dash-free ones first.
  function greenOptions(dialog) {
    const options = dialogOptions(dialog);
    const original = options.find((o) => o.isOriginal);
    const isCopy = (o) => original && norm(o.text) === norm(original.text);
    const greens = options.filter((o) => o.green && !o.isOriginal && !isCopy(o));
    return [...greens.filter((o) => !hasDash(o.text)), ...greens.filter((o) => hasDash(o.text))];
  }

  async function choose(option) {
    option.btn.click();
    await waitFor(() => !getDialog(), 8000);
    await sleep(600);
  }

  const isGenerating = (dialog) =>
    [...dialog.querySelectorAll('button')].some(
      (b) => /generating/i.test(b.innerText) || (b.disabled && /alternative/i.test(b.innerText))
    );

  async function waitForDialogReady() {
    await waitFor(() => !getDialog() || !isGenerating(getDialog()), 60000);
    await waitFor(() => {
      const d = getDialog();
      if (!d) return true;
      const opts = dialogOptions(d);
      return opts.length && opts.every((o) => o.color);
    }, 15000);
    await sleep(400);
  }

  function closeDialog() {
    const d = getDialog();
    if (!d) return;
    const close = d.querySelector('button');
    if (close && !close.innerText.trim()) close.click();
  }

  // ---------- page checks (used by the popup) ----------
  // The input is a React-controlled textarea: set it through the native setter and fire
  // an input event so React picks up the new value (React re-renders synchronously for it).
  function setInputValue(input, text) {
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
    setter.call(input, text);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }

  // The Humanizer page embeds the account's usage in its server-rendered data, for every plan:
  //   "humanize":{"used":10,"limit":10}
  // The copy in the open page is only correct as of page load, so fetch a fresh copy of the page
  // in the background (same request the browser makes on reload; nothing changes on screen).
  async function humanizeUsage() {
    try {
      const res = await fetch('/dashboard/humanizer', { credentials: 'include', cache: 'no-store' });
      const html = (await res.text()).replace(/\\"/g, '"');
      const m = html.match(/"humanize":\{"used":(\d+),"limit":(\d+)\}/);
      const plan = html.match(/"planName":"([^"]+)"/);
      return m ? { used: +m[1], limit: +m[2], plan: plan ? plan[1] : '' } : null;
    } catch {
      return null; // network problem: don't guess
    }
  }

  // Returns the usage when the daily quota is used up, otherwise null.
  async function limitReached() {
    const usage = await humanizeUsage();
    return usage && usage.limit > 0 && usage.used >= usage.limit ? usage : null;
  }

  // StealthWriter's own "Daily humanization usage reached" window (shown after clicking Humanize).
  const limitDialog = () =>
    [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].find((d) =>
      /humanization usage reached/i.test(d.innerText)
    );

  function limitError() {
    const { resetAt, resetIn } = resetInfo();
    return new Error(resetAt
      ? `Humanization limit reached. Try again at ${resetAt} (${resetIn}).`
      : 'Humanization limit reached.');
  }

  // Reset time from the last item of the usage row, e.g. "resets at 5:45 AM (19h 2m)".
  function resetInfo() {
    const reset = [...document.querySelectorAll('span, div, p')].find(
      (e) => /^resets at\b/i.test(e.textContent.trim()) && e.textContent.length < 60
    );
    const m = reset && reset.textContent.match(/resets at\s+(\d{1,2}:\d{2}\s*[AP]M)\s*\(([^)]+)\)/i);
    return { resetAt: m ? m[1] : '', resetIn: m ? m[2] : '' };
  }

  async function pageInfo() {
    const humanize = findButton('Humanize');
    const input = document.querySelector('textarea');
    const hasResult = sentenceSpans(getResultCard()).length > 0;
    // Only check the quota when it matters (no result to fix) and never during a run.
    const usage = !hasResult && !isBusy() ? await limitReached() : null;
    return {
      onHumanizer: !!humanize && !!input,
      hasResult,
      hasInput: !!(input && input.value.trim()),
      limit: usage ? { ...resetInfo(), allowance: usage.limit, plan: usage.plan } : null,
    };
  }

  // ---------- main flow ----------
  // With `force` (text sent by Magic ReWrite) it humanizes even when there is a result already:
  // pasting new text leaves the old result on the page, so it waits for a different one.
  async function humanizeIfEmpty(force = false) {
    report({ phase: 'humanize' });
    const before = resultText();
    if (before && !force) return true; // result already there: step skipped
    const btn = findButton('Humanize');
    const input = document.querySelector('textarea');
    if (!btn || !input) throw new Error('Humanizer not found on this page.');
    if (!input.value.trim()) throw new Error('Insert your text into the input box first.');
    const usage = await humanizeUsage();
    if (usage && usage.limit > 0 && usage.used >= usage.limit) throw limitError();
    const words = input.value.trim().split(/\s+/).length;
    if (usage && /^free$/i.test(usage.plan) && words > FREE_WORD_LIMIT) {
      throw new Error(`This text has ${words.toLocaleString('en-US')} words. StealthWriter's Free plan takes up to ${FREE_WORD_LIMIT.toLocaleString('en-US')} per run.`);
    }
    if (btn.disabled) throw new Error('Humanize is unavailable right now.');

    report({ state: 'humanizing', message: 'Humanizing your text...' });
    btn.click();
    const outcome = await waitFor(
      () => (limitDialog() ? 'limit' : sentenceSpans(getResultCard()).length > 0 && resultText() !== before && 'done'),
      HUMANIZE_TIMEOUT_MS, 500
    );
    if (outcome === 'limit') {
      // Safety net: StealthWriter refused the request. Dismiss its window and report it.
      const later = [...limitDialog().querySelectorAll('button')].find((b) => /maybe later/i.test(b.innerText));
      if (later) later.click();
      throw limitError();
    }
    if (!outcome) throw new Error('Timed out waiting for the humanized result.');
    await sleep(2500); // let sentence colouring settle
    report({ state: 'running', humanized: true });
    return true;
  }

  async function openAlternatives(span) {
    span.scrollIntoView({ block: 'center' });
    await sleep(300);
    span.click();
    if (!(await waitFor(getDialog, 8000))) return false;
    await waitForDialogReady();
    return true;
  }

  async function dismissAlternatives() {
    closeDialog();
    await waitFor(() => !getDialog(), 4000);
  }

  // Open a sentence's alternatives and choose the first option `pick` returns, clicking
  // "New alternatives" up to MAX_RETRIES times while there is none. If nothing suitable turns up,
  // close the window and leave the sentence as it was.
  async function findAlternative(span, pick, waitingMessage, skip = () => false) {
    if (!(await openAlternatives(span))) return false;

    for (let attempt = 0; ; attempt++) {
      const d = getDialog();
      if (!d) return false;
      if (skip(d)) break;
      const best = pick(d);
      if (best) {
        await choose(best);
        return true;
      }
      const newAlt = findButton('New alternatives', d);
      if (attempt >= MAX_RETRIES || !newAlt) break;
      status.stats.newAlts++;
      report({
        message: `${waitingMessage}, requesting new alternatives (${attempt + 1}/${MAX_RETRIES})...`,
        step: { ...status.step, attempt: attempt + 1 },
      });
      newAlt.click();
      await sleep(500);
      await waitForDialogReady();
    }
    await dismissAlternatives();
    return false;
  }

  // Red sentence: any green option (dash-free first). "Original" is never chosen.
  const fixSentence = (span) => findAlternative(span, (d) => greenOptions(d)[0], 'No green option');

  // Unchanged sentence: any green option that differs from "Original" (dash-free first). Only
  // acts if the window confirms the sentence really is the original text.
  const replaceUnchanged = (span) =>
    findAlternative(span, (d) => {
      const original = dialogOptions(d).find((o) => o.isOriginal);
      if (!original || norm(original.text) !== norm(span.textContent)) return null;
      return greenOptions(d)[0];
    }, 'Only the original is green', (d) => {
      const original = dialogOptions(d).find((o) => o.isOriginal);
      return !original || norm(original.text) !== norm(span.textContent); // not really unchanged: leave it
    });

  // Green sentence with a dash: only a green, dash-free option.
  const removeDashes = (span) =>
    findAlternative(span, (d) => greenOptions(d).find((o) => !hasDash(o.text)), 'No dash-free green option');

  // Returns the finished status. `force` humanizes even over an existing result; `notify: false`
  // leaves the system notification to the caller; `checkOriginal` adds the unchanged-sentence step;
  // `skipRed` goes straight to the steps after the red sentences.
  async function run({ force = false, notify = true, checkOriginal = false, skipRed = false } = {}) {
    if (isRunning()) return null;
    stopRequested = false;
    report({ state: 'running', message: 'Starting...', skipped: 0, checkOriginal, ...freshRun(), skipRed });
    try {
      await humanizeIfEmpty(force);

      const skipped = new Set();
      const redCount = () => sentenceSpans(getResultCard()).filter((s) => !isGreen(s)).length;
      // Place in the result -> how often a green option was chosen there and it is still red. By
      // place, not by text: the page can take an option and then colour its new text red.
      const stayedRed = new Map();
      status.stats.redStart = skipRed ? 0 : redCount();
      if (!skipRed) report({ phase: 'fix', step: { index: 0, of: status.stats.redStart, attempt: 0 } });
      while (!skipRed) {
        if (stopRequested) throw new Error('stopped');
        const spans = sentenceSpans(getResultCard());
        const todo = spans.filter((s) => !isGreen(s) && !skipped.has(s.textContent.trim()));
        if (!todo.length) break;
        report({
          message: `Fixing red sentence (${todo.length} left)...`,
          step: { ...status.step, index: status.step.index + 1, attempt: 0 },
        });
        const text = todo[0].textContent.trim();
        const place = spans.indexOf(todo[0]);
        const before = redCount();
        const chosen = await fixSentence(todo[0]);
        if (chosen && redCount() < before) {
          status.stats.fixed++;
          continue;
        }
        // Chosen, but it is still red: worth trying again, though not for ever.
        if (chosen) stayedRed.set(place, (stayedRed.get(place) || 0) + 1);
        if (!chosen || stayedRed.get(place) >= MAX_RETRIES) {
          const now = sentenceSpans(getResultCard())[place];
          skipped.add(chosen && now ? now.textContent.trim() : text);
          report({ skipped: skipped.size });
        }
      }

      // Then, when asked, green sentences StealthWriter left in their original form, each handled once.
      const unchangedTried = new Set();
      const unchangedNow = () => sentenceSpans(getResultCard()).filter((s) => isUnchanged(s)).length;
      status.stats.unchangedStart = checkOriginal ? unchangedNow() : 0;
      if (checkOriginal) report({ phase: 'original', step: { index: 0, of: status.stats.unchangedStart, attempt: 0 } });
      while (checkOriginal) {
        if (stopRequested) throw new Error('stopped');
        const input = inputText();
        const todo = sentenceSpans(getResultCard()).filter(
          (s) => isUnchanged(s, input) && !unchangedTried.has(s.textContent.trim())
        );
        if (!todo.length) break;
        report({
          message: `Replacing unchanged sentences (${todo.length} left)...`,
          step: { ...status.step, index: status.step.index + 1, attempt: 0 },
        });
        unchangedTried.add(todo[0].textContent.trim());
        if (await replaceUnchanged(todo[0])) status.stats.replaced++;
      }

      // Then green sentences that contain an em or en dash, each handled once.
      const dashTried = new Set();
      const dashedNow = () => sentenceSpans(getResultCard()).filter((s) => isGreen(s) && hasDash(s.textContent)).length;
      status.stats.dashStart = dashedNow();
      report({ phase: 'dashes', step: { index: 0, of: status.stats.dashStart, attempt: 0 } });
      while (true) {
        if (stopRequested) throw new Error('stopped');
        const todo = sentenceSpans(getResultCard()).filter(
          (s) => isGreen(s) && hasDash(s.textContent) && !dashTried.has(s.textContent.trim())
        );
        if (!todo.length) break;
        report({
          message: `Replacing sentences with dashes (${todo.length} left)...`,
          step: { ...status.step, index: status.step.index + 1, attempt: 0 },
        });
        dashTried.add(todo[0].textContent.trim());
        if (await removeDashes(todo[0])) status.stats.dashesRemoved++;
      }
      status.phase = null;

      report({});
      const d = status.dashed;
      const u = status.unchanged;
      const dashNote = d ? ` ${d} still ${d === 1 ? 'contains' : 'contain'} dashes.` : '';
      const sameNote = u ? ` ${plural(u, 'sentence')} still ${u === 1 ? 'reads' : 'read'} as the original.` : '';
      if (status.green === status.total) {
        report({ state: 'done', message: `All ${status.total} sentences are green.${sameNote}${dashNote}` });
      } else {
        const red = status.total - status.green;
        const redNote = skipRed
          ? `${plural(red, 'red sentence')} left to fix.`
          : `${plural(red, 'sentence')} stayed red after ${MAX_RETRIES} tries each.`;
        report({ state: 'partial', message: `${redNote}${sameNote}${dashNote}` });
      }
    } catch (e) {
      closeDialog();
      if (e.message === 'stopped') {
        report({ state: 'idle', message: 'Stopped.' }); // user's choice: no notification
        return { ...status };
      }
      report({ state: 'error', message: e.message });
    }
    // Tell the background script the run ended so it can show a system notification.
    if (notify) chrome.runtime.sendMessage({ type: 'sw-finished', status }).catch(() => {});
    return { ...status };
  }

  // ---------- Humanizer settings ----------
  // Magic ReWrite asks for Ghost Pro or Mini, and a level from 1 to 10. Matched by name, not by
  // version, so "Ghost 5.3 Pro" works too.
  const modelTab = (model) =>
    [...document.querySelectorAll('[role="tab"]')].find((b) =>
      new RegExp(`^Ghost\\s+[\\d.]+\\s+${model === 'pro' ? 'Pro' : 'Mini'}$`, 'i').test(b.innerText.trim())
    );
  const levelButton = (level) => document.querySelector(`[role="radio"][aria-label="Level ${level}"]`);

  async function applySettings({ model, level }) {
    const tab = modelTab(model);
    const name = model === 'pro' ? 'Ghost Pro' : 'Ghost Mini';
    if (!tab) throw new Error(`${name} is not on the Humanizer page.`);
    if (tab.getAttribute('aria-selected') !== 'true') {
      if (tab.getAttribute('aria-disabled') === 'true' || tab.disabled) {
        throw new Error(`${name} is not available on this StealthWriter plan. Open the job in the browser signed in to a paid plan, or set Magic ReWrite to Free.`);
      }
      tab.click();
      if (!(await waitFor(() => modelTab(model)?.getAttribute('aria-selected') === 'true', 5000, 200))) {
        throw new Error(`Could not switch the Humanizer to ${name}.`);
      }
    }
    const btn = levelButton(level);
    if (!btn) throw new Error(`Level ${level} is not on the Humanizer page.`);
    if (btn.getAttribute('aria-checked') !== 'true') {
      btn.click();
      if (!(await waitFor(() => levelButton(level)?.getAttribute('aria-checked') === 'true', 5000, 200))) {
        throw new Error(`Could not set the Humanizer to level ${level}.`);
      }
    }
  }

  // ---------- Magic ReWrite jobs ----------
  // The app opens this page at #mrw=<port>.<token>. The background script fetches the parts from
  // the app's local server (http://127.0.0.1:<port>), each part is humanized and fixed like a
  // normal run, and the text goes back to the app as soon as that part is finished.
  //
  // When the app asks for two passes (settings.passes), this tab keeps its results instead and
  // hands them to a second StealthWriter tab, opened at #mrw-second, which humanizes them again
  // with the same settings and sends those results to the app.
  const JOB_ADDRESS = /(?:^#|&)mrw=(\d{4,5})\.([0-9a-f]{32})(?:&|$)/;
  const SECOND_ADDRESS = '#mrw-second';
  const SECOND_TAB_WAIT_S = 60; // how long the second tab gets to load and take the text

  const ask = (msg) => chrome.runtime.sendMessage(msg).catch((e) => ({ error: e.message }));
  const sendReport = (port, token, rep) => ask({ type: 'mrw-report', port, token, report: rep });

  function finishJob(state, message) {
    report({ state, message });
    chrome.runtime.sendMessage({ type: 'sw-finished', status: { state, message } }).catch(() => {});
  }

  async function startJobFromAddress() {
    const second = location.hash === SECOND_ADDRESS;
    const m = location.hash.match(JOB_ADDRESS);
    if (!m && !second) return;
    // Reloading the page must not send the job again.
    history.replaceState(null, '', location.pathname + location.search);
    const port = m ? Number(m[1]) : 0;
    if ((m && (port < 1024 || port > 65535)) || isBusy()) return;
    jobActive = true;
    stopRequested = false; // a Stop pressed before this job is not meant for it
    try {
      if (second) await runSecondTab();
      else await runFirstTab(port, m[2]);
    } finally {
      jobActive = false;
    }
  }

  async function runFirstTab(port, token) {
    const got = await ask({ type: 'mrw-job', port, token });
    if (!got || !got.job) {
      return finishJob('error', 'Could not get the text from Magic ReWrite. Press Invoke Extension in the app again.');
    }
    const settings = got.job.settings;
    await runPass({ port, token, parts: got.job.parts, settings, pass: 1, passes: settings.passes === 2 ? 2 : 1 });
  }

  async function runSecondTab() {
    const got = await ask({ type: 'mrw-second-take' });
    if (!got || !got.job) return finishJob('error', 'Could not get the first result from the other StealthWriter tab.');
    await runPass({ ...got.job, pass: 2, passes: 2 });
  }

  // Humanize one text with the job's settings. Gives { state, text, message } when there is a
  // result, otherwise { message, stopAll }; stopAll means the parts after it cannot be done either.
  async function humanizePart(text, settings) {
    try {
      await applySettings(settings); // before each part: the page may have changed them meanwhile
    } catch (e) {
      return { message: e.message === 'stopped' ? 'Stopped in StealthWriter.' : e.message, stopAll: true };
    }
    setInputValue(document.querySelector('textarea'), text);
    await sleep(500);
    const end = await run({ force: true, notify: false, checkOriginal: !!settings.checkOriginal });
    if (end && (end.state === 'done' || end.state === 'partial') && resultText().trim()) {
      return { state: end.state, text: resultText(), message: end.message };
    }
    const stopped = !end || end.state === 'idle';
    const message = stopped ? 'Stopped in StealthWriter.' : end.message;
    return { message, stopAll: stopped || /limit reached/i.test(message) };
  }

  // Work through every part once. On the last pass each result goes to the app; before that they
  // are collected for the next tab. A part that already has a first result never comes back empty:
  // if its second pass cannot be done, the app gets the first result, marked as pass 1.
  async function runPass({ port, token, parts, settings, pass, passes }) {
    const last = pass === passes;
    // A text the app does not take means the document was closed or sent again, or the app is gone:
    // nothing after it can arrive either.
    let gone = false;
    const sendText = async (rep) => {
      const heard = await sendReport(port, token, rep);
      if (!(heard && heard.ok)) gone = true;
    };
    const finishGone = () => finishJob('error', 'Magic ReWrite is no longer waiting for this text.');
    const sendFirst = (part, message) =>
      sendText({ index: part.index, state: 'partial', pass: 1, text: part.text, message });
    const fail = (part, message) =>
      pass > 1 ? sendFirst(part, message) : sendReport(port, token, { index: part.index, state: 'error', message });

    // The page script hydrates after the content script runs: wait for a working input box.
    const ready = await waitFor(() => findButton('Humanize') && document.querySelector('textarea'), 30000, 500)
      .catch(() => null);
    if (!ready) {
      for (const p of parts) await fail(p, 'The StealthWriter Humanizer did not open.');
      return finishJob('error', 'The StealthWriter Humanizer did not open.');
    }
    await sleep(1500);

    const results = []; // what this pass made: { index, text }
    let stopAll = ''; // after the daily limit or a Stop, the rest cannot be done either
    let lastFailure = ''; // why the last part that failed did
    for (const [i, part] of parts.entries()) {
      if (gone) return finishGone();
      if (stopAll) {
        await fail(part, stopAll);
        continue;
      }
      const heard = await sendReport(port, token, { index: part.index, state: 'working', pass });
      if (pass > 1 && !(heard && heard.ok)) {
        // The document was closed or sent again: do not spend another humanization on it.
        return finishGone();
      }
      const round = passes > 1 ? `round ${pass} of ${passes}, ` : '';
      report({ message: `Magic ReWrite: ${round}part ${i + 1} of ${parts.length}...` });
      const got = await humanizePart(part.text, settings);
      if (got.text) {
        results.push({ index: part.index, text: got.text });
        if (last) await sendText({ index: part.index, state: got.state, pass, text: got.text, message: got.message });
      } else {
        lastFailure = got.message;
        if (got.stopAll) stopAll = got.message;
        await fail(part, got.message);
      }
    }
    if (gone) return finishGone();

    if (!last && results.length) {
      const why = stopAll || (await openSecondTab({ port, token, parts: results, settings }));
      if (!why) return report({ state: 'done', message: 'First round done. The second is running in the new tab.' });
      for (const r of results) await sendFirst(r, why);
      return gone ? finishGone() : finishJob('partial', `Sent the first round's result back to Magic ReWrite. ${why}`);
    }

    const n = parts.length;
    const sent = results.length;
    const what = n === 1 ? 'the text' : `${sent} of ${n} parts`;
    if (sent === n) finishJob('done', `Sent ${what} back to Magic ReWrite.`);
    else if (pass > 1) finishJob('partial', `${n - sent === 1 ? 'A part' : `${n - sent} parts`} went back to Magic ReWrite with only the first round done. ${stopAll || lastFailure}`);
    else if (sent) finishJob('partial', `Sent ${what} back to Magic ReWrite. ${stopAll || 'The rest failed.'}`);
    else finishJob('error', stopAll || `Nothing was sent back to Magic ReWrite: ${lastFailure}`);
  }

  // Open the second tab and wait until it has taken the job. Gives '' once it has, otherwise why not.
  async function openSecondTab(job) {
    const opened = await ask({ type: 'mrw-second-open', job });
    if (!opened || !opened.tabId) return 'The second StealthWriter tab did not open.';
    for (let i = 0; i < SECOND_TAB_WAIT_S && !stopRequested; i++) {
      await sleep(1000);
      const r = await ask({ type: 'mrw-second-taken', tabId: opened.tabId });
      if (r && r.taken) return '';
    }
    // Withdraw it, so a tab that loads late does not start as well. It may have taken it just now.
    const r = await ask({ type: 'mrw-second-cancel', tabId: opened.tabId });
    if (r && r.taken) return '';
    return stopRequested ? 'Stopped in StealthWriter.' : 'The second StealthWriter tab did not start.';
  }

  function pasteIntoInput(text) {
    const input = document.querySelector('textarea');
    if (input) setInputValue(input, text);
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg.type === 'sw-start' && !jobActive) run({ checkOriginal: !!msg.checkOriginal, skipRed: !!msg.skipRed });
    if (msg.type === 'sw-stop' && isBusy()) {
      stopRequested = true;
      report({ state: 'stopping', message: 'Stopping...' });
    }
    if (msg.type === 'sw-paste' && !isBusy()) pasteIntoInput(msg.text);
    if (['sw-start', 'sw-stop', 'sw-ping', 'sw-paste'].includes(msg.type)) {
      if (!isBusy()) {
        const spans = sentenceSpans(getResultCard());
        const total = spans.length;
        const green = spans.filter(isGreen).length;
        // The result changed since the last run finished (rehumanized, edited, swapped by hand):
        // the old outcome message no longer applies, so go back to a fresh idle state.
        if (total !== status.total || green !== status.green) {
          Object.assign(status, { state: 'idle', message: 'Ready', skipped: 0, checkOriginal: false, ...freshRun() });
        }
        Object.assign(status, { total, green, ...countKinds(spans) });
      }
      pageInfo().then((page) => sendResponse({ status, page }));
      return true; // respond asynchronously
    }
  });

  startJobFromAddress();
  window.addEventListener('hashchange', startJobFromAddress);
})();
