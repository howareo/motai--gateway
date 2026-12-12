import test from 'node:test';
import assert from 'node:assert/strict';
import { PERSONAS, personaId, groupPersonas, createPersonaAvatar } from '../public/personas.js';
import { editorDOM } from './helpers/editor-dom.js';

test('persona catalog and exact aliases are case insensitive, without parsing model IDs', () => {
  assert.deepEqual(PERSONAS.map(({ id, label, token }) => [id, label, token]), [
    ['anthropic', 'Claude', 'claude'], ['openai', 'OpenAI', 'openai'], ['gemini', 'Gemini', 'gemini'],
    ['xai', 'xAI', 'xai'], ['deepseek', 'DeepSeek', 'deepseek'], ['moonshot', 'Kimi', 'moonshot'],
    ['zhipu', 'GLM', 'zhipu'], ['unknown', '墨台', 'faint'],
  ]);
  for (const { id, label } of PERSONAS) {
    assert.equal(personaId(id.toUpperCase()), id);
    assert.equal(personaId(` ${label.toUpperCase()} `), id);
  }
  for (const [alias, id] of [['Anthropic', 'anthropic'], ['Google', 'gemini'], ['Grok', 'xai'],
    ['Moonshot', 'moonshot'], ['Zhipu', 'zhipu'], ['其他', 'unknown']]) assert.equal(personaId(alias), id);
  for (const value of [null, undefined, '', 'custom', 'gpt-5', 'claude-opus', 'Google Cloud', '<img>']) {
    assert.equal(personaId(value), 'unknown');
  }
});

test('known pools use one persona; custom pools collect every configured model in stable catalog order', () => {
  const channels = [
    { id: 'mixed', enabled: false, health: 'failed', requests: 0, models: ['GLM', 'Grok', 'Claude', 'unknown-model'] },
    { id: 'other', enabled: true, health: 'healthy', requests: 99, models: ['Kimi', 'OpenAI', 'Gemini', 'DeepSeek', 'Claude'] },
    { id: 'empty', models: [] },
  ];
  const before = structuredClone(channels);
  const seen = [];
  const classify = (model) => { seen.push(model); return model; };
  assert.deepEqual(groupPersonas('cLaUdE', channels, () => { throw new Error('known pool must not inspect models'); }), [PERSONAS[0]]);
  assert.deepEqual(groupPersonas('custom', channels, classify), PERSONAS);
  assert.deepEqual(seen, channels.flatMap((channel) => channel.models));
  assert.deepEqual(channels, before);
  const changedHealth = channels.toReversed ? channels.toReversed() : [...channels].reverse();
  const changed = changedHealth.map((channel) => ({ ...channel, enabled: !channel.enabled, health: 'failed', requests: 1000 }));
  assert.deepEqual(groupPersonas('custom', changed, personaId), PERSONAS);
  assert.deepEqual(groupPersonas('custom', [{ models: ['Kimi', 'Claude', 'Claude'] }], personaId), [PERSONAS[0], PERSONAS[5]]);
});

test('unknown models stay represented and empty configurations still have a persona', () => {
  const unknown = [PERSONAS.at(-1)];
  assert.deepEqual(groupPersonas('custom', [{ models: ['unrecognized'] }], personaId), unknown);
  assert.deepEqual(groupPersonas('custom', [{ models: ['Claude', 'unrecognized'] }], personaId), [PERSONAS[0], ...unknown]);
  assert.deepEqual(groupPersonas('custom', [{ models: [] }, {}], personaId), unknown);
  assert.deepEqual(groupPersonas('custom', [], personaId), unknown);
});

test('avatar and portrait metadata are decorative; image errors expose a fixed fallback without retrying', async () => {
  const { document } = editorDOM('<template id="personas"></template>', 'personas');
  for (const portrait of [false, true]) {
    const avatar = createPersonaAvatar(document, 'CLAUDE', { portrait, className: 'small' });
    assert.equal(avatar.tagName, 'SPAN');
    assert.equal(avatar.className, `persona-avatar${portrait ? ' persona-portrait' : ''} small`);
    assert.equal(avatar.dataset.persona, 'anthropic');
    assert.equal(avatar.getAttribute('style'), '--persona-color: var(--claude)');
    assert.equal(avatar.getAttribute('aria-hidden'), 'true');
    const image = avatar.querySelector('img'), fallback = avatar.querySelector('.persona-fallback');
    const src = `/assets/personas/anthropic-${portrait ? 'portrait.webp?v=fullbody-20261201' : 'avatar.webp'}`;
    assert.equal(image.src, src);
    assert.equal(image.alt, '');
    assert.equal(image.loading, 'lazy');
    assert.equal(image.decoding, 'async');
    assert.deepEqual([image.width, image.height], portrait ? [320, 400] : [96, 96]);
    assert.equal(fallback.textContent, 'C');
    assert.equal(fallback.hidden, true);
    await image.dispatch('error');
    assert.equal(image.hidden, true);
    assert.equal(image.getAttribute('style'), 'display: none');
    assert.equal(fallback.hidden, false);
    assert.equal(fallback.getAttribute('style'), 'display: grid');
    assert.equal(image.src, src);
    assert.equal(avatar.children.length, 2);
    assert.deepEqual([...image.listeners.keys()], ['error']);
  }
  const unknown = createPersonaAvatar(document, '../bad');
  assert.equal(unknown.className, 'persona-avatar');
  assert.equal(unknown.dataset.persona, 'unknown');
  assert.equal(unknown.querySelector('img').src, '/assets/personas/unknown-avatar.webp');
  assert.equal(unknown.querySelector('.persona-fallback').textContent, '墨');
});
