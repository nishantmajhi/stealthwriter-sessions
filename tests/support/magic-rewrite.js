'use strict';
// A stand-in for the server in the Magic ReWrite desktop app (extension.go): the same two
// addresses, the same refusals. `requests` keeps exactly what came over the wire.

const STATES = ['working', 'done', 'partial', 'error'];

class MagicRewrite {
  constructor({ parts, settings, port = 50123, token = '0123456789abcdef0123456789abcdef' }) {
    this.port = port;
    this.token = token;
    this.job = {
      app: 'magic-rewrite',
      parts: parts.map((text, index) => (typeof text === 'string' ? { index, text } : text)),
      settings: { model: 'mini', level: 8, checkOriginal: false, passes: 1, ...settings },
    };
    this.requests = [];
    this.reports = []; // the ones it accepted
    this.running = true;
  }

  get url() {
    return `https://stealthwriter.ai/dashboard/humanizer#mrw=${this.port}.${this.token}`;
  }

  // The document was closed: the job is forgotten, the server stays up.
  close() {
    this.closed = true;
  }

  async fetch(url, { method = 'GET', headers = {}, body } = {}) {
    this.requests.push({ method, url, headers: { ...headers }, body });
    if (!this.running) throw new TypeError('Failed to fetch');
    const answer = (status, json) => ({ ok: status < 300, status, json: async () => json });
    const u = new URL(url);
    if (u.host !== `127.0.0.1:${this.port}`) throw new TypeError('Failed to fetch');
    const path = `/mrw/job/${this.token}`;
    if (this.closed || ![path, `${path}/report`].includes(u.pathname)) return answer(404);
    if (u.pathname === path) return method === 'GET' ? answer(200, this.job) : answer(405);
    if (method !== 'POST') return answer(405);
    if (!String(headers['Content-Type']).startsWith('application/json')) return answer(415);
    const rep = JSON.parse(body);
    if (!STATES.includes(rep.state) || !this.job.parts.some((p) => p.index === rep.index)) return answer(400);
    this.reports.push(rep);
    this.onReport?.(rep);
    return answer(204);
  }
}

module.exports = { MagicRewrite };
