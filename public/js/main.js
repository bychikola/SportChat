/* SportChat · сборка приложения */

import { $, $$, esc, icon, relTime, fmtCost, fmtInt, toast, openModal } from './util.js';
import { personalStorage } from './account-storage.js';
import { api, connectWs } from './api.js';
import { createChat } from './chat.js';
import { createRail } from './rail.js';
import { createSettings } from './settings.js';
import { createEvents } from './events.js';
import { createFeed, teamBadge } from './feed.js';
import { initChatStart } from './chatstart.js';
import { createStats } from './stats.js';
import { createCoupons } from './coupons.js';
import { createProfile } from './profile.js';
import { initNotifications } from './notifications.js';
import { initPilot } from './pilot.js';
import { createSessionHistory } from './session-history.js';
import { createTranscriptReader, transcriptErrorText } from './session-transcript.js';

/* ── состояние ── */
// миграция: прежний дефолт «Спрашивать» → полный доступ (однократно;
// выбор, сделанный позже в настройках, сохраняется как есть)
if (localStorage.getItem('sc_permMode') === 'default') {
  localStorage.setItem('sc_permMode', 'bypassPermissions');
}

const S = {
  ws: null,
  sessionId: null,
  busy: false,
  model: 'default',
  tier: localStorage.getItem('sc_tier') || 'medium',
  // «Режим прав» убран из-под композера (живёт в настройках движка):
  // по умолчанию — всегда полный доступ
  permMode: localStorage.getItem('sc_permMode') || 'bypassPermissions',
  includeUser: localStorage.getItem('sc_includeUser') === '1',
  cost: 0,
  tokensIn: 0,
  tokensOut: 0,
  liveOutTokens: 0,
  turnsTotal: 0,
  init: null,
  meta: null,
  mcpServers: [],
  skills: [],
};

const led = $('#led');
const statusLabel = $('#statusLabel');

function setStatus(kind, label = '') {
  statusLabel.parentElement.hidden = kind === 'ready';
  led.className = `led ${
    kind === 'busy' ? 'led-busy'
      : kind === 'tool' ? 'led-tool'
        : kind === 'wait' ? 'led-wait'
          : 'led-ready'}`;
  statusLabel.textContent = label;
}

function updateTablo() {
  $('.tablo-center').toggleAttribute('data-empty', !(S.liveOutTokens || S.tokensOut || S.cost || S.turnsTotal));
  $('#mTokens').textContent = S.liveOutTokens > 0
    ? `↑ ${fmtInt(S.liveOutTokens)}`
    : fmtInt(S.tokensOut);
  $('#mCost').textContent = fmtCost(S.cost);
  $('#mTurns').textContent = fmtInt(S.turnsTotal);
}

function plural(n, one, few, many) {
  const m10 = n % 10;
  const m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
  return many;
}

function updateEngineInfo() {
  const n = S.mcpServers.length;
  const pCount = (S.pluginSelection || []).length;
  $('#sbCounts').textContent = `mcp:${n} · skills:${S.skills.length}${pCount ? ` · plugins:${pCount}` : ''}`;
}

/* ── модули ── */
let chat;

function updateCaps() {
  updateEngineInfo();
}
const rail = createRail({ S, toast, updateCaps });

const settings = createSettings({ S, updateTablo, updateEngineInfo });

/* ── WebSocket ── */
const wsApi = connectWs({
  onMessage(msg) {
    if (msg.t === 'stderr') {
      rail.cliLog(`[agent] ${msg.v}`, 'dim');
      return;
    }
    if (msg.t === 'busy') {
      toast('Агент уже отвечает — дождись завершения', 'warn');
      return;
    }
    if (msg.t === 'done') loadSessions();
    try {
      chat.handle(msg);
    } catch (e) {
      console.error('[ws-handle]', msg.t, e);
      rail.cliLog(`[client] ошибка обработки ${msg.t}: ${e.message}`, 'err');
    }
  },
  onState(connected, _first, reason) {
    const el = $('#sbConn');
    el.innerHTML = connected
      ? '<span class="sb-led sb-led-ok"></span> подключено'
      : reason === 'login'
        ? '<span class="sb-led sb-led-off"></span> войди для чата'
        : '<span class="sb-led sb-led-off"></span> чат не подключён';
    if (!connected && S.busy) {
      chat?.stopTurnTimer?.();
      S.busy = false;
      $('#sendBtn').disabled = false;
      $('#stopBtn').hidden = true;
      setStatus('ready');
    }
  },
});
S.ws = wsApi;

chat = createChat({
  S,
  ws: wsApi,
  rail,
  setStatus,
  updateTablo,
  onSlash,
  getCommands: () => SLASH_COMMANDS,
});

chat.bindSessionStarted((init) => {
  updateEngineInfo();
  loadSessions();
});

const eventsView = createEvents({ chat });
const feed = createFeed();
const stats = createStats();
const coupons = createCoupons();
const profile = createProfile();
S.openProfile = () => profile.open();
function openNotificationMatch(href) {
  const { pathname, searchParams, origin } = new URL(href, location.origin);
  const match = searchParams.get('match');
  const date = searchParams.get('date');
  if (origin === location.origin && pathname === '/' && /^\d{1,15}$/.test(match || '') && /^\d{4}-\d{2}-\d{2}$/.test(date || '')) {
    showView('feed', () => feed.open({ date, match }), { force:true });
  }
}
initNotifications({ profile, openMatch: openNotificationMatch });
initPilot({ profile, openMatch:openNotificationMatch, askMatch(match, date) {
  const input = $('#input');
  if (!input || input.value.trim()) return;
  input.value = `Что важно в матче ${match.home} — ${match.away} (${date}, gameId ${match.id})? Проверь, опубликованы ли стартовые составы. Объясни, какие подтверждённые изменения могут повлиять на игру, дай ссылки на источники. Если составы не подтверждены, скажи об этом прямо.`;
  input.dispatchEvent(new Event('input'));
  document.dispatchEvent(new Event('sc:go-chat'));
  input.focus();
} });
if (new URLSearchParams(location.search).has('match')) setTimeout(() => openNotificationMatch(location.href), 0);

profile.ready.then(() => {
  document.dispatchEvent(new Event('sc:badges-refresh'));
  const admin = profile.getUser()?.admin;
  for (const el of document.querySelectorAll('[data-open="settings"], [data-open="mcp"], [data-open="skills"], [data-tab="plugins"], [data-tab="mcp"], [data-tab="skills"]')) {
    if (!admin) el.style.display = 'none';
  }
});
for (const el of document.querySelectorAll('[data-open="cli"], [data-tab="cli"], #addMarketplaceBtn')) el.style.display = 'none';

/* ══════════ Сайдбар: разделы (концепт-редизайн) + бейджи ══════════ */
// вьюхи взаимоисключающие; повторный клик по активному разделу → назад в чат
const VIEW_CLASSES = ['feed-open', 'events-open', 'coupons-open', 'stats-open'];
let lastViewKey = 'chat';
let navigationRevision = 0;

function closeAllViews() {
  navigationRevision++;
  feed.close(); eventsView.close(); stats.close(); coupons.close();
}

function syncNav() {
  const cls = document.body.classList;
  const anyView = VIEW_CLASSES.some((c) => cls.contains(c));
  const navOfKey = { live: 'live', feed: 'events', coupons: 'tracker', stats: 'stats', fav: 'fav', events: 'events' };
  document.querySelectorAll('.side-nav .nav-item').forEach((b) => {
    b.classList.toggle('active', anyView && navOfKey[lastViewKey] === b.dataset.nav);
  });
  if (bottomNav) {
    const bnKey = lastViewKey === 'live' ? 'live' : lastViewKey === 'feed' || lastViewKey === 'fav' ? 'events'
      : lastViewKey === 'coupons' ? 'tracker'
      : lastViewKey === 'stats' ? 'stats' : 'chat';
    bottomNav.querySelectorAll('button').forEach((x) => {
      const k = x.dataset.nav;
      x.classList.toggle('active', k === bnKey || (k === 'stats' && bnKey === 'stats'));
    });
  }
}

function showView(key, open, { force = false } = {}) {
  // повторный клик по уже открытому разделу — сворачиваем в чат
  if (!force && lastViewKey === key && document.body.classList.contains(VIEW_CLASS_OF[key])) {
    closeAllViews();
    lastViewKey = 'chat';
    syncNav();
    return;
  }
  closeAllViews();
  open();
  lastViewKey = key;
  document.body.classList.remove('side-open');
  syncNav();
}

const VIEW_CLASS_OF = { live: 'feed-open', feed: 'feed-open', fav: 'feed-open', events: 'events-open', coupons: 'coupons-open', stats: 'stats-open' };

document.querySelectorAll('.side-nav .nav-item').forEach((b) => {
  b.addEventListener('click', () => {
    const nav = b.dataset.nav;
    if (nav === 'live') showView('live', () => feed.open({ live: true }));
    if (nav === 'events') showView('feed', () => feed.open());
    if (nav === 'tracker') showView('coupons', () => coupons.open());
    if (nav === 'stats') showView('stats', () => stats.open());
    if (nav === 'fav') showView('fav', () => feed.open({ favorites: true }));
  });
});

document.addEventListener('sc:coupon-saved', ({ detail }) => showView('coupons', () => coupons.open(detail)));
document.addEventListener('sc:live', ({ detail }) => showView('live', () => feed.open({ live: true, id: detail })));

// «События» в шапке открывает новый матч-центр
document.addEventListener('sc:open-match-center', () => showView('feed', () => feed.open()));
// возврат из раздела в чат (вызывается из матч-центра)
document.addEventListener('sc:go-chat', () => {
  closeAllViews();
  lastViewKey = 'chat';
  syncNav();
});

function refreshSideBadges() {
  const navFav = $('#navFav');
  if (navFav) {
    let fav = 0;
    try {
      if (JSON.parse(personalStorage.getItem('sc_favTeam') || 'null')) fav++;
      if (JSON.parse(personalStorage.getItem('sc_favLeague') || 'null')) fav++;
      const arr = JSON.parse(personalStorage.getItem('sc_favMatches') || '[]');
      if (Array.isArray(arr)) fav += arr.length;
    } catch { /* битый JSON — не страшно */ }
    navFav.hidden = fav === 0;
    navFav.textContent = fav;
  }
  const navExpress = $('#navExpress');
  const navCoupons = $('#navCoupons');
  if (navCoupons) {
    // купоны в работе = сигналы pending + принятые прогнозы live/pending
    Promise.all([
      api('/signals').catch(() => null),
      api('/predictions').catch(() => null),
    ]).then(([s, p]) => {
      const n = (s?.stats?.pending ?? 0) + (p?.predictions ?? []).filter((x) => x.status === 'live' || x.status === 'pending').length;
      navCoupons.hidden = !n;
      navCoupons.textContent = n;
      if (navExpress) navExpress.hidden = true;
    });
  }
}
refreshSideBadges();
document.addEventListener('sc:badges-refresh', refreshSideBadges);

/* глобальный поиск в шапке: в матч-центре фильтрует карточки, в чате — текст уходит в разбор */
$('#globalSearch')?.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter') return;
  if (feed.isOpen()) { e.preventDefault(); e.target.blur(); return; }
  const q = e.target.value.trim();
  if (!q) return;
  const input = $('#input');
  input.value = q;
  input.dispatchEvent(new Event('input'));
  closeAllViews();
  lastViewKey = 'chat';
  syncNav();
  document.body.classList.remove('side-open');
  input.focus();
  e.target.value = '';
});

/* ══════════ PWA: нижняя навигация (мобильные) + service worker ══════════ */
const bottomNav = $('#bottomNav');
if (bottomNav) {
  bottomNav.querySelectorAll('button').forEach((b) => {
    b.addEventListener('click', () => {
      const nav = b.dataset.nav;
      if (nav === 'chat') { closeAllViews(); lastViewKey = 'chat'; syncNav(); }
      if (nav === 'live') showView('live', () => feed.open({ live: true }));
      if (nav === 'events') showView('feed', () => feed.open());
      if (nav === 'tracker') showView('coupons', () => coupons.open());
      if (nav === 'profile') profile.open();
    });
  });
}

// service worker: офлайн-оболочка PWA
if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === '127.0.0.1' || location.hostname === 'localhost')) {
  navigator.serviceWorker.register('/sw.js').catch(() => { /* без SW сайт тоже работает */ });
}

// live-панель: крестик (мобильный bottom-sheet)
$('#livePanel .lp-close')?.addEventListener('click', () => {
  document.body.classList.remove('live-open');
  $('#livePanel').hidden = true;
});

// подсветка активного раздела синхронна с любым изменением вьюх
new MutationObserver(syncNav).observe(document.body, { attributes: true, attributeFilter: ['class'] });

// подсказка установки на iPhone (Safari, не standalone)
(function pwaHint() {
  const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent);
  const standalone = navigator.standalone || window.matchMedia('(display-mode: standalone)').matches;
  if (!isIOS || standalone || localStorage.getItem('sc_pwaHint')) return;
  const hint = $('#pwaHint');
  hint.hidden = false;
  $('#pwaHintClose').addEventListener('click', () => {
    hint.hidden = true;
    localStorage.setItem('sc_pwaHint', '1');
  });
})();

function shortModel(m) {
  if (!m || m === 'default') return 'по умолчанию';
  return String(m).replace(/-\d{8}$/g, '');
}

/* ══════════ слэш-команды ══════════ */
const SLASH_COMMANDS = [
  { cmd: '/plugin', desc: 'магазин плагинов', run: () => rail.switchTab('plugins') },
  { cmd: '/reload-plugins', desc: 'перечитать плагины', run: async () => {
    await rail.loadPlugins();
    toast('Плагины перечитаны — применятся к следующему сообщению', 'ok');
  } },
  { cmd: '/reload-skills', desc: 'перечитать навыки', run: async () => {
    await rail.loadSkills();
    toast('Навыки перечитаны — активны со следующего сообщения', 'ok');
  } },
  { cmd: '/mcp', desc: 'панель MCP-серверов', run: () => rail.switchTab('mcp') },
  { cmd: '/skills', desc: 'панель навыков', run: () => rail.switchTab('skills') },
  { cmd: '/model', desc: 'выбор модели', run: () => {
    renderModelMenu();
    modelMenu.hidden = false;
  } },
  { cmd: '/clear', desc: 'новый разбор', run: () => newChat() },
  { cmd: '/help', desc: 'список команд', run: () => {
    chat.note(`<b style="color:var(--flut)">Команды SportChat</b><br>${
      SLASH_COMMANDS.map((c) => `<span style="font-family:var(--f-mono);color:var(--flut)">${c.cmd}</span> — ${c.desc}`).join('<br>')
    }<br><br>Команды плагинов (например <span style="font-family:var(--f-mono)">/remember</span>) отправляй как обычное сообщение — их исполняет движок.`);
  } },
];

function onSlash(text) {
  const [name] = text.split(/\s+/, 1);
  const cmd = SLASH_COMMANDS.find((c) => c.cmd === name.toLowerCase());
  if (!cmd) return false;
  cmd.run();
  return true;
}

/* ══════════ табло: выбор источника и модели ══════════ */
const MODELS = [
  { v: 'deepseek-flash', label: 'deepseek-flash', hint: 'DeepSeek · быстрый' },
  { v: 'deepseek-v4-pro', label: 'deepseek-v4-pro', hint: 'глубокий анализ' },
  { v: 'default', label: 'по умолчанию', hint: 'модель окружения' },
];
const modelBtn = $('#modelBtn');
const modelMenu = $('#modelMenu');
let modelCache = new Map(); // providerKey -> [{id,name}]

const TIER_LABELS = { light: 'Лёгкая', medium: 'Средняя', powerful: 'Мощная' };
const TIER_HINTS = { light: 'Быстрые вопросы', medium: 'Обычный разбор', powerful: 'Сложный анализ' };
const EFFORT_LABELS = { default: 'Как у модели', off: 'Выключены', low: 'Низкие', medium: 'Средние', high: 'Высокие', max: 'Максимальные' };
if (!Object.hasOwn(TIER_LABELS, S.tier)) S.tier = 'medium';

function openTierMenu() {
  modelMenu.hidden = false;
  modelMenu.innerHTML = `
    <div class="mm-sec">Режим ответа</div>
    ${Object.entries(TIER_LABELS).map(([id, label]) => `
      <button type="button" class="${id === S.tier ? 'active' : ''}" data-tier="${id}" aria-pressed="${id === S.tier}">
        <span>${label}</span><span class="mm-hint">${TIER_HINTS[id]}</span>
      </button>`).join('')}
    ${profile.getUser()?.admin ? '<div class="mm-sec">Администратор</div><button type="button" id="editModelTiers">Настроить три режима <span aria-hidden="true">→</span></button>' : ''}`;
  modelMenu.querySelectorAll('[data-tier]').forEach(button => button.addEventListener('click', () => {
    S.tier = button.dataset.tier;
    localStorage.setItem('sc_tier', S.tier);
    updateTabloModelLabel();
    setModelMenuOpen(false);
    modelBtn.focus();
  }));
  modelMenu.querySelector('#editModelTiers')?.addEventListener('click', openTierSettings);
}

async function openTierSettings() {
  if (!profile.getUser()?.admin) return;
  modelMenu.hidden = false;
  modelMenu.innerHTML = '<div class="mm-loading">Загружаю настройки…</div>';
  try {
    const [data, config] = await Promise.all([api('/providers'), api('/config/model-tiers')]);
    if (modelMenu.hidden) return;
    const sourceOptions = [['config', { label: 'Окружение сервера' }], ...Object.entries(data.providers)];
    modelMenu.innerHTML = `
      <button type="button" id="backToTiers">← Режимы ответа</button>
      <button type="button" id="editProviderKeys">Источники и ключи <span aria-hidden="true">→</span></button>
      <div class="mm-sec">Назначения моделей</div>
      <p class="mm-hintblock">Пользователи видят только названия режимов. Пока режим не настроен, используется общий источник.</p>
      ${Object.entries(TIER_LABELS).map(([mode, label]) => {
        const a = config.assignments[mode];
        return `<form class="mm-tier-form" data-mode="${mode}">
          <strong>${label}</strong>
          <label>Источник<select name="provider">${sourceOptions.map(([key, p]) => `
            <option value="${esc(key)}" ${(a?.provider || data.active?.provider || 'config') === key ? 'selected' : ''}>${esc(p.label)}${key !== 'config' && !p.hasKey ? ' · нет ключа' : ''}</option>`).join('')}</select></label>
          <label>Модель<input name="model" type="text" list="models-${mode}" value="${esc(a?.model || '')}" placeholder="ID модели" required maxlength="200" autocomplete="off"></label>
          <datalist id="models-${mode}"></datalist>
          <label>Рассуждения<select name="effort">${config.efforts.map(id => `<option value="${esc(id)}" ${(a?.effort || 'default') === id ? 'selected' : ''}>${esc(EFFORT_LABELS[id] || id)}</option>`).join('')}</select></label>
          <small class="mm-tier-note"></small>
          <button type="submit" class="mm-tier-save">Сохранить</button>
        </form>`;
      }).join('')}`;
    modelMenu.querySelector('#backToTiers').addEventListener('click', openTierMenu);
    modelMenu.querySelector('#editProviderKeys').addEventListener('click', renderModelMenu);
    for (const form of modelMenu.querySelectorAll('.mm-tier-form')) {
      const provider = form.elements.provider;
      const model = form.elements.model;
      const suggestions = form.querySelector('datalist');
      const note = form.querySelector('small');
      const prov = () => data.providers[provider.value];
      function refreshSuggestions() {
        const p = prov();
        const isDeepSeek = p?.type === 'deepseek' || (provider.value === 'config' && /^api\.deepseek\.com$/i.test(data.env?.baseHost || ''));
        const models = (p?.models || []).map(m => typeof m === 'string' ? m : m.id).filter(Boolean);
        if (isDeepSeek) models.push('deepseek-flash', 'deepseek-v4-pro');
        if (provider.value === 'config' && data.env?.model) models.push(data.env.model);
        suggestions.replaceChildren(...[...new Set(models)].map(id => {
          const option = document.createElement('option');
          option.value = id;
          return option;
        }));
        note.textContent = isDeepSeek
          ? 'DeepSeek: низкие, высокие, максимальные. «Средние» API округляет до высоких.'
          : 'Провайдер и модель определяют, какие уровни поддерживаются.';
      }
      provider.addEventListener('change', () => { model.value = ''; refreshSuggestions(); });
      refreshSuggestions();
      form.addEventListener('submit', async e => {
        e.preventDefault();
        const button = form.querySelector('[type=submit]');
        button.disabled = true;
        try {
          await api('/config/model-tiers/' + form.dataset.mode, { method: 'PUT', body: {
            provider: provider.value, model: model.value.trim(), effort: form.elements.effort.value,
          } });
          toast('Настройки режима сохранены', 'ok');
        } catch (e) { toast(e.message, 'err'); }
        finally { button.disabled = false; }
      });
    }
  } catch (e) {
    if (modelMenu.hidden) return;
    modelMenu.innerHTML = `<button type="button" id="backToTiers">← Режимы ответа</button><div class="mm-loading">${esc(e.message)}</div>`;
    modelMenu.querySelector('#backToTiers').addEventListener('click', openTierMenu);
  }
}


async function renderModelMenu() {
  modelMenu.innerHTML = '<div class="mm-loading">Загружаю источники…</div>';
  modelMenu.hidden = false;
  let data;
  try {
    data = await api('/providers');
  } catch (e) {
    modelMenu.innerHTML = `<div class="mm-loading">${esc(e.message)}</div>`;
    return;
  }
  S.providersData = data;
  if (!data.active.provider) data.active = { provider: 'config', model: '' };
  const act = data.active;

  const provRows = [
    `<button class="mm-prov ${act.provider === 'config' ? 'active' : ''}" data-p="config">
       <span class="mm-dot mm-dot-ok"></span><span>Конфиг workspace</span>
       <span class="mm-hint">${esc(data.env?.baseHost || 'env')} · ${esc(data.env?.model || 'env')}</span>
     </button>`,
    ...Object.entries(data.providers).map(([key, p]) => `
      <button class="mm-prov ${act.provider === key ? 'active' : ''}" data-p="${esc(key)}">
        <span class="mm-dot ${p.hasKey ? 'mm-dot-ok' : 'mm-dot-no'}" title="${p.hasKey ? `ключ ${esc(p.keyHint)}` : 'ключ не задан'}"></span>
        <span>${esc(p.label)}</span>
        <span class="mm-hint">${esc(p.type)}${p.hasKey ? '' : ' · нет ключа'}</span>
        ${p.type === 'custom' ? `<span class="mm-x" data-del="${esc(key)}" title="Удалить источник">×</span>` : ''}
      </button>`),
    `<button class="mm-prov mm-add" data-p="__add"><span>＋ Свой источник (JSON)</span></button>`,
  ].join('');

  let modelsHtml = '';
  if (act.provider === 'config') {
    const env = data.env || {};
    modelsHtml = `
      <div class="mm-hintblock">Шлюз окружения: <b style="color:var(--chalk)">${esc(env.baseHost || '…')}</b>${env.model ? ` · модель: <b style="color:var(--chalk)">${esc(env.model)}</b>` : ''}</div>
      ${MODELS.map((m) => `
        <button data-v="${m.v}" class="${S.model === m.v ? 'active' : ''}">
          <span>${m.label}</span><span class="mm-hint">${m.hint}</span>
        </button>`).join('')}
      <div class="mm-custom">
        <input type="text" placeholder="свой id модели" id="modelCustom">
        <button class="btn-run" id="modelCustomGo">OK</button>
      </div>`;
  } else {
    const prov = data.providers[act.provider];
    if (prov && !prov.hasKey) {
      // без ключа провайдер неработоспособен — сначала вводим ключ
      // (в т.ч. для openrouter: листинг моделей публичный, а запросы — нет)
      modelsHtml = `
        <div class="mm-keyrow">
          <input type="password" id="mmKey" placeholder="API-ключ ${esc(prov.label)}">
          <button class="btn-run" id="mmKeySave">Сохранить</button>
        </div>
        <div class="mm-hintblock">Ключ хранится на сервере (data/providers.json) и не попадает в git.</div>`;
    } else {
      modelsHtml = `
        <div class="mm-searchrow">
          <input type="text" id="mmSearch" placeholder="Поиск модели…">
          <button class="btn-run" id="mmRefresh" title="Обновить список">⟳</button>
        </div>
        <div class="mm-list" id="mmList"><div class="mm-loading">Загружаю модели…</div></div>
        <div class="mm-custom">
          <input type="text" placeholder="или введи id вручную" id="modelCustom">
          <button class="btn-run" id="modelCustomGo">OK</button>
        </div>`;
    }
  }

  modelMenu.innerHTML = `
    <button type="button" id="backToTierSettings">← Настройки режимов</button>
    <div class="mm-sec">Источник по умолчанию</div>
    ${provRows}
    <div class="mm-sec">Модель ${act.provider !== 'config' ? `· ${esc(data.providers[act.provider]?.label || act.provider)}` : ''}</div>
    ${modelsHtml}`;

  modelMenu.querySelector('#backToTierSettings')?.addEventListener('click', openTierSettings);
  wireModelMenu(data);
  if (act.provider !== 'config' && (!data.providers[act.provider] || data.providers[act.provider].hasKey || data.providers[act.provider].type === 'openrouter')) {
    loadProviderModels(act.provider, act.model);
  }
}

async function loadProviderModels(key, selectedId) {
  const list = modelMenu.querySelector('#mmList');
  if (!list) return;
  if (!modelCache.has(key)) {
    try {
      const r = await api(`/providers/${encodeURIComponent(key)}/models`, { method: 'POST' });
      modelCache.set(key, r.models);
    } catch (e) {
      list.innerHTML = `<div class="mm-loading">${esc(e.message)}</div>`;
      return;
    }
  }
  paintModelList(key, selectedId, '');
}

function paintModelList(key, selectedId, query) {
  const list = modelMenu.querySelector('#mmList');
  if (!list) return;
  const all = modelCache.get(key) || [];
  const q = query.trim().toLowerCase();
  const items = q ? all.filter((m) => `${m.id} ${m.name || ''}`.toLowerCase().includes(q)) : all;
  if (!items.length) {
    list.innerHTML = `<div class="mm-loading">${q ? 'Не найдено' : 'Список пуст'}</div>`;
    return;
  }
  list.innerHTML = items.slice(0, 300).map((m) => `
    <button data-v="${esc(m.id)}" class="${m.id === selectedId ? 'active' : ''}">
      <span>${esc(m.id)}</span>${m.name && m.name !== m.id ? `<span class="mm-hint">${esc(m.name).slice(0, 42)}</span>` : ''}
    </button>`).join('');
  list.querySelectorAll('button[data-v]').forEach((b) =>
    b.addEventListener('click', () => selectModel(key, b.dataset.v)));
}

async function wireModelMenu(data) {
  const act = data.active;
  modelMenu.querySelectorAll('.mm-prov').forEach((b) => {
    b.addEventListener('click', async (e) => {
      if (e.target.dataset.del) {
        if (!confirm(`Удалить источник «${e.target.dataset.del}»?`)) return;
        try {
          await api(`/providers/${encodeURIComponent(e.target.dataset.del)}`, { method: 'DELETE' });
          toast('Источник удалён', 'ok');
        } catch (err) { toast(err.message, 'err'); }
        renderModelMenu();
        return;
      }
      const p = b.dataset.p;
      if (p === '__add') return openCustomProviderModal();
      if (p === act.provider) return;
      try {
        await api('/providers-active', { method: 'PUT', body: { provider: p, model: '' } });
        S.activeProvider = p;
        updateTabloModelLabel();
        renderModelMenu();
      } catch (err) { toast(err.message, 'err'); }
    });
  });

  // конфиг-модели (алиасы)
  modelMenu.querySelectorAll('button[data-v]').forEach((b) => {
    if (b.closest('.mm-list')) return;
    b.addEventListener('click', () => selectModel('config', b.dataset.v));
  });

  const customInput = modelMenu.querySelector('#modelCustom');
  modelMenu.querySelector('#modelCustomGo')?.addEventListener('click', () => {
    const v = customInput?.value.trim();
    if (v) selectModel(act.provider, v);
  });
  customInput?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); const v = e.target.value.trim(); if (v) selectModel(act.provider, v); }
  });

  // ключ встроенного источника
  modelMenu.querySelector('#mmKeySave')?.addEventListener('click', async () => {
    const keyVal = modelMenu.querySelector('#mmKey')?.value.trim();
    if (!keyVal) return;
    try {
      await api(`/providers/${encodeURIComponent(act.provider)}`, { method: 'PUT', body: { apiKey: keyVal } });
      toast('Ключ сохранён на сервере', 'ok');
      modelCache.delete(act.provider);
      renderModelMenu();
    } catch (err) { toast(err.message, 'err'); }
  });

  // поиск и обновление списка
  modelMenu.querySelector('#mmSearch')?.addEventListener('input', (e) => paintModelList(act.provider, act.model, e.target.value));
  modelMenu.querySelector('#mmRefresh')?.addEventListener('click', () => {
    modelCache.delete(act.provider);
    loadProviderModels(act.provider, act.model);
  });
}

async function selectModel(provider, model) {
  try {
    await api('/providers-active', { method: 'PUT', body: { provider, model } });
    S.activeProvider = provider;
    S.activeModel = model;
    if (S.providersData) S.providersData.active = { provider, model };
    if (provider === 'config') {
      S.model = model;
      localStorage.setItem('sc_model', model);
    }
    const label = updateTabloModelLabel();
    setModelMenuOpen(false);
    toast('Источник по умолчанию сохранён', 'ok', 2600);
  } catch (e) {
    toast(e.message, 'err');
  }
}

function updateTabloModelLabel() {
  const label = TIER_LABELS[S.tier] || TIER_LABELS.medium;
  modelBtn.textContent = label;
  const sm = $('#sideModel');
  if (sm) sm.textContent = label;
  return label;
}
updateTabloModelLabel();

function setModelMenuOpen(show) {
  modelMenu.hidden = !show;
  modelBtn.setAttribute('aria-expanded', String(show));
}
modelBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  if (modelMenu.hidden) { openTierMenu(); setModelMenuOpen(true); }
  else setModelMenuOpen(false);
});
document.addEventListener('click', (e) => {
  // Menu handlers can replace the clicked button before the event reaches document.
  if (!modelMenu.hidden && !e.composedPath().includes(modelMenu)) setModelMenuOpen(false);
});
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && !modelMenu.hidden) {
    setModelMenuOpen(false);
    modelBtn.focus();
  }
});

/* ══════════ композер и режимы ══════════ */
$('#sendBtn').addEventListener('click', () => chat.send());
$('#stopBtn').addEventListener('click', () => {
  wsApi.send({ t: 'stop' });
  toast('Прерываю…', 'warn', 1800);
});

/* Режим прав и глобальный конфиг управляются в «Настройках движка» (settings.js) */

initChatStart(teamBadge);

/* ══════════ история сессий ══════════ */
const loadSessions = createSessionHistory({
  request: signal => api('/sessions', { signal }),
  replace: rows => $('#sessionList').replaceChildren(...rows.map(renderSession)),
  status(kind, hasRows) {
    const refresh = $('#refreshSessions');
    const note = $('#sessionStatus');
    const previous = note.dataset.kind;
    if (kind === 'loading' && hasRows && previous === 'ready') {
      note.textContent = '';
    } else {
      note.textContent = {
        loading: hasRows ? 'Обновляю историю…' : 'Загружаю историю…',
        ready: '',
        empty: 'Пока пусто. Начни первый разбор.',
        'signed-out': 'Войди, чтобы увидеть свои разборы.',
        timeout: hasRows ? 'История не обновилась вовремя. Показаны последние загруженные разборы.' :
          'История не загрузилась вовремя. Нажми «Обновить историю».',
        error: hasRows ? 'Не удалось обновить. Показаны последние загруженные разборы.' :
          'История временно недоступна. Нажми «Обновить историю».',
      }[kind];
    }
    note.dataset.kind = kind;
    refresh.classList.toggle('is-loading', kind === 'loading');
    $('#sessionList').setAttribute('aria-busy', String(kind === 'loading'));
  },
});

function renderSession(sess) {
  const el = document.createElement('div');
  el.className = `sess-item ${sess.id === S.sessionId ? 'active' : ''}`;
  el.innerHTML = `
    <button type="button" class="sess-open">
      <span class="sess-title">${esc(sess.title)}</span>
      <span class="sess-meta">
        <span>${relTime(sess.updatedAt)}</span>
        ${Object.hasOwn(TIER_LABELS, sess.tier) ? `<span>${TIER_LABELS[sess.tier]}</span>` : ''}
      </span>
    </button>
    <button type="button" class="sess-del" title="Удалить из истории" aria-label="Удалить из истории">${icon('trash')}</button>`;
  el.querySelector('.sess-open').addEventListener('click', () => { void openSession(sess); });
  el.querySelector('.sess-del').addEventListener('click', async () => {
    if (!confirm(`Удалить «${sess.title}» из истории?`)) return;
    try {
      await api(`/sessions/${sess.id}`, { method: 'DELETE' });
      if (S.sessionId === sess.id) newChat();
      loadSessions();
    } catch (err) {
      toast(err.message, 'err');
    }
  });
  return el;
}

const transcriptReader = createTranscriptReader({
  request: (id, signal) => api(`/sessions/${encodeURIComponent(id)}/transcript`, { signal }),
  apply(sess, items) {
    closeAllViews();
    lastViewKey = 'chat';
    syncNav();
    S.sessionId = sess.id;
    if (Object.hasOwn(TIER_LABELS, sess.tier)) { S.tier = sess.tier; updateTabloModelLabel(); }
    chat.clear();
    chat.hideEmpty();
    chat.addDivider(`ИСТОРИЯ ЗАГРУЖЕНА · ${items.length} РЕПЛИК`);
    for (const item of items) {
      if (item.role === 'user') chat.addUserBubble(item.text);
      else chat.addAiReplay(item.text, item.tools || []);
    }
    $('#ucSession').hidden = false;
    $('#ucSession').textContent = `сессия ${sess.id.slice(0, 8)}…`;
    document.body.classList.remove('side-open');
    loadSessions();
    chat.scrollDown(true);
    toast(`Разбор «${sess.title.slice(0, 40)}» открыт`, 'ok');
  },
  onError(error) {
    toast(transcriptErrorText(error), 'err', 6500);
    if ([401, 403, 404].includes(error?.status)) loadSessions();
  },
});

function openSession(sess) {
  if (S.busy) {
    toast('Дождись окончания текущего ответа', 'warn');
    return;
  }
  const revision = navigationRevision;
  const previousSession = S.sessionId;
  return transcriptReader.open(sess, () => !S.busy && navigationRevision === revision && S.sessionId === previousSession);
}

$('#refreshSessions').addEventListener('click', loadSessions);

/* ══════════ новый разбор ══════════ */
function newChat() {
  if (S.busy) { toast('Сначала дождись ответа или нажми «Стоп».', 'warn'); return; }
  transcriptReader.cancel();
  closeAllViews();
  lastViewKey = 'chat';
  syncNav();
  S.sessionId = null;
  S.cost = 0;
  S.tokensIn = 0;
  S.tokensOut = 0;
  S.liveOutTokens = 0;
  S.turnsTotal = 0;
  S.init = null;
  chat.clear();
  rail.clearEpisodes();
  $('#ucSession').hidden = true;
  updateTablo();
  setStatus('ready');
  document.body.classList.remove('side-open');
  loadSessions();
}
$('#newChatBtn').addEventListener('click', newChat);

/* ══════════ хедер / рейл ══════════ */
$$('.tbtn[data-open]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const target = btn.dataset.open;
    if (target === 'settings') settings.openSettings();
    else rail.switchTab(target);
  });
});
$('#railToggle').addEventListener('click', () => document.body.classList.toggle('rail-open'));
$('#sideToggle').addEventListener('click', () => document.body.classList.toggle('side-open'));
// явные кнопки закрытия выдвижных панелей (мобильные)
$('#sideClose')?.addEventListener('click', () => document.body.classList.remove('side-open'));
$('#railClose')?.addEventListener('click', () => document.body.classList.remove('rail-open'));
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') document.body.classList.remove('side-open', 'rail-open');
});

// тап по подложке закрывает выдвижные панели (мобильные)
$('#drawerBackdrop').addEventListener('click', () => {
  document.body.classList.remove('rail-open', 'side-open');
});
// кнопка сайдбара на узких экранах: тап по бренду открывает историю
$('.brand').addEventListener('click', () => {
  if (window.matchMedia('(max-width: 1023px)').matches) {
    document.body.classList.toggle('side-open');
  }
});

/* ══════════ старт ══════════ */
function syncLiveLink() {
  if (location.hash === '#live' && $('#liveCenter').hidden) document.dispatchEvent(new CustomEvent('sc:live'));
}
window.addEventListener('hashchange', syncLiveLink);
syncLiveLink();

(async function boot() {
  try {
    S.meta = await api('/meta');
  } catch { /* ignore */ }

  await profile.ready;
  $('#sbAddress').textContent = location.host;
  if (profile.getUser()?.admin) await Promise.all([rail.loadMcp(), rail.loadSkills(), rail.loadPlugins()]);
  loadSessions();

  // активный источник моделей с сервера
  if (profile.getUser()?.admin) try {
    S.providersData = await api('/providers');
    if (S.providersData.active?.provider && S.providersData.active.provider !== 'config') {
      S.activeProvider = S.providersData.active.provider;
    }
  } catch { /* меню подтянет при открытии */ }
  updateTabloModelLabel();
  updateTablo();
  updateEngineInfo();
  setStatus('ready');

  // автостарт сессии не нужен — ждём первый вопрос
  if (lastViewKey === 'chat' && document.activeElement === document.body && matchMedia('(pointer: fine)').matches) $('#input').focus({ preventScroll: true });
})();

// отладочный доступ
window.SC = { S, get chat() { return chat; }, get rail() { return rail; } };
