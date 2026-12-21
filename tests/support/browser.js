'use strict';
// A stand-in for Chrome around the extension's real files. background.js, content.js and popup.js
// each run unmodified in their own node:vm context, with the parts of chrome.* they use, and
// messages between them go the way Chrome sends them: copied, and answered at most once.
//
// EXTENSION_DIR runs the same tests against another copy of the extension.

const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const { Clock } = require('./clock.js');
const { TextArea } = require('./dom.js');
const { Humanizer } = require('./humanizer.js');

const ROOT = path.resolve(process.env.EXTENSION_DIR || path.join(__dirname, '..', '..'));
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');
const copy = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

const HUMANIZER_URL = 'https://stealthwriter.ai/dashboard/humanizer';

function event() {
  const listeners = [];
  return { listeners, addListener: (fn) => listeners.push(fn) };
}

// Deliver a message to every listener. Resolves with the first answer, or undefined if no listener
// said it would answer; rejects if there is nobody there, as Chrome does.
function deliver(events, msg, sender) {
  return new Promise((resolve, reject) => {
    const listeners = events.flatMap((e) => e.listeners);
    if (!listeners.length) return reject(new Error('Could not establish connection. Receiving end does not exist.'));
    let willAnswer = false;
    for (const fn of listeners) {
      if (fn(copy(msg), copy(sender), (answer) => resolve(copy(answer))) === true) willAnswer = true;
    }
    if (!willAnswer) resolve(undefined);
  });
}

class Browser {
  // `app` is a MagicRewrite, or anything with its `fetch`. `nextPage` are the options for pages in
  // tabs the extension opens itself.
  constructor({ app = null, nextPage = {} } = {}) {
    this.clock = new Clock();
    this.app = app;
    this.nextPage = nextPage;
    this.tabs = [];
    this.nextTabId = 1;
    this.notifications = [];
    this.focused = []; // windows brought to the front
    this.statuses = []; // every sw-status message
    this.sleeps = 0; // waits that went through the background script
    this.popupMessages = event();
    this.startBackground();
  }

  context(globals) {
    return vm.createContext({
      console, URL, Event,
      setTimeout: this.clock.setTimeout, clearTimeout: this.clock.clearTimeout, Date: this.clock.Date,
      ...globals,
    });
  }

  // ---------- background.js ----------
  startBackground() {
    this.backgroundMessages = event();
    this.notificationClicked = event();
    const chrome = {
      runtime: { onMessage: this.backgroundMessages },
      notifications: {
        create: (id, options) => this.notifications.push({ id, ...copy(options) }),
        clear: (id) => { this.notifications = this.notifications.filter((n) => n.id !== id); },
        onClicked: this.notificationClicked,
      },
      tabs: this.tabsApi(),
      windows: { update: async (id, { focused }) => { if (focused) this.focused.push(id); } },
    };
    this.background = this.context({
      chrome,
      fetch: async (...args) => {
        if (!this.app) throw new TypeError('Failed to fetch');
        return this.app.fetch(...args);
      },
    });
    vm.runInContext(read('background.js'), this.background, { filename: 'background.js' });
  }

  stopBackground() {
    this.backgroundMessages.listeners.length = 0;
  }

  // As a page script or the popup would send it; without a tab, as another part of the extension.
  send(msg, tab) {
    if (msg.type === 'sw-status') this.statuses.push(copy(msg.status));
    if (msg.type === 'sw-sleep') this.sleeps++;
    return deliver([this.backgroundMessages, this.popupMessages], msg, tab ? { tab: this.describe(tab) } : {});
  }

  // ---------- tabs and content.js ----------
  describe = (tab) => ({ id: tab.id, windowId: tab.windowId, index: this.tabs.indexOf(tab), active: tab.active, url: tab.url, status: tab.status });

  tabsApi() {
    const find = (id) => {
      const tab = this.tabs.find((t) => t.id === id);
      if (!tab) throw new Error(`No tab with id: ${id}.`);
      return tab;
    };
    return {
      create: async (options) => {
        if (this.refuseTabs) throw new Error('Tabs cannot be created right now.');
        const tab = this.openTab(options.url, this.nextPage, { ...options, loadMs: this.nextPage.loadMs ?? 1200 });
        return this.describe(tab);
      },
      update: async (id, change) => {
        const tab = find(id);
        if (change.active) for (const t of this.tabs) t.active = t === tab;
        if (change.url) tab.url = change.url;
        return this.describe(tab);
      },
      query: async () => this.tabs.filter((t) => t.active).map(this.describe),
      sendMessage: async (id, msg) => deliver([find(id).messages], msg, {}),
      reload: async (id) => { find(id).reloaded = true; },
      remove: async (id) => { this.tabs = this.tabs.filter((t) => t.id !== id); },
      onActivated: event(),
      onUpdated: event(),
    };
  }

  // Open an address with a page of the given kind on it. `scripted: false` is a tab that was open
  // before the extension was installed.
  openTab(url, page = {}, { active = true, windowId = 1, index, loadMs = 0, scripted = true, openerTabId } = {}) {
    const u = new URL(url);
    const tab = {
      id: this.nextTabId++, windowId, active, openerTabId, status: 'complete', messages: event(),
      location: { hash: u.hash, pathname: u.pathname, search: u.search, origin: u.origin },
      get url() { return this.location.origin + this.location.pathname + this.location.search + this.location.hash; },
      set url(v) {
        const n = new URL(v);
        Object.assign(this.location, { hash: n.hash, pathname: n.pathname, search: n.search, origin: n.origin });
      },
    };
    if (active) for (const t of this.tabs) t.active = false;
    this.tabs.splice(index ?? this.tabs.length, 0, tab);
    const load = () => {
      tab.page = new Humanizer(this.clock, page);
      if (scripted) this.injectContent(tab);
    };
    if (loadMs === 0) load();
    else if (loadMs !== Infinity) this.clock.setTimeout(load, loadMs);
    return tab;
  }

  injectContent(tab) {
    tab.window ??= { listeners: {}, addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); } };
    const context = this.context({
      window: tab.window,
      document: tab.page.document,
      location: tab.location,
      history: { replaceState: (_state, _title, to) => { tab.url = tab.location.origin + to; } },
      HTMLTextAreaElement: TextArea,
      fetch: (...args) => tab.page.fetch(...args),
      chrome: { runtime: { onMessage: tab.messages, sendMessage: (msg) => this.send(msg, tab) } },
    });
    vm.runInContext(read('content.js'), context, { filename: 'content.js' });
  }

  // The same tab is sent to another fragment, which does not reload the page.
  changeHash(tab, url) {
    tab.url = url;
    for (const fn of tab.window.listeners.hashchange || []) fn();
  }

  // What the popup sends the page. Gives { status, page }.
  async ask(tab, type, extra = {}) {
    let answer;
    deliver([tab.messages], { type, ...extra }, {}).then((a) => { answer = a || {}; });
    await this.clock.until(() => answer, `an answer to ${type}`);
    return answer;
  }

  get lastStatus() {
    return this.statuses.at(-1);
  }

  // Press the popup's start button and let the run finish.
  async run(tab, extra = {}) {
    const { status } = await this.ask(tab, 'sw-start', extra);
    await this.finish();
    return this.lastStatus ?? status;
  }

  async finish() {
    await this.clock.until(() => ['done', 'partial', 'error', 'idle'].includes(this.lastStatus?.state), 'the end of the run');
  }

  // ---------- popup.js ----------
  async openPopup({ clipboard = '' } = {}) {
    const popup = new Popup(this, clipboard);
    await this.clock.settle();
    return popup;
  }
}

const decode = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');

// The popup's window: popup.html has a pill, its text and an empty <main>; popup.js fills <main>
// with markup and then looks its buttons up by id.
class Popup {
  constructor(browser, clipboard) {
    this.browser = browser;
    this.closed = false;
    this.screens = [];
    const popup = this;
    const fixed = {
      pill: { hidden: true, className: 'pill' },
      pillText: { textContent: '' },
      view: {
        get innerHTML() { return popup.html; },
        set innerHTML(html) {
          popup.html = html;
          popup.screens.push(popup.text);
          popup.buttons = [...html.matchAll(/<button id="(\w+)"[^>]*>(.*?)<\/button>/g)]
            .map(([, id, label]) => ({ id, label: decode(label.replace(/<[^>]*>/g, '')), onclick: null }));
        },
      },
    };
    this.elements = fixed;
    const tabs = browser.tabsApi();
    this.tabs = tabs;
    this.context = browser.context({
      document: { getElementById: (id) => fixed[id] || popup.buttons.find((b) => b.id === id) || null },
      window: { close: () => { popup.closed = true; } },
      navigator: { clipboard: { readText: async () => {
        if (clipboard instanceof Error) throw clipboard;
        return clipboard;
      } } },
      chrome: {
        tabs,
        runtime: { onMessage: browser.popupMessages },
        scripting: {
          executeScript: async ({ target, files }) => {
            const tab = browser.tabs.find((t) => t.id === target.tabId);
            if (browser.refuseScripts || !tab.page) throw new Error('Cannot access contents of the page.');
            popup.injected = files;
            browser.injectContent(tab);
          },
        },
      },
    });
    vm.runInContext(read('popup.js'), this.context, { filename: 'popup.js' });
  }

  get text() {
    return decode(this.html.replace(/<svg.*?<\/svg>/gs, '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
  }

  get heading() {
    const m = this.html.match(/<h2>(.*?)<\/h2>/);
    return m ? decode(m[1]) : '';
  }

  get pill() {
    return this.elements.pill.hidden ? null : this.elements.pillText.textContent;
  }

  get labels() {
    return this.buttons.map((b) => b.label);
  }

  async press(label) {
    const b = this.buttons.find((x) => x.label === label);
    if (!b) throw new Error(`No button "${label}"; there is: ${this.labels.join(', ') || 'none'}`);
    let done = false;
    b.onclick().then(() => { done = true; });
    await this.browser.clock.until(() => done, `the button "${label}"`);
  }

  // Give popup.js one of its own functions' arguments directly.
  call(name, ...args) {
    this.context.args = args;
    return copy(vm.runInContext(`${name}(...args)`, this.context));
  }
}

module.exports = { Browser, HUMANIZER_URL, ROOT, read, copy };
