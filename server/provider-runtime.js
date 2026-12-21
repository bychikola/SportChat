import { readProviders } from './store.js';
import { defaultTier, readTierAssignments } from './model-tiers.js';

export function resolveProvider({ env, config: { active, providers }, assignment }) {
  const name = assignment?.provider || active.provider || 'config';
  const effort = assignment?.effort || 'default';
  const activeModel = name === active.provider && active.model !== 'default' ? active.model : '';
  if (name !== 'config') {
    const chosen = Object.hasOwn(providers, name) ? providers[name] : null;
    return { baseURL: chosen?.baseURL || '', model: assignment?.model || activeModel || '',
      token: chosen?.apiKey || '', key: '', effort };
  }
  return { baseURL: env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com',
    model: assignment?.model || activeModel || env.ANTHROPIC_MODEL || '',
    token: env.ANTHROPIC_AUTH_TOKEN || '', key: env.ANTHROPIC_API_KEY || '', effort };
}

export function providerConfig(env = process.env, tier = defaultTier) {
  return resolveProvider({ env, config: readProviders(), assignment: readTierAssignments()[tier] });
}

export function reasoningEnvironment(effort) {
  if (effort === 'off') return { MAX_THINKING_TOKENS: '0' };
  return ['low', 'medium', 'high', 'max'].includes(effort) ? { CLAUDE_CODE_EFFORT_LEVEL: effort } : {};
}
