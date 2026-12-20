import { createLiveBet } from './livebet.js';
import { markets, defaults, readFilters, saveFilters, createFilterDialog, summary, selection, passes, settled, inTime, oddText } from './livefilters.js';
import { api } from './api.js';
import { esc } from './util.js';

const icon = name => `<svg aria-hidden="true"><use href="#i-${name}"/></svg>`;
const phases = {
  'First Half': '1-й тайм', 'Half Time': 'Перерыв', 'Half-time': 'Перерыв',
  'Second Half': '2-й тайм', 'Extra Time': 'Доп. время', Penalties: 'Пенальти',
};
export const phase = g => esc(phases[g.stage] || g.stage || 'В игре');
const clock = g => /half[ -]?time|перерыв/i.test(g.stage) ? 'Перерыв' : `${esc(g.minute)}′`;
const pct = n => Number.isFinite(n) ? n + '%' : '—';
// Для открытых рынков 0 и 100 могут быть результатом округления.
const chance = n => n === 0 ? '<1%' : n === 100 ? '>99%' : pct(n);
const number = n => n == null ? '—' : Number(n).toLocaleString('ru-RU', { maximumFractionDigits: 3 });
const note = text => `<p class="lc-note">${esc(text)}</p>`;
const errorBox = text => `<div class="lc-empty">${note(text)}<button data-action="refresh">Повторить</button></div>`;
const teams = ['П1', 'Ничья', 'П2'];

function trend(history = []) {
  const points = history.filter(h => [h.m, h.p1, h.px, h.p2].every(Number.isFinite));
  if (points.length < 2) return note('Динамика появится после расчёта на следующей игровой минуте.');
  const first = points[0], last = points.at(-1);
  const keys = ['p1', 'px', 'p2'];
  const labels = [...teams];
  if (points.every(h => Number.isFinite(h.tb25))) {
    keys.push('tb25');
    labels.push('ТБ 2,5');
  }
  const lines = keys.map((key, i) => {
    const coords = points.map(h => `${400 * (h.m - first.m) / (last.m - first.m || 1)},${103 - h[key] * 100}`);
    return `<polyline points="${coords.join(' ')}" stroke="var(--outcome${i})" vector-effect="non-scaling-stroke" stroke-width="2" fill="none"/>`;
  }).join('');
  return `<h3>Динамика вероятностей</h3>
    <div class="lc-legend">${labels.map((t, i) => `<span style="color:var(--outcome${i})">${t}</span>`).join('')}</div>
    <svg class="lc-trend" role="img" aria-label="Вероятности с ${first.m} по ${last.m} минуту, от 0 до 100 процентов" viewBox="0 0 400 106" preserveAspectRatio="none">
      <path d="M0 3H400M0 53H400M0 103H400" stroke="var(--hairline-strong)" fill="none"/>${lines}
    </svg><div class="lc-between"><span>${first.m}′</span><span>${last.m}′</span></div>`;
}

function forecast(d, filters) {
  if (!d.live) return note('Матч больше не в эфире. Прогноз остановлен.');
  const { model: m, pick, match } = d;
  const chosen = selection(d, filters.market);
  const keys = ['tb25','tm25'].includes(chosen.key) ? ['tb25','tm25']
    : ['bttsYes','bttsNo'].includes(chosen.key) ? ['bttsYes','bttsNo'] : ['p1','px','p2'];
  const probs = keys.map(k => m[k]);
  const mismatch = !inTime(match, filters) || !passes(chosen, filters);
  const source = d.demo ? 'Демо-линия' : m.liveOdds
    ? [m.liveSource, keys.length === 3 ? `вес линии ${Math.round(m.marketWeight * 100)}%` : '',
      m.liveOddsAgeSec == null ? '' : `котировки ${m.liveOddsAgeSec} с назад`].filter(Boolean).join(' · ')
    : 'Без live-линии · точность оценки ниже';
  const quickStats = ['expectedGoals', 'shotsOnGoal', 'cornerKicks'].map(key => {
    const h = d.statistics?.[key + 'Home'], a = d.statistics?.[key + 'Away'];
    if (![h, a].every(Number.isFinite)) return '';
    return `<span><small>${key === 'expectedGoals' ? 'xG' : metrics[key]}</small>
      <b>${number(+h.toFixed(2))} : ${number(+a.toFixed(2))}</b></span>`;
  }).join('');
  const rows = Object.keys(markets).filter(k => k !== 'pick' && m[k] != null).map(k => selection(d,k));
  return `<div class="lc-tip">
      <div><small>${filters.market === 'pick' ? 'Прогноз модели' : 'Выбранный рынок'}</small>
        <h2>${esc(chosen.title)}</h2></div>
      <div class="lc-numbers">
        <div><small>Шанс</small><strong>${chosen.closed ? pct(chosen.percent) : esc(chance(chosen.percent))}</strong></div>
        <div><small>Кэф Live</small><strong>${oddText(chosen.price)}</strong></div>
      </div>
    </div>
    ${chosen.closed ? note('Этот рынок уже рассчитан.') : !chosen.price ? note('Нет свежего коэффициента на этот исход.') : ''}
    ${mismatch && !chosen.closed ? '<p class="lc-warning">Сейчас матч не подходит под фильтры.</p>' : ''}
    <div class="lc-probs">${keys.map((k, i) => `<span>${markets[k][1]} <b>${chosen.closed ? pct(probs[i]) : esc(chance(probs[i]))}</b></span>`).join('')}</div>
    <div class="lc-bar">${probs.map((p, i) => `<i style="flex:${Number(p) || 0};background:var(--outcome${i === probs.length - 1 ? 2 : i})"></i>`).join('')}</div>
    ${chosen.best ? `<div class="lc-meta"><span>Уверенность <b>${pct(d.confidence)}</b></span>
      ${pick?.fair ? `<span>Справедливый кэф <b>${number(pick.fair)}</b></span>` : ''}</div>` : ''}
    ${note(source)}
    ${(d.scenarios || []).map(s => `<p class="lc-scenario">${esc(s.replace(/[≈~] ?(0|100)%/g, (_, v) => chance(Number(v))))}</p>`).join('')}
    ${quickStats ? `<button class="lc-facts" data-section="Статистика" aria-label="Перейти к полной статистике">${quickStats}${icon('arrow')}</button>` : ''}
    <table><thead><tr><th>Рынок</th><th>Шанс</th><th>Коэфф.</th></tr></thead><tbody>
      ${rows.map(row => `<tr class="${row.key === chosen.key ? 'lc-chosen' : ''}">
        <td>${markets[row.key][0]}</td><td>${row.closed ? pct(row.percent) : esc(chance(row.percent))}</td><td>${oddText(row.price)}</td>
      </tr>`).join('')}
    </tbody></table>
    ${m.lambda ? note(`Ожидаемые голы до конца матча · хозяева ${number(m.lambda.remH)} · гости ${number(m.lambda.remA)}`) : ''}
    ${d.value?.length ? `<h3>Модель и линия</h3>${d.value.map(v => `<p class="lc-between"><span>${esc(v.name)} · ${esc(v.source)}</span><b>${number(v.odds)} · ${v.value > 0 ? '+' : ''}${pct(v.value)}</b></p>`).join('')}` : ''}
    ${trend(d.history)}`;
}

const metrics = {
  expectedGoals: 'Ожидаемые голы (xG)', ballPossession: 'Владение', totalShots: 'Удары',
  shotsOnGoal: 'В створ', shotsOffGoal: 'Мимо ворот', blockedShots: 'Заблокировано',
  shotsInsideBox: 'Из штрафной', bigChances: 'Опасные моменты', cornerKicks: 'Угловые',
  goalkeeperSaves: 'Сейвы', totalPasses: 'Передачи', passesAccurate: 'Точные передачи',
  fouls: 'Фолы', offsides: 'Офсайды', yellowCards: 'Жёлтые карточки', redCards: 'Красные карточки',
};

function stats(d) {
  const s = d.statistics || {};
  const rows = Object.entries(metrics).map(([key, title]) => {
    const h = s[key + 'Home'], a = s[key + 'Away'];
    if (![h, a].every(Number.isFinite)) return '';
    const format = key === 'ballPossession' ? pct : n => number(+n.toFixed(2));
    return `<div class="lc-metric"><div class="lc-between"><b>${format(h)}</b>${title}<b>${format(a)}</b></div>
      <div class="lc-bar">${h+a ? `<i style="flex:${h}"></i><i style="flex:${a}"></i>` : ''}</div></div>`;
  }).join('');
  return rows || note(d.pressure?.shots ? 'Удары · ' + d.pressure.shots : 'По этому матчу пока нет статистики от поставщика.');
}

const eventNames = {
  'Normal Goal': 'Гол', 'Own Goal': 'Автогол', 'Yellow Card': 'Жёлтая карточка',
  'Red Card': 'Красная карточка', Penalty: 'Пенальти', 'Missed Penalty': 'Пенальти не забит',
  'Goal cancelled': 'Гол отменён', 'Goal Disallowed': 'Гол отменён',
};
function timeline(d) {
  if (!d.events?.length) return note('Поставщик пока не передал события матча.');
  return [...d.events].sort((a, b) => b.minute - a.minute || b.extra - a.extra).map(e => {
    const label = /^subst/i.test(e.text) ? 'Замена' : eventNames[e.text] || e.text || 'Событие';
    return `<div class="lc-event"><b>${esc(e.minute)}${e.extra ? '+' + esc(e.extra) : ''}′</b>
      <div><b>${esc(label)}</b> ${esc(e.player)}<small>${esc(d.match[e.team])}</small></div></div>`;
  }).join('');
}

const sections = { 'Прогноз': forecast, 'Статистика': stats, 'События': timeline };


export function createLiveCenter(root, badge) {
  root.innerHTML = `
    <header class="lc-head">
      <button data-action="back">${icon('arrow')} Матчи</button>
      <h1><i class="live-dot"></i>Live-прогнозы</h1>
      <span class="lc-status" role="status"></span>
      <button data-action="refresh" aria-label="Обновить live-данные">${icon('refresh')}</button>
    </header>
    <div class="lc-board">
      <div class="lc-picker">
        <label>${icon('search')}<input type="search" name="live-search" aria-label="Поиск по live-матчам" placeholder="Команда, лига, страна…" autocomplete="off"></label>
        <div class="lc-controls">
          <button data-action="filters" aria-haspopup="dialog">${icon('filter')} Фильтры</button>
          <select aria-label="Сортировка live-матчей">
            <option value="default">По умолчанию</option><option value="prob">Вероятность ↓</option>
            <option value="priceDesc">Кэф ↓</option><option value="priceAsc">Кэф ↑</option>
            <option value="time">По минуте</option><option value="goals">По голам</option><option value="league">По лиге</option>
          </select>
        </div>
        <div class="lc-applied" hidden><button data-action="filters"></button><button data-action="reset" aria-label="Сбросить фильтры">${icon('x')}</button></div>
        <div class="lc-summary"><b class="lc-count"></b><span role="status"></span></div>
        <div class="lc-list"></div>
      </div>
      <article class="lc-detail" aria-label="Разбор матча">
        <div class="lc-scoreboard"></div>
        <nav aria-label="Данные матча">${Object.keys(sections).map(t => `<button data-section="${t}">${t}</button>`).join('')}</nav>
        <div class="lc-content"></div>
        <footer><button data-action="chat">${icon('bolt')}В чат</button>
          <button data-action="bet" disabled>Записать ставку</button></footer>
      </article>
    </div>`;
  const el = selector => root.querySelector(selector);
  const list = el('.lc-list'), detail = el('.lc-detail'), content = el('.lc-content');
  const search = el('input'), sort = el('select'), status = el('.lc-status');
  const compact = matchMedia('(max-width: 960px)');
  let games = [], selected, data, section, timer, listRequest, matchRequest, listError, matchError, updated, demo;
  const current = () => games.find(g => String(g.id) === selected);
  const goals = g => g.score.split(':').reduce((n, v) => n + Number(v), 0);

  let filters = readFilters();
  let selectFirst = false;
  const dialog = createFilterDialog(root, applyFilters);
  const bet = createLiveBet(root, loadMatch);
  const estimates = new Map();
  let rankingRequest;
  const ranking = () => filters.market !== 'pick' || filters.low != null || filters.high != null ||
    filters.quoted || filters.chance > 0 || ['prob','priceAsc','priceDesc'].includes(filters.order);
  const eligible = g => inTime(g, filters) && !settled(g, filters.market);

  function applyFilters(next) {
    rankingRequest?.abort();
    rankingRequest = null;
    filters = next;
    sort.value = filters.order;
    saveFilters(filters);
    selectFirst = !compact.matches;
    list.scrollTop = 0;
    rankGames();
    renderList();
    renderMatch();
  }

  const matchesQuery = g => [g.home, g.away, g.league, g.country].join(' ').toLowerCase()
    .includes(search.value.trim().toLowerCase());
  const estimateOf = g => {
    const item = estimates.get(String(g.id));
    return item?.score === g.score ? item : null;
  };
  function getPick(g) {
    const item = estimateOf(g);
    return item && selection(item, filters.market);
  }

  function remember({match, model, odds, pick}) {
    estimates.set(String(match.id), { match, model, odds, pick,
      score: match.score, at: Date.now(), minute: match.minute });
  }

  // Один ответ даёт все рынки. Ограничиваем число одновременных запросов.
  async function rankGames(force = false) {
    if (!ranking() || root.hidden) {
      rankingRequest?.abort();
      rankingRequest = null;
      return;
    }
    if (rankingRequest) return;
    const queue = games.filter(g => {
      if (!eligible(g) || !matchesQuery(g)) return false;
      const item = estimateOf(g);
      return force || !item || item.minute !== g.minute || Date.now() - item.at >= 60000;
    });
    if (!queue.length) return;
    const request = rankingRequest = new AbortController();
    const initialQuery = search.value;
    let pending = queue.length;
    renderList();
    async function worker() {
      while (queue.length && !request.signal.aborted) {
        const g = queue.shift();
        try {
          const d = await api('/match/' + encodeURIComponent(g.id) + '/live', { signal: request.signal });
          if (request.signal.aborted || !games.includes(g)) continue;
          if (!d.live) games = games.filter(x => x !== g);
          else {
            Object.assign(g, d.match);
            remember(d);
          }
        } catch {
          if (!request.signal.aborted) estimates.delete(String(g.id));
        } finally {
          if (!request.signal.aborted && --pending % 6 === 0 && pending) renderList();
        }
      }
    }
    await Promise.all([worker(), worker()]);
    if (rankingRequest === request) {
      rankingRequest = null;
      if (search.value !== initialQuery) rankGames();
      renderList();
    }
  }

  function renderStatus() {
    const busy = !!(listRequest || matchRequest);
    el('[data-action="refresh"]').disabled = busy;
    status.textContent = (demo ? 'ДЕМО · ' : '') + (matchError || listError ? 'Сбой обновления'
      : busy ? 'Обновление…' : updated ? 'Обновлено ' + updated : '');
  }

  let previousList;
  function renderList() {
    const q = search.value.trim().toLowerCase();
    let filtered = games.filter(g => matchesQuery(g) && eligible(g));
    const tags = summary(filters);
    const applied = el('.lc-applied');
    applied.hidden = !tags.length;
    applied.querySelector('button').textContent = tags.join(' · ');
    el('.lc-controls button').classList.toggle('is-active', tags.length > 0);
    const info = el('.lc-summary span');
    info.textContent = '';
    if (ranking()) {
      const missing = filtered.filter(g => !getPick(g)).length;
      filtered = filtered.filter(g => passes(getPick(g), filters));
      if (filters.order === 'prob') filtered.sort((a,b) => getPick(b).probability - getPick(a).probability);
      if (filters.order.startsWith('price')) {
        const direction = filters.order === 'priceAsc' ? 1 : -1;
        filtered.sort((a,b) => direction * (getPick(a).price - getPick(b).price));
      }
      info.textContent = rankingRequest ? 'Обновляем прогнозы…' : missing ? `Без оценки: ${missing}` : '';
    }
    if (sort.value === 'time') filtered.sort((a,b) => b.minute - a.minute);
    if (sort.value === 'goals') filtered.sort((a,b) => goals(b) - goals(a));
    if (sort.value === 'league') filtered.sort((a,b) => a.league.localeCompare(b.league));
    if (selectFirst && !rankingRequest && !listRequest) {
      selectFirst = false;
      const id = filtered.length ? String(filtered[0].id) : null;
      if (id !== selected) return select(id);
    }
    el('.lc-count').textContent = q || tags.length || ranking() ? `Найдено · ${filtered.length}` : `В эфире · ${games.length}`;
    const focused = document.activeElement?.dataset.game;
    const top = list.scrollTop;
    const markup = filtered.map(g => {
      const [h, a] = g.score.split(':');
      const pick = ranking() ? getPick(g) : null;
      return `<button data-game="${esc(g.id)}" aria-pressed="${String(g.id) === selected}">
        <span class="lc-league"><span>${esc(g.league || g.country)}</span><b>${clock(g)}</b></span>
        ${[g.home,g.away].map((t,i) => `<span class="lc-team">${badge(t, i ? g.awayId : g.homeId)}<span>${esc(t)}</span><b>${esc(i ? a : h)}</b></span>`).join('')}
        ${pick ? `<span class="lc-line"><span>${pick.short} · ${esc(chance(pick.percent))}</span><b>${pick.price ? 'Кэф ' + oddText(pick.price) : 'Нет кэфа'}</b></span>` : ''}
      </button>`;
    }).join('') || (listError ? errorBox('Не удалось получить список матчей.')
      : note(listRequest || rankingRequest ? 'Загрузка матчей…' : (ranking() || tags.length) && games.length
        ? 'Нет подходящих прогнозов. Измените фильтры, поиск или сортировку.' : q ? 'Совпадений нет. Измените запрос.' : 'Сейчас нет матчей в эфире.'));
    if (markup === previousList) return;
    previousList = markup;
    list.innerHTML = markup;
    list.scrollTop = top;
    if (focused) el(`[data-game="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
  }

  function renderMatch() {
    const g = data?.match || current();
    el('.lc-scoreboard').innerHTML = !g ? '' : `
      <small>${esc(g.league)} · ${data?.live === false ? 'Вне эфира' : phase(g)}</small>
      <div class="lc-score">
        <div>${badge(g.home, g.homeId)}<b>${esc(g.home)}</b></div>
        <div><strong>${esc(g.score.replace(':',' : '))}</strong><span>${data?.live === false ? '—' : clock(g)}</span></div>
        <div>${badge(g.away, g.awayId)}<b>${esc(g.away)}</b></div>
      </div>`;
    el('nav').hidden = !data;
    el('footer').hidden = !data;
    bet.update(data, matchError);
    root.querySelectorAll('nav [data-section]').forEach(b => b.setAttribute('aria-pressed', b.dataset.section === section));
    const hadFocus = document.activeElement?.classList.contains('lc-facts');
    const html = data ? (matchError ? note('Показан последний успешный расчёт. Данные могут устареть.') : '') + sections[section](data, filters)
      : matchError ? errorBox('Не удалось загрузить разбор матча.')
      : note(selected ? 'Рассчитываем прогноз…' : 'Выберите матч из списка.');
    if (content.innerHTML !== html) {
      content.innerHTML = html;
      if (hadFocus) el('.lc-facts')?.focus({ preventScroll: true });
    }
  }

  async function loadMatch() {
    if (!selected || matchRequest || data?.live === false) return;
    const request = matchRequest = new AbortController();
    renderStatus();
    try {
      const next = await api('/match/' + encodeURIComponent(selected) + '/live', { signal: request.signal });
      if (request.signal.aborted) return;
      if (!next.match || !next.model || String(next.match.id) !== selected) throw new Error();
      data = next;
      if (next.live) remember(next);
      demo = next.demo;
      matchError = false;
      updated = new Date().toLocaleTimeString('ru-RU');
      if (current()) {
        if (next.live) Object.assign(current(), next.match);
        else games = games.filter(g => String(g.id) !== selected);
        renderList();
      }
    } catch {
      if (!request.signal.aborted) matchError = true;
    } finally {
      if (matchRequest === request) {
        matchRequest = null;
        renderMatch();
        renderStatus();
      }
    }
  }

  function select(id, moveFocus = false) {
    matchRequest?.abort();
    matchRequest = null;
    selected = id == null ? null : String(id);
    section = 'Прогноз';
    data = updated = null;
    matchError = false;
    root.classList.toggle('has-game', !!selected);
    renderList();
    renderMatch();
    content.scrollTop = detail.scrollTop = 0;
    if (compact.matches && moveFocus) el('[data-action="back"]').focus();
    renderStatus();
    loadMatch();
  }

  async function loadList(force = false) {
    if (listRequest || (rankingRequest && !force)) return;
    const request = listRequest = new AbortController();
    renderStatus();
    if (!games.length) renderList();
    try {
      const result = await api('/match/now/list', { signal: request.signal });
      if (request.signal.aborted) return;
      rankingRequest?.abort();
      rankingRequest = null;
      games = result.games.map(g => ({ ...g }));
      rankGames(force);
      demo = result.demo;
      listError = false;
      if (!selected) updated = new Date().toLocaleTimeString('ru-RU');
      if (!selected && games.length && !compact.matches) selectFirst = true;
      else if (selected && !data) renderMatch();
    } catch {
      if (!request.signal.aborted) listError = true;
    } finally {
      if (listRequest === request) {
        listRequest = null;
        renderList();
        renderStatus();
      }
    }
  }

  function back() {
    const id = selected;
    select(null);
    (el(`[data-game="${CSS.escape(id)}"]`) || search).focus({ preventScroll: true });
    el('[data-game]:focus')?.scrollIntoView({ block: 'nearest' });
  }

  function chat() {
    if (!data) return;
    const { match: g, model: m } = data;
    const input = document.getElementById('input');
    const [home, away] = g.score.split(':').map(Number);
    const target = selection(data, filters.market);
    const prompt = `${data.demo ? 'Демо. ' : ''}Разбери матч ${g.home} — ${g.away} (${g.league}, ID ${g.id}), ${g.minute}′, счёт ${g.score}. ` +
      (data.live ? `Рынок: ${target.title}, кэф ${oddText(target.price)}. Прогноз П1 / ничья / П2: ${chance(m.p1)} / ${chance(m.px)} / ${chance(m.p2)}. Тотал больше 2,5: ${home + away >= 3 ? pct(m.tb25) : chance(m.tb25)}. ` : '') +
      'Проверь актуальные данные SStats, статистику и линию. Объясни прогноз и риски.';
    document.dispatchEvent(new Event('sc:go-chat'));
    input.value = input.value.trim() ? input.value.trimEnd() + '\n' + prompt : prompt;
    input.dispatchEvent(new Event('input'));
    input.focus();
  }

  root.addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.action === 'filters') dialog.open(filters);
    if (b.dataset.action === 'reset') applyFilters({ ...defaults });
    if (b.dataset.game) {
      selectFirst = false;
      select(b.dataset.game, true);
    }
    if (b.dataset.section) {
      section = b.dataset.section;
      if (b.classList.contains('lc-facts')) el('nav [data-section=Статистика]').focus();
      renderMatch();
      content.scrollTop = 0;
    }
    if (b.dataset.action === 'back') back();
    if (b.dataset.action === 'chat') chat();
    if (b.dataset.action === 'bet' && data) bet.open(data, filters.market);
    if (b.dataset.action === 'refresh') { loadMatch(); loadList(true); }
  });
  root.addEventListener('keydown', e => {
    if (e.key === 'Escape' && !el('dialog[open]') && compact.matches && selected) back();
  });
  sort.addEventListener('change', () => applyFilters({ ...filters, order: sort.value }));
  search.addEventListener('input', () => {
    rankGames();
    renderList();
    list.scrollTop = 0;
  });
  document.addEventListener('visibilitychange', () => {
    if (!root.hidden && !document.hidden) { loadMatch(); loadList(); }
  });
  compact.addEventListener('change', () => {
    if (!root.hidden && !compact.matches && !selected && games.length) {
      selectFirst = true;
      renderList();
    }
  });
  return {
    open(id, initial) {
      root.hidden = false;
      if (!location.hash) history.replaceState(null, '', '#live');
      search.value = '';
      sort.value = filters.order;
      selectFirst = !compact.matches && id == null && (ranking() || summary(filters).length > 0);
      games = (initial?.games || []).map(g => ({ ...g }));
      demo = initial?.demo;
      listError = false;
      select(id ?? (!compact.matches && !selectFirst ? games[0]?.id : null));
      list.scrollTop = 0;
      loadList();
      let tick = 0;
      timer = setInterval(() => {
        if (document.hidden) return;
        loadMatch();
        if (++tick % 2 === 0 || !selected) loadList();
      }, 15000);
    },
    close() {
      if (!root.hidden && location.hash === '#live') history.replaceState(null, '', location.pathname + location.search);
      dialog.close();
      bet.close();
      root.hidden = true;
      clearInterval(timer);
      rankingRequest?.abort();
      rankingRequest = null;
      estimates.clear();
      matchRequest?.abort();
      listRequest?.abort();
      matchRequest = listRequest = null;
    },
  };
}
