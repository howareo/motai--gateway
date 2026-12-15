import test from 'node:test';
import assert from 'node:assert/strict';
import { ConfigPublisher } from '../src/gateway/config-publisher.js';
import { GatewayUpstreamClient } from '../src/gateway/upstream-client.js';
import { WalletService } from '../src/wallet-service.js';

const secret = 'sk-abcd-long-model-secret-wxyz';
const masked = 'abcd**********wxyz';
const channel = { id: '1025', name: 'relay', base_url: 'https://relay.invalid', credential_ref: 'key', credential_version: '2' };
const credentials = { entries: [{ credential_ref: 'key', credential_version: '1', secret: 'sk-old-key' },
  { credential_ref: 'key', credential_version: '2', secret }] };
const publisher = () => Object.assign(new ConfigPublisher({ directory: 'unused', client: {} }), {
  current: { config: { channels: [channel] }, credentials },
});

test('token group matching uses only the current channel key and the exact New API mask', () => {
  const config = publisher();
  for (const token of [secret, secret.slice(3), masked, `sk-${masked}`]) assert.equal(config.channelTokenMatches('1025', token), true);
  for (const token of ['sk-old-key', 'abcd*wxyz', 'abcd**********other', '', null]) assert.equal(config.channelTokenMatches('1025', token), false);
  assert.equal(config.channelTokenMatches('missing', secret), false);
});

function fixture({ rows = [{ key: masked, group: 'Gemini特价' }], total = rows.length,
  ratio = 0.4, configured = true, origin = channel.base_url, data = [] } = {}) {
  const calls = [], config = publisher();
  const state = { accountKey: configured ? 'selected-account' : null };
  const store = { state: () => state, credential: (key) => key === 'selected-account'
    ? { adapter: 'newapi', origin, current: 'selected-account-token' } : null };
  const service = new WalletService({ store, client: { channels: async () => [channel] }, request: async (request) => {
    calls.push(request);
    if (request.pathname === '/api/token/?p=1&size=100') return { success: true, data: { items: rows, total } };
    if (request.pathname === '/api/pricing') return { data, group_ratio: { Gemini特价: ratio, unrelated: 0.01 } };
    throw new Error('unexpected request');
  } });
  return { calls, state, service, resolve: (options) => service.readNewAPIGroupRatio('1025', (value) => config.channelTokenMatches('1025', value), options) };
}

test('actual mapped names must resolve one common group; exact account evidence wins even with legacy body limits', async () => {
  const a = { model_name: 'vendor/a', enable_groups: ['unrelated', 'Gemini特价'] };
  const b = { model_name: 'b', enable_groups: ['unrelated'] };
  const models = [{ modelId: 'a', upstreamModel: 'vendor/a' }, { modelId: 'b' }];
  const config = { channels: [{ id: '1025', models }] };
  let f = fixture({ configured: false, data: [a, b] }), failure = 'group_unresolved';
  const client = new GatewayUpstreamClient({ getConfig: () => config,
    client: { billingProbe: async () => ({ format_version: 1, channel_id: '1025', state: 'unknown', multiplier: null,
      source: 'unavailable', error_class: failure, observed_at: new Date().toISOString() }) },
    resolveBillingGroup: (_, options) => f.resolve(options) });
  const probe = () => client.probeSub2Billing('1025');
  const inferred = await probe();
  assert.equal(inferred.source, 'newapi.model_group');
  assert.equal(inferred.effective_rate_multiplier, 0.01);
  assert.deepEqual(f.calls, [{ origin: channel.base_url, pathname: '/api/pricing' }]);
  for (const data of [[a], [a, a, b], [a, { ...b, enable_groups: a.enable_groups }],
    [{ ...a, enable_groups: ['Gemini特价'] }, b], [a, { ...b, enable_groups: ['auto'] }]]) {
    f = fixture({ configured: false, data });
    assert.equal((await probe()).error_class, 'group_unresolved');
  }
  failure = 'response_too_large';
  f = fixture({ configured: false, data: [a, b] });
  assert.equal((await probe()).error_class, failure);
  f = fixture({ data: [a, b] });
  assert.equal((await probe()).source, 'newapi.token_group');
  f = fixture({ origin: 'https://other.invalid', data: [a, b] });
  assert.equal((await probe()).error_class, failure);
  assert.equal(f.calls.length, 0);
});

test('account token metadata resolves the channel group without names, old ratios or credential disclosure', async () => {
  const f = fixture({ rows: [null, { key: 'aaaa**********zzzz', group: 'unrelated' }, { key: masked, group: 'Gemini特价' }] });
  const result = await f.resolve();
  assert.equal(result.effective_rate_multiplier, 0.4);
  assert.equal(result.upstream_group, 'Gemini特价');
  assert.equal(result.source, 'newapi.token_group');
  assert.deepEqual(f.calls.map(({ pathname }) => pathname), ['/api/token/?p=1&size=100', '/api/pricing']);
  assert.equal(f.calls[0].headers.authorization, 'Bearer selected-account-token');
  assert.equal(f.calls[1].headers, undefined, 'public pricing gets no management key');
  assert.doesNotMatch(JSON.stringify(result), /secret|account-token|\*\*\*/);
});

test('group resolution rejects missing, ambiguous, incomplete or cross-account evidence', async () => {
  for (const options of [
    { configured: false }, { origin: 'https://other.invalid' }, { rows: [] },
    { rows: [{ key: 'aaaa**********zzzz', group: 'Gemini特价' }] },
    { rows: [{ key: masked, group: 'Gemini特价' }, { key: masked, group: 'other' }] },
    { total: 101 }, { rows: [{ key: masked, group: 'auto' }] },
    { rows: [{ key: masked, group: 'bad\ngroup' }] }, { ratio: null }, { ratio: -1 }, { ratio: 11 },
  ]) assert.equal(await fixture(options).resolve(), null, JSON.stringify(options));
});

test('billing fallback runs only for unresolved groups and keeps the old failure when no match exists', async () => {
  const f = fixture();
  let errorClass = 'group_unresolved', count = 0;
  const client = new GatewayUpstreamClient({ getConfig: () => ({ channels: [{ id: '1025' }] }),
    client: { billingProbe: async () => ({ format_version: 1, channel_id: '1025', state: 'unknown', multiplier: null,
      source: 'unavailable', error_class: errorClass, observed_at: new Date().toISOString() }) },
    resolveBillingGroup: async () => { count++; return f.resolve(); } });
  assert.equal((await client.probeSub2Billing('1025')).effective_rate_multiplier, 0.4);
  errorClass = 'unauthorized';
  assert.equal((await client.probeSub2Billing('1025')).error_class, 'unauthorized');
  assert.equal(count, 1);
  errorClass = 'group_unresolved'; f.state.accountKey = null;
  assert.equal((await client.probeSub2Billing('1025')).error_class, 'group_unresolved');
});

test('billing fallback errors preserve the original unresolved-group failure', async () => {
  for (const statusCode of [401, 429]) {
    const client = new GatewayUpstreamClient({ getConfig: () => ({ channels: [{ id: '1025' }] }),
      client: { billingProbe: async () => ({ format_version: 1, channel_id: '1025', state: 'unknown', multiplier: null,
        source: 'unavailable', error_class: 'group_unresolved', observed_at: new Date().toISOString() }) },
      resolveBillingGroup: async () => { throw Object.assign(new Error('management request failed'), {
        statusCode, code: statusCode === 429 ? 'probe_rate_limited' : 'unauthorized',
      }); } });
    assert.equal((await client.probeSub2Billing('1025')).error_class, 'group_unresolved');
  }
});
