'use strict';
// The part of the DOM that content.js uses, and no more: a tree of elements, their text, clicks,
// and the handful of selector forms the script is written with. A selector outside that set
// throws, so a new one cannot quietly match nothing.

const BLOCKS = new Set(['div', 'p', 'h1', 'h2', 'h3', 'section']);

function parseCompound(source) {
  const tests = [];
  let rest = source.trim();
  const take = (re, make) => {
    const m = rest.match(re);
    if (!m) return false;
    rest = rest.slice(m[0].length);
    const t = make(m);
    if (t) tests.push(t);
    return true;
  };
  take(/^(\*|[a-z][a-z0-9]*)/i, (m) => m[1] !== '*' && ((e) => e.tagName === m[1].toLowerCase()));
  while (rest) {
    const ok =
      take(/^\.([\w-]+)/, (m) => (e) => e.className.split(/\s+/).includes(m[1])) ||
      take(/^\[([\w-]+)(\*?=)"([^"]*)"\]/, (m) => (e) => {
        const v = e.getAttribute(m[1]);
        return v !== null && (m[2] === '=' ? v === m[3] : v.includes(m[3]));
      });
    if (!ok) throw new Error(`The DOM stand-in does not know the selector "${source}"`);
  }
  return (e) => tests.every((t) => t(e));
}

const cache = new Map();
function matcher(selector) {
  if (!cache.has(selector)) {
    const parts = selector.split(',').map(parseCompound);
    cache.set(selector, (e) => parts.some((p) => p(e)));
  }
  return cache.get(selector);
}

class Element {
  constructor(tag, attrs = {}, ...children) {
    this.tagName = tag;
    this.attrs = {};
    this.className = '';
    this.disabled = false;
    this.parentElement = null;
    this.childNodes = [];
    this.handlers = {};
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'class') this.className = v;
      else if (k === 'disabled') this.disabled = v;
      else if (k.startsWith('on')) this.handlers[k.slice(2)] = v;
      else this.attrs[k] = String(v);
    }
    this.append(...children);
  }

  append(...nodes) {
    for (const n of nodes) {
      if (n === null || n === undefined || n === false) continue;
      if (n instanceof Element) n.parentElement = this;
      this.childNodes.push(n);
    }
  }

  replaceChildren(...nodes) {
    for (const c of this.children) c.parentElement = null;
    this.childNodes = [];
    this.append(...nodes);
  }

  remove() {
    if (!this.parentElement) return;
    this.parentElement.childNodes = this.parentElement.childNodes.filter((n) => n !== this);
    this.parentElement = null;
  }

  get children() {
    return this.childNodes.filter((n) => n instanceof Element);
  }

  getAttribute(name) {
    if (name === 'class') return this.className;
    return name in this.attrs ? this.attrs[name] : null;
  }

  get textContent() {
    return this.childNodes.map((n) => (n instanceof Element ? n.textContent : n)).join('');
  }

  // As rendered: blocks sit on lines of their own.
  get innerText() {
    let out = '';
    for (const n of this.childNodes) {
      if (!(n instanceof Element)) out += n;
      else if (BLOCKS.has(n.tagName)) out += `\n${n.innerText}\n`;
      else out += n.innerText;
    }
    return out.replace(/\n+/g, '\n').replace(/^\n|\n$/g, '');
  }

  * descendants() {
    for (const c of this.children) {
      yield c;
      yield* c.descendants();
    }
  }

  querySelectorAll(selector) {
    return [...this.descendants()].filter(matcher(selector));
  }

  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null;
  }

  closest(selector) {
    for (let e = this; e; e = e.parentElement) if (matcher(selector)(e)) return e;
    return null;
  }

  scrollIntoView() {}

  click() {
    if (!this.disabled) this.handlers.click?.();
  }

  dispatchEvent(event) {
    this.handlers[event.type]?.(event);
  }
}

class TextArea extends Element {
  constructor(attrs) {
    super('textarea', attrs);
    this.current = '';
  }
  get value() {
    return this.current;
  }
  set value(v) {
    this.current = String(v);
  }
}

module.exports = { Element, TextArea };
