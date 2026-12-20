import { readProviders } from './store.js';

export function providerConfig(env = process.env) {
  const { active, providers } = readProviders();
  if (active.provider && active.provider !== 'config') {
    const chosen = providers[active.provider];
    return { baseURL: chosen?.baseURL || '', model: chosen?.model || active.model || env.ANTHROPIC_MODEL || '',
      token: chosen?.apiKey || '', key: '' };
  }
  return { baseURL: env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com', model: env.ANTHROPIC_MODEL || '',
    token: env.ANTHROPIC_AUTH_TOKEN || '', key: env.ANTHROPIC_API_KEY || '' };
}
