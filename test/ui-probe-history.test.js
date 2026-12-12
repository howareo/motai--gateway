import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
const source = app.slice(app.indexOf('const { createProbeHistory, syncProbeHistory } ='), app.indexOf('const probeStateLabels ='));

function setup() {
  let document;
  class Element {
    children = []; attributes = {}; dataset = {}; style = {}; listeners = {}; open = false;
    constructor(tag) { this.tagName = tag; }
    append(...children) { for (const child of children) { child.parentElement = this; this.children.push(child); } }
    replaceChildren(...children) { for (const child of this.children) child.parentElement = null; this.children = []; this.append(...children); }
    setAttribute(name, value) { this.attributes[name] = value; }
    addEventListener(name, fn) { (this.listeners[name] ||= []).push(fn); }
    send(name, options = {}) { for (const fn of this.listeners[name] || []) fn({ target: this, preventDefault() {}, ...options }); }
    click() { this.send('click'); }
    focus() { document.activeElement = this; this.send('focus'); }
    contains(node) { return node === this || this.children.some((child) => child.contains(node)); }
    get isConnected() { return document.body.contains(this); }
    get offsetWidth() { return 316; }
    get offsetHeight() { return 300; }
    getBoundingClientRect() { return { left: 20, right: 336, top: 100, bottom: 120 }; }
    show() { this.open = true; }
    showModal() { this.open = true; }
    close() { this.open = false; queueMicrotask(() => this.send('close')); }
  }
  const all = (root) => [root, ...root.children.flatMap(all)];
  document = { body: new Element('body'), createElement: (tag) => new Element(tag),
    querySelectorAll: (selector) => all(document.body).filter((el) => el.className?.split(' ').includes(selector.slice(1))) };
  const context = vm.createContext({ document, window: { innerWidth: 1280, innerHeight: 720 }, Date, queueMicrotask });
  const history = vm.runInContext(`${source}\n({ createProbeHistory, syncProbeHistory })`, context);
  const channel = (count = 60, flags = {}) => ({ id: 'channel-1', name: '探活测试', enabled: true, recentProbes: Array.from({ length: count }, (_, i) => ({
    checkedAt: new Date(2026, 11, 2, 10, i).toISOString(), success: i !== 0, source: i === 0 ? 'manual' : 'auto',
    statusCode: i === 0 ? 502 : 200, model: 'test-model', latencyMs: 123, message: i === 0 ? '<b>upstream failure</b>' : '',
  })), ...flags });
  const render = (value) => { const block = history.createProbeHistory(value, (ms) => `${ms} ms`); document.body.append(block); return block; };
  const byClass = (name) => document.querySelectorAll(`.${name}`);
  return { context: history, document, channel, render, byClass };
}

test('probe history shows 20 slots but keeps all records, exact time and error details accessible', async () => {
  const ui = setup();
  const channel = ui.channel();
  const block = ui.render(channel);
  const [strip, meta] = block.children;
  assert.equal(strip.children.length, 20);
  assert.equal(strip.children.filter((node) => node.tabIndex === 0).length, 1);
  assert.match(strip.children[0].attributes['aria-label'], /2026-12-02 10:40:00/);
  assert.equal(meta.children[1].textContent, '全部 60 ▾');
  meta.children[1].click();
  const dialog = ui.byClass('probe-inspector')[0];
  const matrix = ui.byClass('probe-matrix')[0];
  assert.equal(dialog.open, true);
  assert.equal(matrix.children.length, 60);
  matrix.send('keydown', { key: 'Home' });
  assert.equal(ui.byClass('probe-detail-time')[0].textContent, '2026-12-02 10:00:00');
  assert.match(ui.byClass('probe-detail-status')[0].textContent, /HTTP 502 · 手动检测 · #1\/60/);
  assert.equal(ui.byClass('probe-detail-msg')[0].textContent, '<b>upstream failure</b>');
  assert.equal(matrix.children[0].attributes['aria-pressed'], 'true');
  assert.equal(ui.document.activeElement, matrix.children[0]);
  matrix.send('keydown', { key: 'ArrowDown' });
  assert.equal(ui.byClass('probe-detail-time')[0].textContent, '2026-12-02 10:10:00');
  const refreshed = { ...channel, recentProbes: channel.recentProbes.slice(5) };
  ui.context.syncProbeHistory([refreshed]);
  assert.equal(dialog.open, true);
  assert.equal(matrix.children.length, 55);
  assert.equal(ui.byClass('probe-detail-time')[0].textContent, '2026-12-02 10:10:00');
  assert.equal(matrix.children[5].attributes['aria-pressed'], 'true');
  assert.equal(channel.recentProbes.length, 60, 'display never modifies history');
  dialog.close();
  await Promise.resolve();
  assert.equal(ui.document.activeElement, meta.children[1]);
});

test('probe history preserves paused and disabled history, without inventing controls for empty data', () => {
  const ui = setup();
  for (const flags of [{ probePaused: true }, { enabled: false }]) {
    const block = ui.render(ui.channel(3, flags));
    assert.equal(block.children[0].children.length, 20);
    assert.equal(block.children[0].children.filter((node) => node.tagName === 'button').length, 3);
    assert.match(block.children[1].children[0].textContent, flags.enabled === false ? /已停用/ : /已暂停/);
  }
  const empty = ui.render(ui.channel(0));
  assert.equal(empty.children.length, 1);
  assert.equal(empty.children[0].children.length, 20);
  assert.ok(empty.children[0].children.every((node) => node.attributes['aria-hidden'] === 'true'));
});

test('keyboard selection opens the same record and polling closes removed channel details', async () => {
  const ui = setup();
  const block = ui.render(ui.channel());
  const buttons = block.children[0].children;
  buttons[19].send('keydown', { key: 'ArrowLeft' });
  assert.equal(ui.document.activeElement, buttons[18]);
  assert.equal(ui.byClass('probe-inspector')[0].dataset.mode, 'peek');
  buttons[18].click();
  await Promise.resolve();
  const dialog = ui.byClass('probe-inspector')[0];
  assert.equal(dialog.open, true, 'peek-to-modal conversion survives the queued close event');
  assert.equal(dialog.dataset.mode, 'pinned');
  assert.match(ui.byClass('probe-detail-status')[0].textContent, /#59\/60/);
  ui.context.syncProbeHistory([]);
  await Promise.resolve();
  assert.equal(dialog.open, false);
});
