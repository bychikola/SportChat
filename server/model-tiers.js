import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './store.js';

export const tiers = Object.freeze({ light: 'Лёгкая', medium: 'Средняя', powerful: 'Мощная' });
export const tierIds = Object.keys(tiers);
export const defaultTier = 'medium';
export const effortIds = ['default', 'off', 'low', 'medium', 'high', 'max'];
export const isTier = tier => typeof tier === 'string' && Object.hasOwn(tiers, tier);
const file = () => path.join(DATA_DIR, 'model-tiers.json');

export function readTierAssignments() {
  try {
    const data = JSON.parse(fs.readFileSync(file(), 'utf8'));
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Invalid model tiers');
    return data;
  } catch (e) {
    if (e.code === 'ENOENT') return {};
    throw e;
  }
}

export function saveTierAssignment(tier, body, providers) {
  if (!isTier(tier)) throw new TypeError('Неизвестный режим.');
  const { provider, model, effort } = body || {};
  if (typeof provider !== 'string' || (provider !== 'config' && !Object.hasOwn(providers, provider))) {
    throw new TypeError('Выбери настроенный источник.');
  }
  if (typeof model !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_./:@+-]{0,199}$/.test(model.trim())) {
    throw new TypeError('Укажи корректный ID модели.');
  }
  if (!effortIds.includes(effort)) throw new TypeError('Неизвестный уровень рассуждений.');
  if (provider !== 'config' && (!providers[provider]?.apiKey || !providers[provider]?.baseURL)) {
    throw new TypeError('Сначала сохрани API-ключ и адрес источника.');
  }
  const assignment = { provider, model: model.trim(), effort };
  const data = { ...readTierAssignments(), [tier]: assignment };
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const temp = file() + '.tmp';
  fs.writeFileSync(temp, JSON.stringify(data, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(temp, file());
  return assignment;
}
