/* Матч-центр SportChat 2.0: дата-лента, топ-матч, live-события, экспресс дня,
 * карточки матчей с прогнозами модели, фильтры/поиск и детальная модалка.
 * Работает с /api/feed и /api/match/now/list; при отсутствии ключа SStats бэкенд
 * отдаёт демо-данные с флагом demo — интерфейс помечает их бейджем «ДЕМО». */
import { $, esc, toast, rejectReasons, trapFocus } from './util.js';
import { personalStorage } from './account-storage.js';
import { api } from './api.js';
import { createLiveCenter, phase } from './live.js';
import { latestFeedRequest } from './latest-feed-request.js';
import { resolveMatchNotification } from './match-notification-link.js';

const FAV_KEY = 'sc_favMatches';

const mskDate = (offset = 0) => new Date(Date.now() + offset * 864e5)
  .toLocaleDateString('sv-SE', { timeZone: 'Europe/Moscow' });

const parseMsk = (d) => new Date(`${d}T12:00:00+03:00`);

function ruDate(d) {
  return parseMsk(d).toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' }).replace('.', '');
}
function weekdayShort(d) {
  return parseMsk(d).toLocaleDateString('ru-RU', { weekday: 'short' }).replace('.', '');
}
function dateLabel(d) {
  const today = mskDate(0);
  if (d === today) return { top: 'Сегодня', bottom: ruDate(d) };
  if (d === mskDate(1)) return { top: 'Завтра', bottom: ruDate(d) };
  if (d === mskDate(-1)) return { top: 'Вчера', bottom: ruDate(d) };
  const wd = weekdayShort(d);
  return { top: wd.charAt(0).toUpperCase() + wd.slice(1), bottom: ruDate(d) };
}

function plural(n, one, few, many) {
  const m10 = n % 10, m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
  return many;
}

function hashStr(s) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (Math.imul(h, 31) + s.charCodeAt(i)) | 0;
  return Math.abs(h);
}

const BADGE_COLORS = ['#f97316', '#22c55e', '#3b82f6', '#eab308', '#ef4444', '#a855f7', '#06b6d4', '#ec4899'];

// Инициалы остаются видимыми, пока эмблема не загрузится.
document.addEventListener('load', e => {
  if (e.target.matches?.('img.team-crest') && e.target.naturalWidth > 1) {
    e.target.parentElement?.classList.add('has-crest');
  }
}, true);

export function teamBadge(name, id) {
  const words = String(name || '').trim().split(/\s+/).filter((w) => !/^(фк|fc|футбольный|клуб)$/i.test(w));
  const initials = (words.slice(0, 2).map((w) => w[0]).join('') || '?').toUpperCase();
  const color = BADGE_COLORS[hashStr(String(name || '')) % BADGE_COLORS.length];
  const logo = /^[1-9]\d*$/.test(String(id))
    ? `<img class="team-crest" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" src="https://media.api-sports.io/football/teams/${id}.png">`
    : '';
  return `<span class="tm-badge" style="--tc:${color}" aria-hidden="true">${esc(initials)}${logo}</span>`;
}

function formDots(form) {
  if (!Array.isArray(form) || !form.length) return '';
  return `<span class="form-dots">${form.map((f) => {
    const cls = f === 'В' ? 'w' : f === 'Н' ? 'd' : 'l';
    return `<i class="fd fd-${cls}">${esc(f)}</i>`;
  }).join('')}</span>`;
}

function readFavs() {
  try {
    const arr = JSON.parse(personalStorage.getItem(FAV_KEY) || '[]');
    return new Set(Array.isArray(arr) ? arr.map(String) : []);
  } catch { return new Set(); }
}
function writeFavs(set) {
  try { personalStorage.setItem(FAV_KEY, JSON.stringify([...set])); } catch { /* ignore */ }
}

function signed(v, suffix = '%') {
  const n = Number(v) || 0;
  return `${n > 0 ? '+' : ''}${n}${suffix}`;
}

const PILL_BANKER = '<span class="mc-pill mc-pill-gold"><svg><use href="#i-shield"/></svg> Banker</span>';

function tagPill(tag) {
  if (tag === 'banker') return PILL_BANKER;
  if (tag === 'favorite') return '<span class="mc-pill mc-pill-ai">Фаворит</span>';
  return '<span class="mc-pill mc-pill-ai">Модель</span>';
}

/** Рейтинг матча для героя дня: уверенность + реальный value, без явных фаворитов. */
function matchRating(m) {
  if (Number.isFinite(Number(m?.rating)) && m.rating !== null && m.rating !== '') return Number(m.rating);
  const legacy = (m.confidence || 0) + Math.max(0, m.value || 0) * 0.9 + (m.tag === 'banker' ? 10 : 0);
  return legacy;
}

function marketProbability(m) {
  if (Number.isFinite(m?.pMarket)) return m.pMarket;
  const map = {
    '1': m.p1, X: m.px, '2': m.p2,
    'tb25': m.tb25, 'tm25': m.tm25,
    '1x': m.p1 + m.px, '12': m.p1 + (m.p2 || 0), 'x2': (m.px || 0) + (m.p2 || 0),
  };
  const key = String(m?.marketKey || '');
  if (map[key] != null && Number.isFinite(map[key])) return Math.round(map[key]);
  if (m?.p1 != null) {
    const probs = [m.p1, m.px, m.p2].filter(Number.isFinite);
    if (probs.length) return Math.max(...probs);
  }
  if (m?.fair) return Math.round(100 / Number(m.fair));
  return 50;
}

function logDecision(entry) {
  try {
    const arr = JSON.parse(personalStorage.getItem('sc_signalDecisions') || '[]');
    arr.unshift({ ...entry, at: new Date().toISOString() });
    personalStorage.setItem('sc_signalDecisions', JSON.stringify(arr.slice(0, 200)));
  } catch { /* ignore */ }
}

export function createFeed() {
  const view = $('#feedView');
  const scrollBox = $('#mcScroll');
  const matchesBox = $('#mcMatches');

  const state = {
    date: mskDate(0),
    data: null,
    live: null,
    filter: 'all',
    query: '',
    league: 'all',
    sort: 'time',
    viewMode: localStorage.getItem('sc_mc_view') === 'list' ? 'list' : 'grid',
    loading: false,
    error: null,
    fetchedAt: null,
    favs: readFavs(),
  };

  document.addEventListener('sportchat:storage-scope', () => {
    state.favs = readFavs();
    if (state.data) renderMatches();
  });

  const isOpen = () => document.body.classList.contains('feed-open');

  /* ── data loading ── */

  function skeleton() {
    if ($('#mcTopMatch')) $('#mcTopMatch').innerHTML = '<div class="mc-skel mc-skel-hero"></div>';
    if ($('#mcSidePanel')) $('#mcSidePanel').innerHTML = '<div class="mc-skel mc-skel-side"></div>';
    if ($('#feedHero')) $('#feedHero').innerHTML = '';
    if ($('#feedLive')) $('#feedLive').innerHTML = '';
    if ($('#mcEvents')) $('#mcEvents').innerHTML = '';
    if ($('#feedExpress')) $('#feedExpress').innerHTML = '';
    matchesBox.className = 'mc-matches mc-grid';
    matchesBox.innerHTML = Array.from({ length: 6 }).map(() => `
      <div class="mc-skel mc-skel-card"><i class="sk-line w25"></i><i class="sk-line w70"></i><i class="sk-line w45"></i><i class="sk-row"><i class="sk-line"></i><i class="sk-line"></i></i></div>
    `).join('');
    const empty = $('#mcEmpty');
    if (empty) empty.hidden = true;
  }

  const requests = latestFeedRequest({ timeoutMs:30_000 });
  let requestedMatch = null;
  let matchLinkRequest;
  function cancelMatchLink() {
    matchLinkRequest?.abort();
    matchLinkRequest = null;
    requestedMatch = null;
  }
  function showRequestedMatch() {
    if (!requestedMatch || !isOpen()) return false;
    const id = requestedMatch;
    requestedMatch = null;
    matchLinkRequest?.abort();
    const request = matchLinkRequest = new AbortController();
    const timeout = setTimeout(() => request.abort('timeout'), 8000);
    const date = state.date;
    void resolveMatchNotification({
      id, feed:state.data, signal:request.signal,
      readLive: ({ signal }) => api('/match/now/list', { signal }),
    }).then(result => {
      if (matchLinkRequest !== request || !isOpen() || state.date !== date) return;
      if (result.view === 'preview') openMatchModal(result.match);
      else if (result.view === 'live') showLive(result.id);
      else if (result.view === 'missing') toast('Матча нет ни среди предстоящих, ни в Live.', 'info');
      else if (result.view === 'unavailable' || request.signal.reason === 'timeout') {
        toast('Не удалось проверить Live. Открой Live-прогнозы, чтобы попробовать снова.', 'info');
      }
    }).finally(() => {
      clearTimeout(timeout);
      if (matchLinkRequest === request) matchLinkRequest = null;
    });
    return true;
  }

  async function load(refresh = false) {
    const requestedDate = state.date;
    const request = requests.begin(requestedDate);
    if (!request) return;
    state.loading = true;
    const previous = state.data;
    const button = $('#feedRefresh');
    if (button) button.disabled = true;
    state.error = null;
    renderRefresh('Обновляю данные…');
    if (!previous) {
      renderDemo();
      skeleton();
    }
    try {
      const feed = await api(`/feed?date=${encodeURIComponent(requestedDate)}${refresh ? '&refresh=1' : ''}`, { signal:request.signal });
      if (!request.current() || state.date !== requestedDate) return;
      if (request.timedOut()) throw new Error('Время ожидания истекло');
      state.data = feed;
      state.fetchedAt = new Date();
      renderAll();
      renderRefresh('');
      if (!showRequestedMatch() && !compactFeed()) void refreshLive();
    } catch (e) {
      if (!request.current() || state.date !== requestedDate) return;
      state.error = request.timedOut() ? 'Время ожидания истекло. Попробуй обновить матч-центр.' : e.message || 'Ошибка загрузки';
      if (previous) {
        const time = state.fetchedAt?.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
        const notice = request.timedOut() ? 'Обновление заняло слишком много времени.' : 'Не удалось обновить.';
        renderRefresh(notice + ' Показаны последние данные' + (time ? ' на ' + time : '') + '.', true);
      } else {
        renderRefresh('');
        renderError(state.error);
      }
      showRequestedMatch();
    } finally {
      if (request.finish()) {
        state.loading = false;
        if (button) button.disabled = false;
      }
    }
  }

  function renderRefresh(message, retry = false) {
    const box = $('#mcRefreshNote');
    if (!box) return;
    box.hidden = !message;
    box.textContent = message;
    if (retry) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = 'Повторить';
      btn.addEventListener('click', () => load(true));
      box.append(' ', btn);
    }
  }

  const compactFeed = () => !!(state.query.trim() || state.filter !== 'all' || state.league !== 'all');

  async function refreshLive() {
    try {
      const live = await api('/match/now/list');
      state.live = live;
      renderLive();
      renderEvents();
      renderStats();
    } catch { /* live-блок не критичен */ }
  }

  /* ── render helpers ── */

  function renderAll() {
    renderDemo();
    renderDates();
    renderTopMatch();
    renderSidePanel();
    renderStats();
    renderLive();
    renderEvents();
    renderLeagues();
    renderExpress();
    renderMatches();
  }

  function renderError(msg) {
    const box = $('#mcTopMatch');
    if (box) box.innerHTML = '';
    const side = $('#mcSidePanel');
    if (side) side.innerHTML = '';
    matchesBox.className = 'mc-matches';
    matchesBox.innerHTML = '';
    const empty = $('#mcEmpty');
    if (empty) {
      empty.hidden = false;
      empty.innerHTML = `
        <div class="mc-empty-icon"><svg><use href="#i-alert"/></svg></div>
        <h4>Не удалось собрать матч-центр</h4>
        <p>${esc(msg)}</p>
        <button class="btn-primary btn-arena" id="mcRetry">Повторить</button>`;
      $('#mcRetry')?.addEventListener('click', () => load(true));
    }
  }

  function renderDemo() {
    const badge = $('#mcDemoBadge');
    const note = $('#mcDemoNote');
    const src = $('#mcSource');
    const demo = !!state.data?.demo;
    if (badge) badge.hidden = !demo;
    if (src) src.hidden = !demo;
    if (note) {
      note.hidden = !demo;
      if (demo) {
        note.innerHTML = '<svg aria-hidden="true"><use href="#i-info"/></svg><span><b>Демонстрационные данные.</b> Матчи и коэффициенты здесь показаны для примера.</span>';
      }

    }
  }

  function renderDates() {
    const box = $('#feedDates');
    if (!box) return;
    const today = mskDate(0);
    const prevFocus = box.contains(document.activeElement) ? document.activeElement?.dataset.date : null;
    const visible = new Set([-2,-1,0,1,2].map(mskDate));
    visible.add(state.date);
    const parts = [];
    for (const d of [...visible].sort()) {
      const l = dateLabel(d);
      parts.push(`
        <button type="button" class="mc-date${d === state.date ? ' active' : ''}${d === today ? ' is-today' : ''}" data-date="${esc(d)}" aria-pressed="${d === state.date}">
          <span class="mcd-top">${esc(l.top)}</span>
          <span class="mcd-bottom">${esc(l.bottom)}</span>
        </button>`);
    }
    box.innerHTML = parts.join('');
    if (prevFocus) [...box.querySelectorAll('button[data-date]')].find(btn => btn.dataset.date === prevFocus)?.focus({ preventScroll:true });
  }

  function topMatch() {
    const list = state.data?.matches || [];
    if (!list.length) return null;
    return [...list].sort((a, b) => matchRating(b) - matchRating(a) || (b.confidence || 0) - (a.confidence || 0))[0];
  }

  function renderTopMatch() {
    const box = $('#mcTopMatch');
    if (!box) return;
    const m = topMatch();
    if (!m) { box.innerHTML = ''; return; }
    const prob = marketProbability(m);
    const tag = tagPill(m.tag);
    box.innerHTML = `
      <article class="tm-card notch" data-id="${esc(m.id)}">
        <div class="tm-main">
          <div class="tm-glow" aria-hidden="true"></div>
          <div class="tm-top">
            <span class="tm-league">${m.country ? `<em>${esc(m.country)}</em><i>·</i>` : ''}${esc(m.league || 'Матч дня')}</span>
            <span class="tm-time">${esc(m.day)} · ${esc(m.time)} МСК</span>
            ${tag}
          </div>
          <div class="tm-teams">
            <div class="tm-team">
              ${teamBadge(m.home, m.homeId)}
              <div><b>${esc(m.home)}</b><small>хозяева</small></div>
            </div>
            <div class="tm-vs"><span>VS</span><small>${esc(m.time)}</small></div>
            <div class="tm-team tm-team-away">
              ${teamBadge(m.away, m.awayId)}
              <div><b>${esc(m.away)}</b><small>гости</small></div>
            </div>
          </div>
          <div class="tm-prob-row">
            <div class="tm-prob-labels"><span>П1 <b>${m.p1}%</b></span><span>Ничья <b>${m.px}%</b></span><span>П2 <b>${m.p2}%</b></span></div>
            <div class="tm-prob-bar" aria-hidden="true"><i class="p1" style="width:${m.p1}%"></i><i class="px" style="width:${m.px}%"></i><i class="p2" style="width:${m.p2}%"></i></div>
          </div>
          <div class="tm-actions">
            <button type="button" class="btn-primary btn-arena" data-act="details">Открыть анализ <svg><use href="#i-arrow"/></svg></button>
            <button type="button" class="btn-ghost btn-arena" data-act="chat">Разобрать в чате</button>
          </div>
        </div>
        <div class="tm-pred">
          <div class="tm-pred-cap">Прогноз модели</div>
          <div class="tm-pred-prob"><b>${prob}%</b><span>вероятность</span></div>
          <div class="tm-pred-market">${esc(m.market)}</div>
          <div class="tm-pred-metrics">
            <div><small>Кэф</small><b>${m.odds}</b></div>
            <div><small>Fair</small><b>${m.fair}</b></div>
            <div><small>Value</small><b class="${m.value > 0 ? 'pos' : 'neg'}">${signed(m.value)}</b></div>
          </div>
          <div class="tm-conf">
            <div class="tm-conf-head"><span>Уверенность модели</span><b>${m.confidence}%</b></div>
            <div class="tm-conf-bar"><i style="width:${m.confidence}%"></i></div>
          </div>
          ${m.odds1x2 ? `
            <div class="tm-book">
              <div class="tm-book-head"><span>Линия 1X2</span><span>${m.bookmakers ? `${m.bookmakers.length} БК` : 'рынок'}</span></div>
              <div class="tm-odds-grid">
                <span><small>П1</small><b>${m.odds1x2.h}</b></span>
                <span><small>X</small><b>${m.odds1x2.x}</b></span>
                <span><small>П2</small><b>${m.odds1x2.a}</b></span>
              </div>
            </div>` : ''}
        </div>
      </article>`;
  }

  function renderSidePanel() {
    const box = $('#mcSidePanel');
    if (!box) return;
    const matches = state.data?.matches || [];
    if (!matches.length) { box.innerHTML = ''; return; }
    // Сервер уже отдаёт проверенные value-идеи; для демо/старых данных — фильтруем сами
    const fromServer = Array.isArray(state.data?.valueIdeas);
    const ideas = fromServer
      ? state.data.valueIdeas
      : matches
          .filter((m) => m.bestValue || (m.value > 3 && m.odds >= 1.2 && m.odds <= 4.5))
          .map((m) => ({
            id: m.id, home: m.home, away: m.away, league: m.league,
            market: m.bestValue?.name || m.market,
            odds: m.bestValue?.odds ?? m.odds,
            value: m.bestValue?.value ?? m.value,
            p: m.bestValue?.p ?? marketProbability(m),
          }))
          .sort((a, b) => b.value - a.value)
          .slice(0, 4);
    const list = ideas.slice(0, 4);
    box.innerHTML = `
      <div class="value-panel notch">
        <div class="vp-head">
          <span class="vp-title"><svg><use href="#i-flame"/></svg> Лучшие value-идеи</span>
          <span class="vp-sub">модель против линии</span>
        </div>
        ${list.length ? `
        <div class="vp-list">
          ${list.map((m, i) => `
            <button type="button" class="vp-item" data-id="${esc(m.id)}">
              <span class="vp-rank">${i + 1}</span>
              <span class="vp-body">
                <b>${esc(m.home)} — ${esc(m.away)}</b>
                <small>${esc(m.league || '')} · ${esc(m.market || '')}</small>
              </span>
              <span class="vp-right">
                <b>${m.odds}</b>
                <em class="${m.value > 0 ? 'pos' : 'neg'}">${signed(m.value)}</em>
              </span>
            </button>`).join('')}
        </div>` : `
        <div class="vp-empty">Явных value-идей на эту дату нет — линия близка к оценке модели. Это нормально: модель не выдумывает край там, где его нет.</div>`}
      </div>`;
  }

  function renderStats() {
    const box = $('#feedHero');
    if (!box) return;
    const h = state.data?.hero || {};
    const pair = state.data?.express?.expiresAt > Date.now() ? state.data.express : null;
    const liveCount = (state.live?.games || []).length;
    box.innerHTML = `
      <button type="button" class="mc-stat" data-stat="banker">
        <span class="mc-stat-icon icon-green"><svg><use href="#i-shield"/></svg></span>
        <span class="mc-stat-body"><small>Bankers</small><b>${h.bankers ?? 0}</b><em>надёжность выше</em></span>
      </button>
      <button type="button" class="mc-stat" data-stat="express">
        <span class="mc-stat-icon icon-orange"><svg><use href="#i-bolt"/></svg></span>
        <span class="mc-stat-body"><small>Экспресс дня</small><b>${pair ? pair.probability + '%' : '—'}</b><em>${pair ? (pair.watchOnly ? 'для наблюдения' : 'кэф ' + pair.odds) : 'нет подходящей пары'}</em></span>
      </button>
      <button type="button" class="mc-stat" data-stat="confidence">
        <span class="mc-stat-icon icon-sky"><svg><use href="#i-spark"/></svg></span>
        <span class="mc-stat-body"><small>Уверенность модели</small><b>${h.confidence ? `${h.confidence}%` : '—'}</b><em>средняя топ-10</em></span>
      </button>
      <button type="button" class="mc-stat mc-stat-live" data-stat="live">
        <span class="mc-stat-icon icon-live"><svg><use href="#i-activity"/></svg></span>
        <span class="mc-stat-body"><small>Live сейчас</small><b>${liveCount}</b><em>${plural(liveCount, 'матч идёт', 'матча идёт', 'матчей идёт')}</em></span>
      </button>`;
  }

  function renderLive() {
    const box = $('#feedLive');
    if (!box) return;
    const games = state.live?.games || [];
    if (!games.length) { box.innerHTML = ''; return; }
    const prevScroll = box.querySelector('.mc-live-row')?.scrollLeft || 0;
    box.innerHTML = `
      <div class="mc-live-head">
        <div class="mc-live-title"><i class="live-dot"></i><h3>Live сейчас</h3><span class="mc-live-count">${games.length}</span></div>
        <div class="mc-live-tools">
          <span class="mc-live-sub">Прогноз, статистика и события матча</span>
          <button type="button" class="mc-live-nav" data-live-scroll="-1" aria-label="Пролистать live-матчи назад"><svg><use href="#i-chev"/></svg></button>
          <button type="button" class="mc-live-nav" data-live-scroll="1" aria-label="Пролистать live-матчи вперёд"><svg><use href="#i-chev"/></svg></button>
          <button type="button" class="mc-live-all" data-live-all>Все матчи <span>${games.length}</span></button>
        </div>
      </div>
      <div class="mc-live-row">
        ${games.map((g) => `
          <button type="button" class="mc-live-card notch" data-live-id="${esc(g.id)}">
            <div class="mlc-top">
              <span class="mlc-min"><i class="live-dot"></i>${esc(g.minute)}'</span>
              <span class="mlc-league">${esc(g.league || '')}</span>
            </div>
            <div class="mlc-teams">
              <span class="mlc-team">${teamBadge(g.home, g.homeId)}<b>${esc(g.home)}</b></span>
              <span class="mlc-score">${esc(g.score)}</span>
              <span class="mlc-team mlc-team-away"><b>${esc(g.away)}</b>${teamBadge(g.away, g.awayId)}</span>
            </div>
            <div class="mlc-foot"><span>${phase(g)}</span><span>Live-модель <svg><use href="#i-arrow"/></svg></span></div>
          </button>`).join('')}
      </div>`;
    const row = box.querySelector('.mc-live-row');
    if (row && prevScroll) row.scrollLeft = prevScroll;
  }

  const center = createLiveCenter($('#liveCenter'), teamBadge);
  const showLive = id => document.dispatchEvent(new CustomEvent('sc:live', { detail: id }));
  $('[data-open-live]').addEventListener('click', () => showLive());

  function renderEvents() {
    const box = $('#mcEvents');
    if (!box) return;
    const events = state.live?.events || [];
    if (!events.length) { box.innerHTML = ''; return; }
    const icons = { goal: '⚽', yellow: '🟨', red: '🟥', sub: '🔁', var: '📺' };
    const labels = { goal: 'Гол', yellow: 'Жёлтая', red: 'Красная', sub: 'Замена', var: 'VAR' };
    box.innerHTML = `
      <div class="mc-events-head">
        <div class="mc-live-title"><svg class="mev-ico"><use href="#i-cal"/></svg><h3>События дня</h3></div>
        <span class="mc-live-sub">голы, карточки и ключевые эпизоды live-матчей</span>
      </div>
      <div class="mc-events-row">
        ${events.slice(0, 8).map((e) => `
          <div class="mc-event mc-event-${esc(e.type || 'other')}">
            <div class="mev-top">
              <span class="mev-min">${esc(e.minute)}'</span>
              <span class="mev-type">${icons[e.type] || '•'} ${labels[e.type] || 'Событие'}</span>
              ${e.score ? `<span class="mev-score">${esc(e.score)}</span>` : ''}
            </div>
            <b class="mev-player">${esc(e.player || '')}</b>
            <span class="mev-text">${esc(e.text || '')}</span>
            <small class="mev-match">${esc(e.match || [e.home, e.away].filter(Boolean).join(' — '))}${e.league ? ` · ${esc(e.league)}` : ''}</small>
          </div>`).join('')}
      </div>`;
  }

  function renderLeagues() {
    const box = $('#mcLeagues');
    if (!box) return;
    const all = state.data?.matches || [];
    const counts = new Map();
    for (const m of all) if (m.league) counts.set(m.league, (counts.get(m.league) || 0) + 1);
    const leagues = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5);
    box.innerHTML = `
      <button type="button" class="mc-league-chip${state.league === 'all' ? ' active' : ''}" data-league="all">Все лиги</button>
      ${leagues.map(([name]) => `<button type="button" class="mc-league-chip${state.league === name ? ' active' : ''}" data-league="${esc(name)}">${esc(name)}</button>`).join('')}`;
  }

  function filteredList() {
    const all = state.data?.matches || [];
    const q = state.query.trim().toLowerCase();
    let list = all.filter((m) => {
      if (state.filter === 'banker' && m.tag !== 'banker') return false;
      if (state.filter === 'ai' && m.tag === 'banker') return false;
      if (state.filter === 'value' && !(m.bestValue || (m.value > 3 && m.odds >= 1.2 && m.odds <= 4.5))) return false;
      if (state.filter === 'fav' && !state.favs.has(String(m.id))) return false;
      if (state.league !== 'all' && m.league !== state.league) return false;
      if (q) {
        const hay = `${m.home} ${m.away} ${m.league || ''} ${m.country || ''} ${m.market || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
    const bestVal = (m) => (m.bestValue ? num(m.bestValue.value) : num(m.value));
    if (state.sort === 'confidence') list.sort((a, b) => num(b.confidence) - num(a.confidence) || bestVal(b) - bestVal(a));
    else if (state.sort === 'value') list.sort((a, b) => bestVal(b) - bestVal(a) || num(b.confidence) - num(a.confidence));
    else if (state.sort === 'odds') list.sort((a, b) => num(b.odds) - num(a.odds));
    else list.sort((a, b) => String(a.time || '').localeCompare(String(b.time || '')));
    return list;
  }

  function probBar(m) {
    return `
      <div class="mm-prob">
        <div class="mm-prob-bar" aria-hidden="true"><i class="p1" style="width:${m.p1}%"></i><i class="px" style="width:${m.px}%"></i><i class="p2" style="width:${m.p2}%"></i></div>
        <div class="mm-prob-labels"><span>П1 <b>${m.p1}%</b></span><span>X <b>${m.px}%</b></span><span>П2 <b>${m.p2}%</b></span></div>
      </div>`;
  }

  function matchCardHtml(m) {
    const prob = marketProbability(m);
    const fav = state.favs.has(String(m.id));
    const tag = m.tag === 'banker'
      ? PILL_BANKER
      : m.tag === 'favorite'
        ? '<span class="mc-pill mc-pill-ai">Фаворит</span>'
        : '<span class="mc-pill mc-pill-ai">Модель</span>';
    return `
      <article class="mc-match notch" data-id="${esc(m.id)}" tabindex="0" role="button" aria-label="${esc(m.home)} — ${esc(m.away)}: открыть анализ">
        <div class="mm-top">
          <span class="mm-league">${m.country ? `<em>${esc(m.country)}</em>` : ''}${esc(m.league || 'Матч')}</span>
          <div class="mm-top-right">
            <span class="mm-time">${esc(m.time || '')}</span>
            ${tag}
            <button type="button" class="mm-fav${fav ? ' active' : ''}" data-act="fav" aria-label="${fav ? 'Убрать из избранного' : 'В избранное'}" aria-pressed="${fav}">
              <svg><use href="#i-star"/></svg>
            </button>
          </div>
        </div>
        <div class="mm-teams">
          <div class="mm-team">${teamBadge(m.home, m.homeId)}<span class="mm-team-name">${esc(m.home)}</span>${formDots(m.form?.home)}</div>
          <div class="mm-team">${teamBadge(m.away, m.awayId)}<span class="mm-team-name">${esc(m.away)}</span>${formDots(m.form?.away)}</div>
        </div>
        ${probBar(m)}
        <div class="mm-pred">
          <div class="mm-pred-main">
            <small>Прогноз модели</small>
            <b>${esc(m.market)}</b>
          </div>
          <div class="mm-pred-nums">
            <span class="mm-prob-big">${prob}%</span>
            <span class="mm-odds">@ ${m.odds}</span>
            <span class="mm-value ${m.value > 8 ? 'hot' : m.value > 0 ? 'ok' : 'flat'}">${signed(m.value)}</span>
          </div>
        </div>
        <div class="mm-foot">
          <div class="mm-conf"><span class="mm-conf-bar"><i style="width:${m.confidence}%"></i></span><small>${m.confidence}%</small></div>
          <div class="mm-actions">
            <button type="button" class="mm-btn mm-btn-ghost" data-act="chat">В чат</button>
            <button type="button" class="mm-btn" data-act="details">Анализ <svg><use href="#i-arrow"/></svg></button>
          </div>
        </div>
      </article>`;
  }

  function matchRowHtml(m) {
    const prob = marketProbability(m);
    const fav = state.favs.has(String(m.id));
    return `
      <article class="mc-row" data-id="${esc(m.id)}" tabindex="0" role="button" aria-label="${esc(m.home)} — ${esc(m.away)}: открыть анализ">
        <div class="mr-time"><b>${esc(m.time || '')}</b><small>${esc(m.day || '')}</small></div>
        <div class="mr-match">
          <div class="mr-team">${teamBadge(m.home, m.homeId)}<b>${esc(m.home)}</b></div>
          <div class="mr-team">${teamBadge(m.away, m.awayId)}<b>${esc(m.away)}</b></div>
          <small class="mr-league">${m.country ? `${esc(m.country)} · ` : ''}${esc(m.league || '')}</small>
        </div>
        <div class="mr-probs">
          <span>П1 <b>${m.p1}%</b></span><span>X <b>${m.px}%</b></span><span>П2 <b>${m.p2}%</b></span>
        </div>
        <div class="mr-pred">
          <b>${esc(m.market)}</b>
          <small>${prob}% · @ ${m.odds}</small>
        </div>
        <span class="mm-value ${m.value > 8 ? 'hot' : m.value > 0 ? 'ok' : 'flat'}">${signed(m.value)}</span>
        <span class="mr-conf">${m.confidence}%</span>
        <button type="button" class="mm-fav${fav ? ' active' : ''}" data-act="fav" aria-label="${fav ? 'Убрать из избранного' : 'В избранное'}" aria-pressed="${fav}">
          <svg><use href="#i-star"/></svg>
        </button>
        <svg class="mr-go"><use href="#i-chev"/></svg>
      </article>`;
  }

  function renderMatches() {
    view.classList.toggle('mc-focus-results', compactFeed());
    if (!state.data) return;
    const list = filteredList();
    const total = (state.data.matches || []).length;
    const countEl = $('#mcCount');
    if (countEl) countEl.textContent = `${list.length} ${plural(list.length, 'матч', 'матча', 'матчей')}${list.length !== total ? ` из ${total}` : ''}`;
    const empty = $('#mcEmpty');
    if (!list.length) {
      matchesBox.className = 'mc-matches';
      matchesBox.innerHTML = '';
      if (empty) {
        empty.hidden = false;
        const isFav = state.filter === 'fav';
        const emptyDay = !total && !compactFeed();
        empty.innerHTML = `
          <div class="mc-empty-icon"><svg><use href="#i-${isFav ? 'star' : 'search'}"/></svg></div>
          <h4>${isFav ? 'В избранном пока пусто' : emptyDay ? 'Предстоящих матчей на эту дату нет' : 'Ничего не найдено'}</h4>
          <p>${isFav ? 'Нажми на звёздочку в карточке матча — он появится здесь.' : emptyDay ? 'Выбери другую дату в расписании.' : 'Попробуй изменить лигу или поисковый запрос.'}</p>
          ${emptyDay ? '' : `<button type="button" class="btn-secondary btn-arena" id="mcResetFilters">${isFav ? 'Показать все матчи' : 'Сбросить фильтры'}</button>`}`;
      }
      return;
    }
    if (empty) empty.hidden = true;
    if (state.viewMode === 'list') {
      matchesBox.className = 'mc-matches mc-list';
      matchesBox.innerHTML = list.map(matchRowHtml).join('');
    } else {
      matchesBox.className = 'mc-matches mc-grid';
      matchesBox.innerHTML = list.map(matchCardHtml).join('');
    }
  }

  function expressContext(l) {
    const c = l.context;
    const news = c.articles?.filter(a => /^https:\/\/news\.google\.com\/(?:rss\/)?articles\//.test(a.url));
    const date = t => new Date(t).toLocaleDateString('ru-RU', { day:'numeric', month:'short', timeZone:'Europe/Moscow' });
    const losses = c.teams.map((team,i) => team.missing.length
      ? esc([l.home,l.away][i]) + ' — ' + team.missing.map(esc).join(', ') : '').filter(Boolean);
    return `<section>
      <b>${esc(l.match)}</b>
      <div>${esc(l.league)} · по форме — ${Math.round(l.formP*100)}% · выборка по командам — ${l.sample.join(' / ')} матчей</div>
      <div>${c.ready ? 'Оба стартовых состава опубликованы' : 'Стартовые составы не подтверждены полностью'}</div>
      <div>${losses.length ? 'В списке травм и дисквалификаций SStats<br>'+losses.join('<br>') :
        c.injuriesAvailable ? 'Нет сведений о травмах и дисквалификациях' : 'Данные о травмах недоступны'}</div>
      ${news?.length ? news.map(a => `<a href="${esc(a.url)}" target="_blank" rel="noopener noreferrer">
        ${esc(a.title)} ↗<small>${esc(a.source)} · ${date(a.time)}</small></a>`).join('') :
        `<div>${news ? 'Свежих публикаций о встрече не найдено' : 'Поиск публикаций недоступен'}</div>`}
    </section>`;
  }

  let expiryTimer;
  function renderExpress() {
    clearTimeout(expiryTimer);
    const box = $('#feedExpress');
    if (!box) return;
    const ex = state.data?.express;
    const review = state.data?.expressReview;
    if (!review || state.filter === 'fav' || state.query || state.league !== 'all') {
      box.innerHTML = '';
      return;
    }
    const rules = `От ${review.leg}% на каждый исход и от ${review.pair}% на пару из разных турниров.`;
    if (!ex || ex.expiresAt <= Date.now()) {
      box.innerHTML = `<div class="ea-empty" id="expressCard">
        <div><b>${ex ? 'Время отбора истекло' : 'Экспресс дня не собран'}</b>
          <div>${rules}</div>
          <div>Проверено матчей — ${state.data.matches.length}. Прошли первый отбор — ${review.candidates}.${review.excluded ? ' Исключены при проверке — '+review.excluded+'.' : ''}</div>
        </div><button class="btn-ghost btn-arena" type="button">Обновить</button>
      </div>`;
      box.querySelector('button').onclick = () => load(true);
      return;
    }
    expiryTimer = setTimeout(() => {
      if (state.data?.express !== ex) return;
      renderStats();
      renderExpress();
    }, ex.expiresAt - Date.now());
    const legs = ex.legs;
    const acceptLabel = ex.watchOnly ? 'Записать в купоны' : 'Принять экспресс';
    box.innerHTML = `
      <div class="express-arena notch ${ex.watchOnly ? 'ea-watch' : ''}" id="expressCard">
        <div class="ea-head">
          <div class="ea-head-left">
            <span class="ea-kicker"><svg><use href="#i-bolt"/></svg> Экспресс дня</span>
            <strong>${ex.watchOnly ? 'Для наблюдения' : 'Два матча'}</strong>
          </div>
          <div class="ea-chance"><small>Шанс прохода</small><b>${ex.probability}%</b></div>
        </div>
        <div class="ea-legs">
          ${legs.map((l,i) => `
            <div class="ea-leg">
              <span class="ea-leg-n">${i+1}</span>
              <div class="ea-leg-main">
                <b>${esc(l.match)}</b>
                <small>${esc(l.market)} · ${esc(l.start)}</small>
              </div>
              <div class="ea-leg-nums">
                <span><small>Модель</small><b>${Math.round(l.p*100)}%</b></span>
                <span><small>Кэф</small><b>${l.odds.toFixed(2)}</b></span>
                <span><small>Рынок</small><b>${Math.round(l.marketP*100)}%</b></span>
              </div>
            </div>`).join('')}
        </div>
        <div class="ea-metrics">
          <div><small>Общий кэф</small><b>${ex.odds}</b></div>
          <div><small>Справедливый</small><b>${ex.fair}</b></div>
          <div><small>Ожидание (EV)</small><b class="${ex.ev >= 0 ? 'pos' : 'neg'}">${signed(ex.ev)}</b></div>
        </div>
        <div class="ea-risk"><svg><use href="#i-alert"/></svg> ${esc(ex.risk)}</div>
        <details class="ea-context">
          <summary>Составы, новости и расчёт</summary>
          ${legs.map(expressContext).join('')}
          <div>${rules} У каждой команды минимум ${review.games} матчей в выборке. Рынок — оценка без маржи. Для отбора берём меньшую из оценок модели и рынка по каждому матчу.</div>
          <div>Шанс прохода — произведение вероятностей модели до округления при условии независимости исходов. Модель уже учитывает линию и форму. EV — ожидаемая доходность по текущему кэфу. Новости за три дня не повышают оценку.</div>
        </details>
        <div class="ea-actions">
          <label class="ea-amount" title="Сумма для учёта в купонах">
            <span>Сумма, ₽</span>
            <input id="eaAmount" type="number" inputmode="decimal" min="0.01" step="0.01" placeholder="${esc(lastAmount())}">
          </label>
          <button type="button" class="btn-primary btn-arena" data-ea="accept">${acceptLabel}</button>
          <button type="button" class="btn-ghost btn-arena" data-ea="skip">Отклонить</button>
          <div class="ea-status" id="eaStatus" hidden></div>
        </div>
      </div>`;

    const card = box.querySelector('#expressCard');
    const acc = card.querySelector('[data-ea="accept"]');
    const skip = card.querySelector('[data-ea="skip"]');
    const status = card.querySelector('#eaStatus');
    const finish = (ok, note) => {
      acc.disabled = true; skip.disabled = true;
      card.classList.add(ok ? 'is-accepted' : 'is-declined');
      status.hidden = false;
      status.textContent = ok ? `✓ ${note}` : `— ${note}`;
    };
    acc.addEventListener('click', async () => {
      const input = card.querySelector('#eaAmount');
      if (!input.reportValidity()) return;
      const amount = input.valueAsNumber || null;
      input.disabled = acc.disabled = skip.disabled = true;
      acc.textContent = 'Проверяем…';
      try {
        const feed = await api('/feed?date=' + encodeURIComponent(state.date) + '&refresh=1');
        if (!card.isConnected || state.data?.express !== ex) return;
        const latest = feed.express;
        const signature = pair => JSON.stringify(pair?.legs.map(l => [
          l.gameId, l.key, l.odds, l.kickoff, l.p, l.context.teams, pair.watchOnly,
        ]).sort());
        if (!latest || latest.expiresAt <= Date.now() || signature(latest) !== signature(ex)) {
          state.data = feed;
          renderAll();
          toast('Условия изменились. Проверьте обновлённую карточку.', 'info');
          return;
        }
        await api('/predictions', {
          method: 'POST',
          body: { legs, odds: ex.odds, fair: ex.fair, ev: ex.ev, probability: ex.probability, risk: ex.risk, source: 'feed', amount },
        });
        if (amount) personalStorage.setItem('sc_lastAmount', String(amount));
        logDecision({ type: 'express', legs, odds: ex.odds, probability: ex.probability, accepted: true, amount, source: 'feed' });
        finish(true, amount ? `В «Моих купонах» · ${amount.toLocaleString('ru-RU')} ₽` : 'В «Моих купонах»');
        toast('Экспресс добавлен в «Мои купоны»', 'ok', 3200);
        document.dispatchEvent(new Event('sc:badges-refresh'));
      } catch (e) {
        input.disabled = acc.disabled = skip.disabled = false; acc.textContent = acceptLabel;
        toast(e.message || 'Не удалось принять экспресс', 'err');
      }
    });
    skip.addEventListener('click', () => {
      rejectReasons((key, label) => {
        finish(false, `Отклонено: ${label.toLowerCase()}`);
        logDecision({ type: 'express', legs, odds: ex.odds, probability: ex.probability, accepted: false, reason: key, source: 'feed' });
      });
    });
  }

  const lastAmount = () => personalStorage.getItem('sc_lastAmount') || '500';

  /* ── match modal ── */

  let modalCleanup = null;

  function closeMatchModal() {
    if (modalCleanup) { modalCleanup(); modalCleanup = null; }
    const el = document.getElementById('mcModal');
    if (el) el.remove();
    document.removeEventListener('keydown', onModalEsc);
  }
  function onModalEsc(e) { if (e.key === 'Escape') closeMatchModal(); }

  function mountMatchModal(overlay, modal) {
    const prevFocus = document.activeElement;
    const untrap = trapFocus(modal);
    modalCleanup = () => {
      untrap();
      if (prevFocus && typeof prevFocus.focus === 'function') prevFocus.focus();
    };
  }

  function openMatchModal(m) {
    closeMatchModal();
    const prob = marketProbability(m);
    const variants = Array.isArray(m.variants) && m.variants.length
      ? m.variants
      : [
          { market: '1', name: 'Исход 1', p: m.p1, odds: m.odds1x2?.h, fair: m.p1 ? Math.round(100 / m.p1 * 100) / 100 : null, value: m.odds1x2?.h ? Math.round((m.p1 / 100 * m.odds1x2.h - 1) * 100) : null },
          { market: 'X', name: 'Ничья', p: m.px, odds: m.odds1x2?.x, fair: m.px ? Math.round(100 / m.px * 100) / 100 : null, value: m.odds1x2?.x ? Math.round((m.px / 100 * m.odds1x2.x - 1) * 100) : null },
          { market: '2', name: 'Исход 2', p: m.p2, odds: m.odds1x2?.a, fair: m.p2 ? Math.round(100 / m.p2 * 100) / 100 : null, value: m.odds1x2?.a ? Math.round((m.p2 / 100 * m.odds1x2.a - 1) * 100) : null },
        ];
    const bookmakers = m.bookmakers || null;
    const formBlock = m.form ? `
      <div class="md-card">
        <div class="md-cap">Форма команд <span>последние 5 матчей</span></div>
        <div class="md-form-row">
          <span>${esc(m.home)}</span>
          <span class="md-form-dots">${formDots(m.form.home)}</span>
        </div>
        <div class="md-form-row">
          <span>${esc(m.away)}</span>
          <span class="md-form-dots">${formDots(m.form.away)}</span>
        </div>
      </div>` : '';
    const xgBlock = m.xg ? `
      <div class="md-card">
        <div class="md-cap">Модель xG <span>ожидаемые голы</span></div>
        <div class="md-compare">
          <div class="md-compare-team"><b>${esc(m.home)}</b><span>${m.xg.home}</span></div>
          <div class="md-compare-bar"><i style="width:${Math.min(100, (m.xg.home / Math.max(0.1, Number(m.xg.home) + Number(m.xg.away))) * 100)}%"></i></div>
          <div class="md-compare-team md-compare-away"><span>${m.xg.away}</span><b>${esc(m.away)}</b></div>
        </div>
        ${m.avgGoals ? `
          <div class="md-goals-grid">
            <div><small>${esc(m.home)}</small><span>забивает <b>${m.avgGoals.home.for}</b></span><span>пропускает <b>${m.avgGoals.home.against}</b></span></div>
            <div><small>${esc(m.away)}</small><span>забивает <b>${m.avgGoals.away.for}</b></span><span>пропускает <b>${m.avgGoals.away.against}</b></span></div>
          </div>` : ''}
      </div>` : '';
    const insightsBlock = Array.isArray(m.insights) && m.insights.length ? `
      <div class="md-card">
        <div class="md-cap">Анализ модели <span>форма · линия · вывод</span></div>
        <ul class="md-insights">${m.insights.map((s) => `<li>${esc(s)}</li>`).join('')}</ul>
      </div>` : '';
    const bookBlock = bookmakers ? `
      <div class="md-card">
        <div class="md-cap">Линия букмекеров <span>1X2</span></div>
        <div class="md-books">
          <div class="md-books-head"><span>БК</span><span>П1</span><span>X</span><span>П2</span></div>
          ${bookmakers.map((b) => `<div class="md-books-row"><span>${esc(b.name)}</span><b>${b.h}</b><b>${b.x}</b><b>${b.a}</b></div>`).join('')}
        </div>
      </div>` : (m.odds1x2 ? `
      <div class="md-card">
        <div class="md-cap">Линия 1X2</div>
        <div class="md-books">
          <div class="md-books-head"><span>Рынок</span><span>П1</span><span>X</span><span>П2</span></div>
          <div class="md-books-row"><span>Кэф</span><b>${m.odds1x2.h}</b><b>${m.odds1x2.x}</b><b>${m.odds1x2.a}</b></div>
        </div>
      </div>` : '');

    const overlay = document.createElement('div');
    overlay.id = 'mcModal';
    overlay.className = 'mc-modal-overlay';
    overlay.innerHTML = `
      <div class="mc-modal notch" role="dialog" aria-modal="true" aria-label="${esc(m.home)} — ${esc(m.away)}" tabindex="-1">
        <button type="button" class="mc-modal-x" aria-label="Закрыть"><svg><use href="#i-x"/></svg></button>
        <div class="md-head">
          <div class="md-head-top">
            <span class="md-league">${m.country ? `<em>${esc(m.country)}</em> · ` : ''}${esc(m.league || '')}</span>
            <span class="md-when">${esc(m.day || '')} · ${esc(m.time || '')} МСК</span>
            ${tagPill(m.tag)}
          </div>
          <div class="md-teams">
            <div class="md-team">${teamBadge(m.home, m.homeId)}<b>${esc(m.home)}</b></div>
            <span class="md-vs">VS</span>
            <div class="md-team md-team-away"><b>${esc(m.away)}</b>${teamBadge(m.away, m.awayId)}</div>
          </div>
          <div class="md-prob-bar"><div class="tm-prob-bar"><i class="p1" style="width:${m.p1}%"></i><i class="px" style="width:${m.px}%"></i><i class="p2" style="width:${m.p2}%"></i></div>
            <div class="tm-prob-labels"><span>П1 <b>${m.p1}%</b></span><span>Ничья <b>${m.px}%</b></span><span>П2 <b>${m.p2}%</b></span></div>
          </div>
        </div>
        <div class="md-body">
          <div class="md-left">
            <div class="md-pred-card">
              <div class="md-cap">Прогноз модели</div>
              <div class="md-pred-main">
                <div class="md-pred-prob"><b>${prob}%</b><small>вероятность</small></div>
                <div class="md-pred-info">
                  <b>${esc(m.market)}</b>
                  <div class="md-pred-metrics">
                    <span><small>Кэф</small><b>${m.odds}</b></span>
                    <span><small>Fair</small><b>${m.fair}</b></span>
                    <span><small>Value</small><b class="${m.value > 0 ? 'pos' : 'neg'}">${signed(m.value)}</b></span>
                  </div>
                </div>
              </div>
              <div class="tm-conf">
                <div class="tm-conf-head"><span>Уверенность модели</span><b>${m.confidence}%</b></div>
                <div class="tm-conf-bar"><i style="width:${m.confidence}%"></i></div>
              </div>
              ${m.note ? `<div class="md-pick-note">${esc(m.note)}</div>` : ''}
            </div>
            <div class="md-card">
              <div class="md-cap">Рынки модели <span>вероятность и value</span></div>
              <div class="md-markets">
                <div class="md-markets-head"><span>Рынок</span><span>P</span><span>Кэф</span><span>Fair</span><span>Value</span></div>
                ${variants.map((v) => `
                  <div class="md-markets-row${v.market === m.marketKey ? ' best' : ''}">
                    <span>${esc(v.name)}</span><b>${v.p}%</b><b>${v.odds ?? '—'}</b><span>${v.fair ?? '—'}</span>
                    <em class="${(v.value ?? 0) > 0 ? 'pos' : 'neg'}">${v.value == null ? '—' : signed(v.value)}</em>
                  </div>`).join('')}
              </div>
            </div>
          </div>
          <div class="md-right">
            <div class="md-card md-cta-card">
              <div class="md-cap">Действия</div>
              <div class="md-cta-row">
                <button type="button" class="btn-primary btn-arena" data-md="chat">Разобрать в чате</button>
                <button type="button" class="btn-ghost btn-arena" data-md="accept">✓ Принять прогноз</button>
              </div>
              <div class="md-status" id="mdStatus" hidden></div>
            </div>
            ${insightsBlock}
            ${xgBlock}
            ${formBlock}
            ${bookBlock}
            ${!xgBlock && !formBlock && !bookBlock ? `<div class="md-card"><div class="md-cap">О прогнозе</div><p class="md-note">Прогноз рассчитан Poisson-моделью SportChat по форме команд, xG и рыночной линии. Разбери матч в чате, чтобы получить полный анализ факторов.</p></div>` : ''}
          </div>
        </div>
      </div>`;
    document.body.appendChild(overlay);
    mountMatchModal(overlay, overlay.querySelector('.mc-modal'));
    document.addEventListener('keydown', onModalEsc);
    overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) closeMatchModal(); });
    overlay.querySelector('.mc-modal-x').addEventListener('click', closeMatchModal);
    overlay.querySelector('.mc-modal-x').focus();
    overlay.querySelector('[data-md="chat"]').addEventListener('click', () => { closeMatchModal(); toChat(m); });
    const accBtn = overlay.querySelector('[data-md="accept"]');
    const mdStatus = overlay.querySelector('#mdStatus');
    accBtn.addEventListener('click', async () => {
      accBtn.disabled = true;
      accBtn.textContent = 'Оформляем…';
      const leg = {
        gameId: m.id, match: `${m.home} — ${m.away}`, market: m.market, key: m.marketKey,
        pick: `${m.market} @ ${m.odds}`, odds: m.odds, start: `${m.time} · ${m.day}`, status: 'pending',
      };
      try {
        await api('/predictions', {
          method: 'POST',
          body: { legs: [leg], odds: m.odds, fair: m.fair, ev: m.value, probability: prob, risk: 'Одиночный прогноз модели SportChat', source: 'feed' },
        });
        mdStatus.hidden = false;
        mdStatus.className = 'md-status ok';
        mdStatus.textContent = '✓ Прогноз принят — смотри «Мои купоны»';
        accBtn.textContent = '✓ Принят';
        logDecision({ type: 'prediction', match: `${m.home} — ${m.away}`, market: m.market, pick: leg.pick, odds: m.odds, accepted: true, source: 'feed' });
        toast('Прогноз принят — добавлен в «Мои купоны»', 'ok', 3200);
        document.dispatchEvent(new Event('sc:badges-refresh'));
      } catch (e) {
        accBtn.disabled = false; accBtn.textContent = '✓ Принять прогноз';
        toast(e.message || 'Не удалось принять прогноз', 'err');
      }
    });
  }

  function toChat(m) {
    const input = $('#input');
    if (!input) return;
    const line = m.odds1x2 ? `линия 1X2: ${m.odds1x2.h} / ${m.odds1x2.x} / ${m.odds1x2.a}` : '';
    const bv = m.bestValue
      ? `; лучший value-вариант модели: ${m.bestValue.name} @ ${m.bestValue.odds} (P ${m.bestValue.p}%, value ${signed(m.bestValue.value)})`
      : '; явных value-ставок модель не видит';
    input.value = `Разбери матч ${m.home} — ${m.away} (${m.league || ''}, ${m.day || ''} ${m.time || ''}, gameId ${m.id}). `
      + `Модель SportChat (откалибрована по линии): П1 ${m.p1}% / X ${m.px}% / П2 ${m.p2}%${line ? `; ${line}` : ''}; `
      + `прогноз модели: ${m.market} @ ${m.odds} (P ${marketProbability(m)}%, value ${signed(m.value)})${bv}. `
      + `Проверь через sstats (sstats_match_odds, sstats_match_preview_stats, sstats_get_match, при необходимости sstats_injuries): `
      + `форму, xG, кадры, H2H и сравни с текущей линией. Дай честный прогноз и вердикт: есть ли реальная value-ставка. `
      + `Не рекомендуй ставку против явного фаворита без веских подтверждённых причин и не называй лонгшот (кэф > 5) value без обоснования.`;
    input.dispatchEvent(new Event('input'));
    document.dispatchEvent(new Event('sc:go-chat'));
    document.body.classList.remove('side-open');
    input.focus();
  }

  /* ── interactions ── */

  function findMatch(id) {
    return (state.data?.matches || []).find((x) => String(x.id) === String(id));
  }

  function toggleFav(id, btn) {
    const key = String(id);
    if (state.favs.has(key)) state.favs.delete(key); else state.favs.add(key);
    writeFavs(state.favs);
    const active = state.favs.has(key);
    document.querySelectorAll(`.mc-match[data-id="${CSS.escape(key)}"] .mm-fav, .mc-row[data-id="${CSS.escape(key)}"] .mm-fav`)
      .forEach((b) => {
        b.classList.toggle('active', active);
        b.setAttribute('aria-pressed', String(active));
        b.setAttribute('aria-label', active ? 'Убрать из избранного' : 'В избранное');
      });
    if (btn) {
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    }
    document.dispatchEvent(new Event('sc:badges-refresh'));
    if (state.filter === 'fav') renderMatches();
    toast(active ? 'Матч добавлен в избранное' : 'Матч убран из избранного', '', 1800);
  }

  function setFilter(f) {
    state.filter = f;
    scrollBox?.scrollTo({ top: 0 });
    $('#feedFilters')?.querySelectorAll('.feed-filter').forEach((x) => x.classList.toggle('active', x.dataset.f === f));
    renderExpress();
    renderMatches();
  }

  function resetFilters() {
    state.query = '';
    state.league = 'all';
    const search = $('#mcSearch');
    if (search) search.value = '';
    setFilter('all');
    renderLeagues();
    renderMatches();
  }

  function handleMatchAction(target, card) {
    const id = card?.dataset?.id;
    const m = findMatch(id);
    if (!m) return false;
    const act = target.closest('[data-act]')?.dataset.act;
    if (act === 'fav') { toggleFav(id, target.closest('[data-act]')); return true; }
    if (act === 'chat') { toChat(m); return true; }
    if (act === 'details') { if (isOpen()) openMatchModal(m); else openMatchModal(m); return true; }
    return false;
  }

  /* ── lifecycle ── */

  function open(opts = {}) {
    cancelMatchLink();
    requestedMatch = opts.match || null;
    view.hidden = false;
    document.body.classList.add('feed-open');
    document.body.classList.remove('events-open', 'coupons-open', 'stats-open', 'side-open');
    if (opts.live) return center.open(opts.id, state.live);
    if (opts.favorites) {
      state.filter = 'fav';
      $('#feedFilters')?.querySelectorAll('.feed-filter').forEach((x) => x.classList.toggle('active', x.dataset.f === 'fav'));
    } else if (state.filter === 'fav') {
      state.filter = 'all';
      $('#feedFilters')?.querySelectorAll('.feed-filter').forEach((x) => x.classList.toggle('active', x.dataset.f === 'all'));
    }
    if (opts.date && opts.date !== state.date && /^\d{4}-\d{2}-\d{2}$/.test(opts.date) && Number.isFinite(parseMsk(opts.date).getTime())) {
      chooseDate(opts.date);
    }
    if (!state.data || Date.now() - Date.parse(state.data.generatedAt) > 60000) load();
    else {
      renderAll();
      if (!showRequestedMatch()) void refreshLive();
    }
    if (opts.favorites && state.data) renderMatches();
    scrollBox?.scrollTo({ top: 0 });
  }

  function close() {
    cancelMatchLink();
    requests.cancel();
    state.loading = false;
    const refresh = $('#feedRefresh');
    if (refresh) refresh.disabled = false;
    renderRefresh('');
    closeMatchModal();
    center.close();
    document.body.classList.remove('feed-open');
    view.hidden = true;
  }

  function toggle() { isOpen() ? close() : open(); }

  /* ── event delegation ── */

  function chooseDate(date) {
    state.date = date;
    state.data = null;
    state.fetchedAt = null;
    state.league = 'all';
    state.error = null;
    renderDates();
  }

  $('#feedDates')?.addEventListener('click', (e) => {
    const b = e.target.closest('[data-date]');
    if (!b || b.dataset.date === state.date) return;
    cancelMatchLink();
    chooseDate(b.dataset.date);
    void load();
  });

  $('#mcTopMatch')?.addEventListener('click', (e) => {
    const card = e.target.closest('[data-id]');
    if (!card) return;
    const m = findMatch(card.dataset.id);
    if (!m) return;
    if (e.target.closest('[data-act="details"]')) { openMatchModal(m); return; }
    if (e.target.closest('[data-act="chat"]')) { toChat(m); return; }
    if (e.target.closest('.tm-main')) openMatchModal(m);
  });

  $('#mcSidePanel')?.addEventListener('click', (e) => {
    const item = e.target.closest('[data-id]');
    if (!item) return;
    const m = findMatch(item.dataset.id);
    if (m) openMatchModal(m);
  });

  $('#feedHero')?.addEventListener('click', (e) => {
    const tile = e.target.closest('[data-stat]');
    if (!tile) return;
    const stat = tile.dataset.stat;
    if (stat === 'banker') { setFilter('banker'); $('#feedFilters')?.scrollIntoView({ behavior: 'smooth', block: 'center' }); }
    else if (stat === 'express') {
      const ex = document.getElementById('expressCard');
      if (ex) ex.scrollIntoView({ behavior: 'smooth', block: 'center' });
      else toast('На выбранную дату экспресс не собрался', '', 2200);
    } else if (stat === 'confidence') {
      state.sort = 'confidence';
      const sel = $('#mcSort'); if (sel) sel.value = 'confidence';
      renderMatches();
    } else if (stat === 'live') {
      showLive();
    }
  });

  $('#feedLive')?.addEventListener('click', (e) => {
    const nav = e.target.closest('[data-live-scroll]');
    if (nav) {
      const row = document.querySelector('.mc-live-row');
      if (row) row.scrollBy({ left: Number(nav.dataset.liveScroll) * Math.max(260, row.clientWidth * 0.8), behavior: 'smooth' });
      return;
    }
    if (e.target.closest('[data-live-all]')) { showLive(); return; }
    const card = e.target.closest('[data-live-id]');
    if (!card) return;
    const g = (state.live?.games || []).find((x) => String(x.id) === card.dataset.liveId);
    if (g) showLive(g.id);
  });

  $('#feedFilters')?.addEventListener('click', (e) => {
    const b = e.target.closest('.feed-filter');
    if (b) setFilter(b.dataset.f);
  });

  $('#mcLeagues')?.addEventListener('click', (e) => {
    const b = e.target.closest('[data-league]');
    if (!b) return;
    state.league = b.dataset.league;
    renderLeagues();
    renderExpress();
    renderMatches();
  });

  matchesBox?.addEventListener('click', (e) => {
    const card = e.target.closest('[data-id]');
    if (!card) return;
    if (handleMatchAction(e.target, card)) return;
    const m = findMatch(card.dataset.id);
    if (m) openMatchModal(m);
  });
  matchesBox?.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const card = e.target.closest('[data-id]');
    if (!card || e.target.closest('button, input, select, textarea')) return;
    e.preventDefault();
    const m = findMatch(card.dataset.id);
    if (m) openMatchModal(m);
  });

  $('#mcSearch')?.addEventListener('input', (e) => {
    state.query = e.target.value;
    scrollBox?.scrollTo({ top: 0 });
    renderExpress();
    renderMatches();
  });
  $('#mcSort')?.addEventListener('change', (e) => {
    state.sort = e.target.value;
    renderMatches();
  });
  document.querySelectorAll('.mc-viewswitch button').forEach((b) => {
    b.addEventListener('click', () => {
      state.viewMode = b.dataset.view;
      localStorage.setItem('sc_mc_view', state.viewMode);
      document.querySelectorAll('.mc-viewswitch button').forEach((x) => x.classList.toggle('active', x === b));
      renderMatches();
    });
  });
  // инициализация переключателя вида
  document.querySelectorAll('.mc-viewswitch button').forEach((x) => x.classList.toggle('active', x.dataset.view === state.viewMode));

  $('#feedRefresh')?.addEventListener('click', () => {
    if (state.loading) return;
    void load(true);
  });

  $('#mcEmpty')?.addEventListener('click', (e) => {
    if (e.target.closest('#mcResetFilters')) resetFilters();
  });

  // глобальный поиск в шапке: когда открыт матч-центр — фильтруем карточки
  $('#globalSearch')?.addEventListener('input', (e) => {
    if (!isOpen()) return;
    if (!$('#liveCenter').hidden) {
      const field = $('#liveCenter input');
      field.value = e.target.value;
      field.dispatchEvent(new Event('input'));
      return;
    }
    state.query = e.target.value;
    const mcSearch = $('#mcSearch');
    if (mcSearch) mcSearch.value = e.target.value;
    renderExpress();
    renderMatches();
  });

  document.addEventListener('sc:badges-refresh', () => { /* main.js обновит бейджи */ });

  renderDates();

  // Live-лента обновляется сама, пока открыт матч-центр
  setInterval(() => {
    if (isOpen() && $('#liveCenter').hidden && document.visibilityState === 'visible') refreshLive();
  }, 30_000);

  return { open, close, toggle, isOpen };
}
