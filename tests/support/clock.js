'use strict';
// Time that moves only when a test moves it. The page script waits minutes for StealthWriter and
// sleeps between clicks; here those waits cost nothing and happen in the same order every run.

class Clock {
  constructor() {
    this.now = Date.UTC(2026, 0, 5, 9, 0, 0);
    this.timers = [];
    this.nextId = 1;
    this.setTimeout = (fn, ms = 0, ...args) => {
      const id = this.nextId++;
      this.timers.push({ id, at: this.now + Math.max(0, Number(ms) || 0), run: () => fn(...args) });
      return id;
    };
    this.clearTimeout = (id) => {
      this.timers = this.timers.filter((t) => t.id !== id);
    };
    const clock = this;
    this.Date = class extends Date {
      constructor(...args) {
        super(...(args.length ? args : [clock.now]));
      }
      static now() {
        return clock.now;
      }
    };
  }

  // Let every promise that can already move, move. No time passes.
  async settle() {
    for (let i = 0; i < 3; i++) await new Promise((r) => setImmediate(r));
  }

  // Run timers in order until `done()` is true. Fails when nothing is left that could make it
  // true, or when it is still false after `limitMs` on this clock.
  async until(done, what = 'the condition', limitMs = 60 * 60 * 1000) {
    const start = this.now;
    for (;;) {
      await this.settle();
      if (done()) return;
      const next = this.timers.reduce((a, b) => (!a || b.at < a.at ? b : a), null);
      if (!next) throw new Error(`Nothing left to wait for, and still not: ${what}`);
      if (next.at - start > limitMs) throw new Error(`Still not after ${limitMs / 60000} minutes: ${what}`);
      this.timers = this.timers.filter((t) => t !== next);
      this.now = Math.max(this.now, next.at);
      next.run();
    }
  }

  // Let `ms` go by, running whatever falls due.
  async pass(ms) {
    let over = false;
    this.setTimeout(() => { over = true; }, ms);
    await this.until(() => over, `${ms} ms to pass`, ms + 1);
  }
}

module.exports = { Clock };
