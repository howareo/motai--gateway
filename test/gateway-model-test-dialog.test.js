import test from 'node:test';
import assert from 'node:assert/strict';
import { openModelTestDialog } from '../public/channel-editor/model-test-dialog.js';
import { editorDOM } from './helpers/editor-dom.js';

function setup(runTest = async () => ({ state: 'completed', success: true, latencyMs: 250 }),
  { channel = { name: '渠道 A', models: ['Model/A', 'Model/B'] }, poolId = 'pool-a' } = {}) {
  const ui = editorDOM('<template id="gateway-channel-template"></template>');
  const host = ui.document.createElement('section'), calls = [];
  const dialog = openModelTestDialog({ host, channel, poolId, poolName: '分组 A',
    runTest: (...args) => { calls.push(args[0]); return runTest(...args); }, trigger: ui.trigger,
    duration: (value) => `${value} ms`, failureReason: (result) => `HTTP ${result.statusCode}` });
  let removed = false;
  dialog.remove = () => { removed = true; };
  const rows = () => dialog.querySelectorAll('[data-test-model]');
  return { ...ui, dialog, calls, rows, removed: () => removed };
}

test('opening the model dialog sends nothing; choosing one model displays only its result without saving config', async () => {
  const ui = setup(); assert.equal(ui.dialog.open, true); assert.deepEqual(ui.calls, []);
  assert.equal(ui.rows().length, 2);
  await ui.rows()[1].querySelector('button').dispatch('click');
  assert.deepEqual(ui.calls, ['Model/B']);
  assert.equal(ui.rows()[0].querySelector('[role="status"]').textContent, '未检测');
  assert.equal(ui.rows()[1].querySelector('[role="status"]').textContent, '通过 · 250 ms');
  const search = ui.dialog.querySelector('input'); search.value = 'model/b'; await search.dispatch('input');
  assert.equal(ui.rows()[0].hidden, true); assert.equal(ui.rows()[1].hidden, false);
  search.value = ''; await search.dispatch('input');
  assert.equal(ui.rows()[1].querySelector('[role="status"]').textContent, '通过 · 250 ms', 'search preserves results');
  ui.dialog.oncancel({ preventDefault() {} });
  assert.equal(ui.removed(), true); assert.equal(ui.document.activeElement, ui.trigger);
});

test('persisted model results survive close and page reload, stay pool-scoped and update after retesting', async () => {
  const channel = { name: '渠道 A', models: ['Model/A', 'Model/B'], modelTestResults: [
    { poolId: 'pool-a', model: 'Model/A', state: 'completed', success: true, latencyMs: 125, checkedAt: '2026-11-25T00:00:00Z' },
    { poolId: 'pool-b', model: 'Model/B', state: 'completed', success: true, latencyMs: 99, checkedAt: '2026-11-25T00:00:00Z' }
  ] };
  const ui = setup(async () => {
    const result = { poolId: 'pool-a', model: 'Model/A', state: 'completed', success: false,
      statusCode: 503, latencyMs: 400, checkedAt: '2026-11-25T01:00:00Z' };
    channel.modelTestResults[0] = result;
    return result;
  }, { channel });
  assert.match(ui.rows()[0].querySelector('[role="status"]').textContent, /^通过 · 125 ms · /);
  assert.equal(ui.rows()[1].querySelector('[role="status"]').textContent, '未检测', 'other pool results must not leak');
  assert.deepEqual(ui.calls, [], 'restoring results does not send a probe');
  await ui.rows()[0].querySelector('button').dispatch('click');
  assert.match(ui.rows()[0].querySelector('[role="status"]').textContent, /^HTTP 503 · 400 ms · /);
  ui.dialog.close();
  const reopened = setup(undefined, { channel: structuredClone(channel) });
  assert.equal(reopened.rows()[0].dataset.result, 'failure');
  assert.match(reopened.rows()[0].querySelector('[role="status"]').textContent, /^HTTP 503 · 400 ms · /);
  assert.deepEqual(reopened.calls, []);
});

test('one in-flight model test blocks additional sends; failures and pending outcomes stay visible', async () => {
  let complete;
  const ui = setup(() => new Promise((resolve) => { complete = resolve; }));
  const running = ui.rows()[0].querySelector('button').dispatch('click');
  await ui.rows()[1].querySelector('button').dispatch('click');
  assert.deepEqual(ui.calls, ['Model/A']);
  assert.equal(ui.rows()[1].querySelector('button').disabled, true);
  complete({ state: 'completed', success: false, statusCode: 503, latencyMs: 100 }); await running;
  assert.equal(ui.rows()[0].querySelector('[role="status"]').textContent, 'HTTP 503 · 100 ms');
  assert.equal(ui.rows()[1].querySelector('button').disabled, false);
  const pending = ui.rows()[1].querySelector('button').dispatch('click');
  complete({ state: 'accepted', waitTimedOut: true }); await pending;
  assert.equal(ui.rows()[1].dataset.result, 'pending');
  assert.match(ui.rows()[1].querySelector('[role="status"]').textContent, /稍后查看探活记录/);
});
