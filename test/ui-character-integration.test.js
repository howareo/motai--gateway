import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { PERSONAS, personaId, groupPersonas, createPersonaAvatar } from '../public/personas.js';
import { editorDOM } from './helpers/editor-dom.js';

const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
const css = await readFile(new URL('../public/styles.css', import.meta.url), 'utf8');
const functionSource = (name) => {
  const start = app.indexOf(`function ${name}(`);
  assert.notEqual(start, -1);
  const end = app.slice(start + 1).search(/\n(?:async )?function |\nconst /);
  return end === -1 ? app.slice(start) : app.slice(start, start + end + 1);
};

function setup() {
  const { document, template } = editorDOM('<template id="duty"><div id="duty-roster"></div><section id="duty-persona" hidden></section></template>', 'duty');
  const highlights = [];
  const context = vm.createContext({ document, PERSONAS, personaId, groupPersonas, createPersonaAvatar,
    $: (selector) => template.content.querySelector(selector),
    starState: { map: { setHighlightedPools: (pools) => highlights.push(Array.from(pools)) } },
    dutyState: { selected: null, entries: [] },
  });
  const provider = app.slice(app.indexOf('const modelProviderRules'), app.indexOf('const providerLabelFamily'));
  vm.runInContext(provider + app.slice(app.indexOf('const probeStateLabels'), app.indexOf('const renderedProbeStates'))
    + ['probeStateOf', 'channelGroupRow', 'modelPersonaLabel', 'dutyEntries', 'renderDutyDetail', 'renderDutyRoster'].map(functionSource).join('\n'), context);
  return { context, document, roster: template.content.querySelector('#duty-roster'), detail: template.content.querySelector('#duty-persona'), highlights };
}

test('group headers keep pool names, table contract and one real probe state per channel', () => {
  const { context } = setup();
  const channels = [
    { name: 'disabled', enabled: false, lastProbeSuccess: true, models: ['gpt-5.6'] },
    { name: 'paused', enabled: true, probePaused: true, lastProbeSuccess: false, models: ['claude-opus-5-5'] },
    { name: 'healthy', enabled: true, lastProbeSuccess: true, state: 'failing', models: ['kimi-k2'] },
    { name: 'error', enabled: true, lastProbeSuccess: false, state: 'healthy', models: ['glm-4'] },
    { name: 'unknown', enabled: true, models: ['unknown'] },
  ];
  const row = context.channelGroupRow('my custom pool', channels);
  assert.equal(row.dataset.pool, 'my custom pool');
  assert.equal(row.children[0].colSpan, 8);
  assert.equal(row.querySelector('.group-name').textContent, 'my custom pool');
  assert.equal(row.querySelector('.group-count').textContent, '5 个渠道 · 4 启用');
  assert.deepEqual(row.querySelectorAll('.group-health-dot').map((dot) => dot.dataset.state), ['disabled', 'paused', 'healthy', 'error', 'unknown']);
  assert.equal(row.querySelectorAll('.persona-avatar').length, 3);
  assert.equal(row.querySelector('.persona-stack').children.at(-1).textContent, '+2');
  assert.equal(row.querySelector('.persona-stack').getAttribute('role'), 'img');
  assert.equal(row.querySelector('.group-health-strip').getAttribute('role'), 'group');
  assert.equal(context.probeStateOf({ enabled: true, lastProbeSuccess: false,
    recentProbes: [{ success: true }, { source: 'manual', success: false }] }), 'healthy');
  assert.equal(context.probeStateOf({ enabled: true, lastProbeSuccess: true,
    recentProbes: [{ source: 'manual', success: true }] }), 'unknown');
});

test('starmap shows a full-body character by default and keeps selection and focus across refresh', async () => {
  const { context, document, roster, detail, highlights } = setup();
  const channels = [
    { routingPool: 'custom', enabled: true, models: ['as/gemini-3.8-flash', 'kimi-k2'] },
    { routingPool: 'claude', enabled: false, models: [] },
  ];
  context.renderDutyRoster(channels);
  assert.deepEqual(roster.children.map((button) => button.dataset.persona), ['motai', 'anthropic', 'gemini', 'moonshot']);
  assert.equal(detail.hidden, false);
  assert.equal(detail.querySelector('img').src, '/assets/personas/unknown-portrait.webp?v=fullbody-20261201');
  assert.equal(roster.children[0].getAttribute('aria-pressed'), 'true');
  assert.equal(detail.querySelector('button'), null, 'the integrated character has no popup close action');
  assert.deepEqual(highlights.at(-1), [], 'motai flagship overview keeps full panoramic star map');
  const button = roster.children[2];
  button.focus();
  await button.dispatch('click');
  assert.equal(button.getAttribute('aria-pressed'), 'true');
  assert.equal(detail.hidden, false);
  assert.equal(detail.querySelector('img').src, '/assets/personas/gemini-portrait.webp?v=fullbody-20261201');
  assert.deepEqual(highlights.at(-1), ['custom']);
  const portrait = detail.querySelector('img');
  context.renderDutyRoster(channels.map((channel) => ({ ...channel, enabled: false, lastProbeSuccess: false })));
  assert.equal(roster.children[2], button);
  assert.equal(document.activeElement, button);
  assert.equal(detail.querySelector('img'), portrait);
  assert.equal(detail.querySelector('p').textContent, '1 个渠道 · 0 启用');
  await button.dispatch('click');
  assert.equal(detail.hidden, false, 'clicking the selected family must not hide the full body');
  assert.equal(button.getAttribute('aria-pressed'), 'true');
  assert.equal(document.activeElement, button);
  context.renderDutyRoster([channels[1]]);
  assert.equal(detail.querySelector('img').src, '/assets/personas/unknown-portrait.webp?v=fullbody-20261201');
  assert.deepEqual(highlights.at(-1), []);
  await roster.children[1].dispatch('click');
  assert.equal(detail.querySelector('img').src, '/assets/personas/anthropic-portrait.webp?v=fullbody-20261201');
  assert.deepEqual(highlights.at(-1), ['claude']);
  context.renderDutyRoster([]);
  assert.equal(detail.hidden, true);
  assert.equal(roster.children.length, 0);
  assert.deepEqual(highlights.at(-1), []);
});

test('persona clicks play one complete tap for touch or keyboard, only when effects are on, without changing selection', () => {
  const { context, document, roster } = setup();
  context.renderDutyRoster([{ routingPool: 'gemini', enabled: true, models: ['gemini-3.8-flash'] }]);
  let reduced = false;
  let cancelled = 0;
  const calls = [];
  const resting = 'matrix(1, 0, 0, 1, 0, 0)';
  context.effectsEnabled = () => !reduced;
  context.window = { getComputedStyle: () => ({ transform: resting }) };
  vm.runInContext(functionSource('animatePersonaTap'), context);
  const avatar = roster.children[0].querySelector('.persona-avatar');
  const classes = new Set();
  avatar.classList = { add: (name) => classes.add(name), remove: (name) => classes.delete(name) };
  avatar.getAnimations = () => [{ cancel: () => { cancelled++; } }];
  avatar.animate = (frames, options) => {
    assert.equal(classes.has('persona-tapping'), true, 'CSS transitions are disabled before starting');
    const animation = {};
    calls.push({ frames, options, animation });
    return animation;
  };
  const selected = context.dutyState.selected;
  context.animatePersonaTap({ target: avatar.querySelector('img') });
  context.animatePersonaTap({ target: roster.children[0], detail: 0 });
  assert.equal(calls.length, 2);
  assert.equal(cancelled, 2, 'repeat clicks replace, rather than stack, feedback');
  assert.equal(calls[0].options.duration, 320);
  assert.equal(calls[0].options.iterations, 1);
  assert.match(calls[0].frames[1].transform, /rotate\(-4deg\)/);
  assert.equal(calls[0].frames.at(-1).transform, resting);
  assert.equal(context.dutyState.selected, selected);
  calls[0].animation.oncancel();
  assert.equal(classes.has('persona-tapping'), true, 'a stale cancellation must not restore transitions mid-tap');
  calls[1].animation.onfinish();
  assert.equal(classes.has('persona-tapping'), false, 'normal hover transitions are restored on completion');
  assert.equal(avatar._personaTap, undefined);
  const groupAvatar = createPersonaAvatar(document, 'gemini');
  groupAvatar.classList = avatar.classList;
  groupAvatar.getAnimations = () => [];
  groupAvatar.animate = avatar.animate;
  context.animatePersonaTap({ target: groupAvatar.querySelector('img') });
  assert.equal(calls.length, 3, 'group avatars work without a duty-seat ancestor');
  calls[2].animation.oncancel();
  assert.equal(classes.has('persona-tapping'), false, 'cancellation restores transitions too');
  reduced = true;
  context.animatePersonaTap({ target: avatar });
  reduced = false;
  const portrait = createPersonaAvatar(document, 'gemini', { portrait: true });
  portrait.animate = avatar.animate;
  context.animatePersonaTap({ target: portrait });
  context.animatePersonaTap({ target: document.createElement('div') });
  assert.equal(calls.length, 3, 'disabled effects, portraits and unrelated clicks stay static');
  assert.match(app, /document\.addEventListener\('click', animatePersonaTap\)/);
  assert.match(css, /\.persona-avatar\.persona-tapping \{ transition: none; \}/);
});

test('model labels preserve exact names and use request family only when the model is unknown', () => {
  const { context } = setup();
  const model = 'as/gemini-3.8-flash';
  const label = context.modelPersonaLabel(model, 'openai');
  assert.equal(label.title, model);
  assert.equal(label.children[1].textContent, model);
  assert.equal(label.children[0].dataset.persona, 'gemini');
  assert.equal(context.modelPersonaLabel('private-alias', 'moonshot').children[0].dataset.persona, 'moonshot');
  assert.equal(context.modelPersonaLabel('<img src=x>', 'unknown').children[1].textContent, '<img src=x>');
  assert.equal(context.modelPersonaLabel(undefined).title, '');
  assert.equal(context.modelPersonaLabel(null).children[1].textContent, '');
});

test('legacy protocol types do not override the configured model family, but still target the real star pool', () => {
  const { context } = setup();
  const entries = context.dutyEntries([{ type: 'openai', models: ['claude-sonnet-5-5'], enabled: true }]);
  assert.deepEqual(Array.from(entries, (entry) => entry.id), ['motai', 'anthropic']);
  assert.deepEqual(Array.from(entries[1].pools), ['openai']);
});

test('integrated star map measures its canvas and offsets tooltips into the shared stage', () => {
  let environment;
  const positions = {};
  const canvas = { getContext: () => ({}), getBoundingClientRect: () => ({ width: 204, height: 276 }),
    offsetLeft: 128, offsetTop: 0, addEventListener() {} };
  const tip = { style: { setProperty: (name, value) => { positions[name] = value; } } };
  const nodes = { '#starmap-canvas': canvas, '#starmap-stage': {}, '#starmap-tip': tip };
  const context = vm.createContext({ $: (selector) => nodes[selector], starState: { map: null }, effectsEnabled: () => false,
    createStarMap: (env) => { environment = env; return {}; }, goToPool() {},
    document: { addEventListener() {}, documentElement: {} }, MutationObserver: class { observe() {} },
    window: { devicePixelRatio: 2 } });
  vm.runInContext(functionSource('ensureStarMap'), context);
  context.ensureStarMap();
  assert.deepEqual({ ...environment.size() }, { width: 204, height: 276, dpr: 2 });
  environment.showTip('test channel', 90, 100);
  assert.equal(tip.textContent, 'test channel');
  assert.equal(tip.hidden, false);
  assert.deepEqual(positions, { '--tip-x': '218px', '--tip-y': '100px' });
});

test('character UI retains a single channel tbody and supplies mobile and effects-off styling', () => {
  assert.equal((html.match(/id="channel-body"/g) || []).length, 1);
  assert.match(html, /id="duty-persona"[^>]*hidden/);
  const stage = html.slice(html.indexOf('id="starmap-stage"'), html.indexOf('id="starmap-summary"'));
  assert.match(stage, /id="duty-roster"/);
  assert.match(stage, /id="duty-persona"[^>]*aria-live="polite"/);
  assert.match(css, /\.persona-portrait img \{ object-fit: contain;/);
  assert.match(css, /\.duty-persona \{[^}]*pointer-events: none;/);
  assert.match(css, /@media \(max-width: 719px\)[\s\S]*\.duty-seat \.persona-avatar, \.persona-stack \.persona-avatar \{ --persona-size: 32px; \}/);
  assert.match(css, /\.persona-avatar \.persona-fallback\[hidden\] \{ display: none; \}/);
  assert.match(css, /:root:not\(\[data-effects="on"\]\) :is\(\.persona-avatar,[^}]+transform: none !important;/);
  assert.match(html, /id="duty-roster"[^>]*role="group"/);
  assert.match(app, /cell\(modelPersonaLabel\(log.model, log.providerFamily\), 'model-cell request-model'\)/);
});
