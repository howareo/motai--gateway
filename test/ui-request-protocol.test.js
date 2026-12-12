import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
const source = (name) => {
  const tail = app.slice(app.indexOf(`function ${name}(`));
  return tail.slice(0, tail.slice(1).search(/\n(?:async )?function /) + 1);
};
const context = vm.createContext({
  document: { createElement: () => ({ children: [], classList: { add() {} }, append(...nodes) { this.children.push(...nodes); }, querySelector() {}, addEventListener() {} }) },
  applyChannelColor() {}, callerName: (name) => name, isClientCancelled: () => false,
  formatTime: () => '', formatCost: () => '', formatMs: () => '', decimal: { format: String }, latencyTiers: () => ({}),
  state: {}, elements: { requestBody: { children: [], replaceChildren() { this.children = []; }, append(row) { this.children.push(row); } },
    ...Object.fromEntries(['requestEmpty', 'requestPagination', 'requestPageSummary', 'requestPageCurrent', 'requestPagePrev', 'requestPageNext', 'requestPageFirst', 'requestPageLast'].map((key) => [key, {}])) },
  providerLabelFamily: {}, modelProviderOf: () => 'other', modelPersonaLabel: () => '', costNode: () => '',
  requestDetailButton: () => '', reasoningNode: () => '', tokenGrid: () => '', latencyWithWaterfall: () => '',
  cell: (content, className) => ({ className, textContent: typeof content === 'string' ? content : '', children: typeof content === 'object' ? [content] : [] }),
});
vm.runInContext(['requestErrorStatus', 'requestErrorMessage', 'requestProtocolLabel', 'routeNode', 'requestDetailFields', 'renderRequests'].map(source).join('\n'), context);

test('request protocol has its own column and stays explicit in details', () => {
  const table = html.match(/<table class="data-table request-table">([\s\S]*?)<\/table>/)[1];
  const headings = [...table.matchAll(/<th(?:\s[^>]*)?>([^<]*)<\/th>/g)].map((match) => match[1]);
  assert.equal(headings.length, 8);
  assert.equal(headings[3], '协议');
  assert.equal([...table.matchAll(/<col>/g)].length, headings.length);
  for (const [protocol, expected] of [
    ['responses', 'Responses'], ['chat_completions', 'Chat Completions'], ['messages', 'Messages'],
    ['gemini_generate_content', 'Gemini'], ['count_tokens', 'Count Tokens'],
    [undefined, '未知'], [null, '未知'], ['future_protocol', '未知'], ['__proto__', '未知'],
  ]) {
    for (const kind of ['success', 'error']) {
      const log = { kind, protocol, model: 'not-a-protocol', providerFamily: 'other', channelName: 'Relay',
        channelRoute: ['Relay'], stream: protocol === 'responses' };
      context.state.requestPageData = { mode: 'gateway', items: [log], total: 1, pageSize: 50 };
      context.renderRequests();
      const row = context.elements.requestBody.children[0];
      assert.equal(row.children.length, headings.length);
      assert.equal(row.children[3].className, 'request-protocol');
      assert.equal(row.children[3].textContent, expected);
      assert.match(row.children[3].title, /客户端调用网关|该日志未记录协议/);
      assert.equal(row.children[1].children[0].children.length, 2);
      assert.ok(!row.children[1].children[0].children.some((node) => node.className === 'request-protocol'));
      assert.equal(Object.fromEntries(context.requestDetailFields(log))['协议'], expected);
    }
  }
});
