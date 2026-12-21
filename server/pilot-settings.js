import fs from 'node:fs';
import path from 'node:path';

export const validPilotTeam = team => ['arsenal','liverpool'].includes(team);
export function pilotAccess(env) {
  const groups = new Map();
  if (env.SPORTCHAT_PILOT_ENABLED === '1') {
    for (const [group, raw] of [['A',env.SPORTCHAT_PILOT_A], ['B',env.SPORTCHAT_PILOT_B]]) {
      for (const id of (raw || '').split(',').map(x => x.trim().toLowerCase())) {
        if (/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/.test(id)) {
          groups.set(id, groups.has(id) && groups.get(id) !== group ? null : group);
        }
      }
    }
  }
  return groups;
}

export function readPilotPrefs(dir, id) {
  try {
    const row = JSON.parse(fs.readFileSync(pilotPrefsFile(dir,id), 'utf8'));
    return validPilotTeam(row.team) ? { team:row.team, telegram:row.telegram === true } : { team:null, telegram:false };
  } catch (e) {
    if (e.code === 'ENOENT') return { team:null, telegram:false };
    throw new Error('Pilot preferences could not be read');
  }
}
export function pilotPrefsFile(dir, id) {
  if (!/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(id)) throw new TypeError('Invalid pilot account');
  return path.join(dir,'pilot-prefs', id.toLowerCase() + '.json');
}
