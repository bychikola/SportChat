import { alertDay } from './alert-selection.js';
import { validPilotTeam } from './pilot-settings.js';

const MIN = 60_000;
const official = /^(www\.)?(premierleague\.com|arsenal\.com|liverpoolfc\.com)$/;
const days = new Set(['2026-12-26','2026-12-27','2026-12-29','2026-12-30']);
const clean = (x, max) => typeof x === 'string' && x.length <= max ? x.trim().replace(/\s+/gu,' ') : '';

export function verifiedPilotNotice(input, now) {
  if (input?.verified !== true || input.changed !== true || !validPilotTeam(input.team) ||
      !/^\d{1,15}$/.test(String(input.matchId ?? '')) || !Number.isSafeInteger(input.starts) ||
      input.starts - now < MIN || input.starts - now > 100 * MIN || !days.has(alertDay(input.starts))) return null;
  let source;
  try { source = new URL(input.source); } catch { return null; }
  if (source.protocol !== 'https:' || !official.test(source.hostname) || source.username || source.password ||
      source.port || source.href.length > 420) return null;
  const fact = clean(input.fact, 350), why = clean(input.why, 650), match = clean(input.match, 120);
  if (!match || !fact || !why) return null;
  return { kind:'pilot', team:input.team, matchId:String(input.matchId), date:alertDay(input.starts),
    starts:input.starts, match, fact, why, source:source.href };
}

export function pilotTelegramText(entry, origin, reply = false) {
  return {
    text: (reply ? ['Почему это важно: ' + entry.match, '', entry.why, '', 'Подтверждённый факт: ' + entry.fact]
      : ['⚽ Моя команда: ' + entry.match, '', entry.fact, '', 'Ответь «Почему?» на это сообщение, чтобы узнать подробнее.'])
      .concat(['', 'Источник: ' + entry.source, '', 'Отключить сообщения бота: /stop']).join('\n'),
    link_preview_options:{ is_disabled:true },
    reply_markup:{ inline_keyboard:[[{ text:'Открыть матч', url:origin + '/?match=' + entry.matchId + '&date=' + entry.date }]] },
  };
}
