import { closeOnBackdrop } from './model-picker.js';

export function openModelTestDialog({ host, channel, poolId, poolName, runTest, duration, failureReason, trigger }) {
  const document = host.ownerDocument;
  const make = (tag, text = '', className = '') => {
    const node = document.createElement(tag); node.textContent = text; node.className = className; return node;
  };
  const dialog = make('dialog', '', 'fetch-models-dialog');
  dialog.setAttribute('aria-label', `${channel.name} 模型检测`);
  const shell = make('div', '', 'fetch-models-shell');
  const header = make('header', '', 'dialog-heading');
  const title = make('div'); title.append(make('h2', '模型检测'), make('p', `${channel.name} · ${poolName}`, 'form-hint'));
  const close = make('button', '×', 'icon-button'); close.type = 'button'; close.setAttribute('aria-label', '关闭模型检测');
  close.addEventListener('click', () => dialog.close()); header.append(title, close);
  const toolbar = make('div', '', 'fetch-models-toolbar');
  const search = make('input'); search.type = 'search'; search.placeholder = '搜索模型…'; search.setAttribute('aria-label', '搜索模型');
  toolbar.append(search);
  const body = make('div', '', 'fetch-models-body');
  const hint = make('p', '显示各模型最近一次检测结果和时间，关闭或刷新后保留。点击检测才发起实际请求，可能产生费用；关闭窗口不取消已发出的请求。', 'form-hint');
  const savedResults = new Map((channel.modelTestResults || []).filter((result) => result.poolId === poolId).map((result) => [result.model, result]));
  const rows = [], buttons = [];
  let running = false;
  for (const modelId of [...new Set(channel.models || [])]) {
    const row = make('div', '', 'model-test-row'); row.setAttribute('data-test-model', modelId);
    const name = make('span', modelId, 'model-picker-id'); name.title = modelId;
    const status = make('span', '未检测', 'form-hint'); status.setAttribute('role', 'status');
    const showResult = (result) => {
      if (result?.state === 'completed') {
        row.dataset.result = result.success ? 'success' : 'failure';
        const checkedAt = result.checkedAt ? new Date(result.checkedAt).toLocaleString('zh-CN', { hour12: false }) : '';
        status.textContent = `${result.success ? '通过' : failureReason(result)} · ${duration(result.latencyMs ?? result.waitedMs)}${checkedAt ? ` · ${checkedAt}` : ''}`;
      } else {
        row.dataset.result = result?.state === 'error' ? 'failure' : 'pending';
        status.textContent = result?.message || (result?.waitTimedOut ? '等待超时，稍后查看探活记录' : '检测进行中，稍后查看探活记录');
      }
    };
    if (savedResults.has(modelId)) showResult(savedResults.get(modelId));
    const button = make('button', '检测', 'button button-secondary'); button.type = 'button';
    button.setAttribute('aria-label', `检测 ${modelId}`);
    button.addEventListener('click', async () => {
      if (running) return;
      running = true; for (const item of buttons) item.disabled = true;
      status.textContent = '检测中…'; row.dataset.result = 'running';
      try {
        const result = await runTest(modelId, button);
        showResult(result);
      } catch (error) { row.dataset.result = 'failure'; status.textContent = error.message; }
      finally { running = false; for (const item of buttons) item.disabled = false; }
    });
    row.append(name, status, button); body.append(row); rows.push({ row, modelId }); buttons.push(button);
  }
  const empty = make('p', '没有匹配的已配置模型', 'form-hint'); empty.hidden = rows.length > 0; body.append(empty);
  search.addEventListener('input', () => {
    const query = search.value.trim().toLowerCase();
    for (const { row, modelId } of rows) row.hidden = !modelId.toLowerCase().includes(query);
    empty.hidden = rows.some(({ row }) => !row.hidden);
  });
  shell.append(header, toolbar, body, hint); dialog.append(shell); host.append(dialog);
  dialog.oncancel = (event) => { event.preventDefault(); dialog.close(); };
  dialog.onclose = () => { dialog.remove(); if (trigger?.isConnected) trigger.focus(); };
  closeOnBackdrop(dialog, () => dialog.close());
  dialog.showModal(); search.focus();
  return dialog;
}
