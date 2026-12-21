'use strict';
// A stand-in for StealthWriter's Humanizer page, built from what README.md ("How it reads the
// page") says about the live one. It is not the live site: it proves what the extension does with
// a page of this shape, not that StealthWriter still has this shape.

const { Element, TextArea } = require('./dom.js');

const el = (tag, attrs, ...children) => new Element(tag, attrs, ...children);

// Sentences of a result. Plain strings between them are the spaces and paragraph breaks.
const red = (text) => ({ text, color: 'red' });
const green = (text) => ({ text, color: 'emerald' });

// What the page makes of a text unless a test says otherwise: every sentence reworded and green.
const reword = (text) =>
  text.split(/(?<=[.!?])(\s+)/).map((s, i) => (i % 2 ? s : green(`Reworded: ${s}`)));

/*
 * plan, used, limit   the account, as the page's own data shows it
 * humanize(text, n)   the result of the n-th press of Humanize: sentences and the text between them
 * delayMs             how long Humanize takes
 * alternatives        sentence text -> rounds; each round is what the window then offers, as
 *                     [label, text, color]. The first round is there on opening, each press of
 *                     "New alternatives" shows the next, and the last one repeats.
 * result, input       what is on the page already
 * refuse              the page answers Humanize with its "usage reached" window
 * ignoreChoice        choosing an option closes the window but changes nothing
 * readyAfterMs        when the editor appears; Infinity for a page without one
 */
class Humanizer {
  constructor(clock, options = {}) {
    Object.assign(this, {
      plan: 'Starter', used: 0, limit: 50, delayMs: 4000, readyAfterMs: 0,
      humanize: reword, alternatives: {}, result: [], input: '',
      model: 'mini', level: 8, version: '5.2', resets: 'resets at 5:45 AM (19h 2m)',
      refuse: false, ignoreChoice: false, usageFails: false,
    }, options);
    this.clock = clock;
    this.humanized = []; // each text Humanize was pressed for, with the settings at that moment
    this.windows = []; // each sentence whose alternatives were opened
    this.chosen = []; // each option picked: { from, to }
    this.generated = 0; // presses of "New alternatives"

    this.document = el('document');
    this.resultBox = el('div', { class: 'text-base whitespace-pre-wrap' });
    this.settings = el('div');
    this.textarea = this.makeInput();
    this.button = el('button', { onclick: () => this.pressHumanize() }, 'Humanize');
    if (this.readyAfterMs === 0) this.mount();
    else if (this.readyAfterMs !== Infinity) clock.setTimeout(() => this.mount(), this.readyAfterMs);
  }

  mount() {
    this.document.append(
      el('div', {}, el('span', {}, `${this.used} / ${this.limit}`), el('span', {}, this.resets)),
      this.settings,
      el('div', {}, this.textarea, this.button),
      el('div', {}, el('div', {}, el('h3', {}, 'Humanized Result')), el('div', {}, this.resultBox)),
    );
    this.drawSettings();
    this.drawResult();
  }

  // React keeps its own copy of the value. Setting `.value` on the element updates that copy, so
  // the input event that follows looks like no change and is dropped; only the prototype's setter
  // goes round it.
  makeInput() {
    const input = new TextArea({
      oninput: () => {
        const v = input.current;
        if (v !== reactKnows) this.input = reactKnows = v;
      },
    });
    input.current = this.input;
    let reactKnows = this.input;
    Object.defineProperty(input, 'value', {
      get: () => input.current,
      set: (v) => { input.current = reactKnows = String(v); },
    });
    return input;
  }

  drawSettings() {
    const tab = (id, name) => {
      const locked = id === 'pro' && this.plan === 'Free';
      return el('button', {
        role: 'tab', 'aria-selected': this.model === id, ...(locked && { 'aria-disabled': true }),
        onclick: () => {
          if (locked || this.stuckSettings) return;
          this.model = id;
          this.drawSettings();
        },
      }, `Ghost ${this.version} ${name}`);
    };
    const levels = Array.from({ length: 10 }, (_, i) => el('button', {
      role: 'radio', 'aria-label': `Level ${i + 1}`, 'aria-checked': this.level === i + 1,
      onclick: () => {
        if (this.stuckSettings) return;
        this.level = i + 1;
        this.drawSettings();
      },
    }));
    this.settings.replaceChildren(tab('mini', 'Mini'), tab('pro', 'Pro'), ...levels);
  }

  drawResult() {
    this.resultBox.replaceChildren(...this.result.map((s) => typeof s === 'string' ? s : el('span', {
      role: 'button', class: `rounded bg-${s.color}-500/20`, onclick: () => this.openWindow(s),
    }, s.text)));
  }

  show(result) {
    this.result = result;
    this.drawResult();
  }

  pressHumanize() {
    const text = this.input; // what React has, not what the element shows
    if (this.refuse) {
      const box = el('div', { role: 'alertdialog' }, el('h2', {}, 'Daily humanization usage reached'),
        el('button', { onclick: () => box.remove() }, 'Maybe later'));
      this.document.append(box);
      return;
    }
    this.humanized.push({ text, model: this.model, level: this.level });
    this.used++;
    const n = this.humanized.length;
    this.clock.setTimeout(() => this.show(this.humanize(text, n)), this.delayMs);
  }

  openWindow(sentence) {
    this.windows.push(sentence.text);
    const rounds = this.alternatives[sentence.text] || [[]];
    const options = el('div');
    const box = el('div', { role: 'dialog' });
    const close = () => box.remove();
    let round = 0;
    const draw = () => options.replaceChildren(...rounds[Math.min(round, rounds.length - 1)].map(
      ([label, text, color]) => el('button', {
        class: 'group w-full',
        onclick: () => {
          this.chosen.push({ from: sentence.text, to: text });
          if (!this.ignoreChoice) Object.assign(sentence, { text, color });
          this.drawResult();
          this.clock.setTimeout(close, 200);
        },
      }, el('div', {}, label, el('span', { class: `size-2 rounded-full bg-${color}-500` })), el('p', {}, text))
    ));
    const more = el('button', {
      onclick: () => {
        this.generated++;
        more.replaceChildren('Generating...');
        this.clock.setTimeout(() => {
          round++;
          draw();
          more.replaceChildren('New alternatives');
        }, 1500);
      },
    }, 'New alternatives');
    draw();
    box.append(el('button', { onclick: close }), el('h2', {}, 'Choose alternative'), options, more);
    this.document.append(box);
  }

  get text() {
    return this.result.map((s) => (typeof s === 'string' ? s : s.text)).join('');
  }

  // GET /dashboard/humanizer: the page's data as Next.js embeds it, quotes escaped.
  async fetch(url) {
    if (url !== '/dashboard/humanizer') throw new Error(`The page script asked for ${url}`);
    if (this.usageFails) throw new TypeError('Failed to fetch');
    const data = JSON.stringify({ planName: this.plan, usage: { humanize: { used: this.used, limit: this.limit } } });
    return { ok: true, text: async () => `<script>self.__next_f.push([1,${JSON.stringify(data)}])</script>` };
  }
}

module.exports = { Humanizer, red, green };
