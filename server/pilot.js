import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { requireUser } from './access.js';
import { isAdmin } from './auth.js';
import { DATA_DIR } from './store.js';
import { telegramConfig } from './notifications.js';
import { pilotAccess, pilotPrefsFile, readPilotPrefs, validPilotTeam } from './pilot-settings.js';

export function pilotRoutes({ env = process.env, dir = DATA_DIR } = {}) {
  const router = express.Router();
  const groups = pilotAccess(env);
  const available = !!telegramConfig(env) && env.SPORTCHAT_PILOT_TELEGRAM === '1';
  router.use(requireUser, (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (!groups.get(req.user.id.toLowerCase()) && !(available && env.SPORTCHAT_PILOT_ENABLED === '1' && isAdmin(req.user))) return res.sendStatus(404);
    next();
  });
  const reply = (req, res, prefs) => res.json({
    group:groups.get(req.user.id.toLowerCase()) || null, team:prefs.team,
    telegramEnabled:available && prefs.telegram, telegramAvailable:available, canPublish:available && isAdmin(req.user),
  });
  router.get('/', (req, res) => reply(req, res, readPilotPrefs(dir, req.user.id)));
  router.put('/', (req, res) => {
    const { team, telegram } = req.body || {};
    if (team !== null && !validPilotTeam(team)) return res.status(400).json({ error:'Выбери команду из списка.' });
    if (groups.get(req.user.id.toLowerCase()) !== 'B') return res.sendStatus(403);
    const target = pilotPrefsFile(dir, req.user.id);
    const previous = readPilotPrefs(dir, req.user.id);
    const next = { team, telegram:!!team && available && (telegram === undefined ? previous.telegram : telegram === true) };
    fs.mkdirSync(path.dirname(target), { recursive:true, mode:0o700 });
    fs.writeFileSync(target + '.tmp', JSON.stringify(next), { mode:0o600 });
    fs.renameSync(target + '.tmp', target);
    reply(req, res, next);
  });
  return router;
}
