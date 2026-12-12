// Match the gateway contract while accepting legacy numeric IDs at the boundary.
export function normalizeChannelId(value) {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return String(value);
  if (typeof value === 'string' && value.length <= 128 && /^[A-Za-z0-9][A-Za-z0-9_.:-]*$/.test(value)) return value;
  throw Object.assign(new Error('Invalid channel id'), { code: 'invalid_channel_id', statusCode: 400 });
}

export function normalizeChannelIdentity(channel = {}) {
  return {
    name: String(channel.name || '').trim(),
    type: Number(channel.type) || 0,
    baseUrl: String(channel.base_url ?? channel.baseUrl ?? '').trim().replace(/\/+$/, ''),
    ...(channel.gatewayChannelId ? { gatewayChannelId: normalizeChannelId(channel.gatewayChannelId) } : {}),
  };
}

// Gateway type describes the transport, not the account; older saved identities have no gateway ID.
// Legacy New API channels still include type in their account identity. Names are display-only.
export function sameChannelIdentity(left, right) {
  return Boolean(left && right)
    && (right.gatewayChannelId
      ? !left.gatewayChannelId || left.gatewayChannelId === right.gatewayChannelId
      : left.type === right.type)
    && left.baseUrl === right.baseUrl;
}
