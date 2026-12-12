export const PERSONAS = [
  { id: 'anthropic', label: 'Claude', token: 'claude' },
  { id: 'openai', label: 'OpenAI', token: 'openai' },
  { id: 'gemini', label: 'Gemini', token: 'gemini' },
  { id: 'xai', label: 'xAI', token: 'xai' },
  { id: 'deepseek', label: 'DeepSeek', token: 'deepseek' },
  { id: 'moonshot', label: 'Kimi', token: 'moonshot' },
  { id: 'zhipu', label: 'GLM', token: 'zhipu' },
  { id: 'unknown', label: '墨台', token: 'faint' },
];

const personaNames = new Map(PERSONAS.flatMap(({ id, label }) => [[id, id], [label.toLowerCase(), id]]));
for (const [alias, id] of [['google', 'gemini'], ['grok', 'xai'], ['其他', 'unknown']]) personaNames.set(alias, id);

export function personaId(value) {
  return personaNames.get(String(value ?? '').trim().toLowerCase()) || 'unknown';
}

export function groupPersonas(pool, channels, classifyModel) {
  const family = personaId(pool);
  if (family !== 'unknown') return PERSONAS.filter(({ id }) => id === family);
  const families = new Set();
  for (const channel of channels || []) {
    for (const model of channel.models || []) families.add(personaId(classifyModel(model)));
  }
  if (!families.size) families.add('unknown');
  return PERSONAS.filter(({ id }) => families.has(id));
}

export function createPersonaAvatar(document, id, { portrait = false, className = '' } = {}) {
  const persona = PERSONAS.find((entry) => entry.id === personaId(id));
  const avatar = document.createElement('span');
  avatar.className = `persona-avatar${portrait ? ' persona-portrait' : ''}${className ? ` ${className}` : ''}`;
  avatar.dataset.persona = persona.id;
  avatar.setAttribute('style', `--persona-color: var(--${persona.token})`);
  avatar.setAttribute('aria-hidden', 'true');
  const fallback = document.createElement('span');
  fallback.className = 'persona-fallback';
  fallback.textContent = persona.label[0];
  fallback.hidden = true;
  const image = document.createElement('img');
  image.alt = '';
  image.loading = 'lazy';
  image.decoding = 'async';
  image.width = portrait ? 320 : 96;
  image.height = portrait ? 400 : 96;
  image.addEventListener('error', () => {
    image.hidden = true;
    image.setAttribute('style', 'display: none');
    fallback.hidden = false;
    fallback.setAttribute('style', 'display: grid');
  }, { once: true });
  image.src = `/assets/personas/${persona.id}-${portrait ? 'portrait' : 'avatar'}.webp${portrait ? '?v=fullbody-20261201' : ''}`;
  avatar.append(fallback, image);
  return avatar;
}
