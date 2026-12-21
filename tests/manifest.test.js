'use strict';
// The wiring between the files, which no test of a single file sees.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { ROOT, read } = require('./support/browser.js');

const manifest = JSON.parse(read('manifest.json'));
const code = ['background.js', 'content.js', 'popup.js'].map(read).join('\n');

test('every file the manifest names exists', () => {
  const files = [
    manifest.background.service_worker, manifest.action.default_popup,
    ...Object.values(manifest.icons), ...Object.values(manifest.action.default_icon),
    ...manifest.content_scripts.flatMap((c) => [...c.js, ...c.css]),
  ];
  assert.equal(files.length, 10);
  for (const f of files) assert.ok(fs.existsSync(path.join(ROOT, f)), f);
});

test('each icon is a PNG of the size the manifest gives it', () => {
  for (const [size, file] of Object.entries({ ...manifest.icons, ...manifest.action.default_icon })) {
    const png = fs.readFileSync(path.join(ROOT, file));
    assert.equal(png.toString('latin1', 1, 4), 'PNG', file);
    assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [Number(size), Number(size)], file);
  }
});

test('every file the popup and the background script load exists', () => {
  const html = read('popup.html');
  const files = [...html.matchAll(/(?:src|href)="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(files, ['popup.css', 'icons/icon32.png', 'popup.js']);
  files.push(...[...code.matchAll(/iconUrl: '([^']+)'/g)].map((m) => m[1]));
  files.push(...[...code.matchAll(/files: \['([^']+)'\]/g)].map((m) => m[1]));
  assert.equal(files.length, 5);
  for (const f of files) assert.ok(fs.existsSync(path.join(ROOT, f)), f);
});

test('every permission is used, and none that is used is missing', () => {
  const uses = {
    scripting: /chrome\.scripting\./,
    clipboardRead: /navigator\.clipboard\.readText/,
    notifications: /chrome\.notifications\./,
  };
  assert.deepEqual([...manifest.permissions].sort(), Object.keys(uses).sort());
  for (const [name, re] of Object.entries(uses)) assert.match(code, re, name);

  // The chrome.* areas in use. runtime, tabs and windows need no permission for what is called.
  const areas = new Set([...code.matchAll(/\bchrome\.(\w+)\./g)].map((m) => m[1]));
  assert.deepEqual([...areas].sort(), ['notifications', 'runtime', 'scripting', 'tabs', 'windows']);
});

test('the page script runs on StealthWriter only, and the one other host is this computer', () => {
  const sites = ['https://stealthwriter.ai/*', 'https://app.stealthwriter.ai/*'];
  assert.deepEqual(manifest.host_permissions, [...sites, 'http://127.0.0.1/*']);
  assert.deepEqual(manifest.content_scripts.map((c) => c.matches), [sites]);
  const hosts = new Set([...code.matchAll(/https?:\/\/([\w.-]+)/g)].map((m) => m[1]));
  assert.deepEqual([...hosts].sort(), ['127.0.0.1', 'stealthwriter.ai']);
});

test('no em dash, en dash or ellipsis character in any file of the project', () => {
  const skip = new Set(['.git', '.cache', 'node_modules', 'icons']);
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).filter((e) => !skip.has(e.name))
    .flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
  const characters = new RegExp(`[${String.fromCharCode(0x2014, 0x2013, 0x2026)}]`);
  const files = walk(ROOT);
  assert.ok(files.length > 5);
  for (const f of files) assert.doesNotMatch(fs.readFileSync(f, 'utf8'), characters, f);
});
