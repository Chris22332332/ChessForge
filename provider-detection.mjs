// Only auto-route credentials when the prefix uniquely identifies a provider.
// Many services use generic `sk-` keys; probing them against multiple vendors
// would disclose the user's credential to unrelated services.
export function candidatesForApiKey(key, customBase = '') {
  if (String(customBase || '').trim()) return ['custom'];
  const value = String(key || '').trim();
  if (!value) return [];
  if (value.startsWith('sk-ant-')) return ['anthropic'];
  if (value.startsWith('AIza')) return ['gemini'];
  if (value.startsWith('gsk_')) return ['groq'];
  if (value.startsWith('sk-or-')) return ['openrouter'];
  if (value.startsWith('pplx-')) return ['perplexity'];
  if (value.startsWith('xai-')) return ['xai'];
  return [];
}
