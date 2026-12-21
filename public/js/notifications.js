import { $, esc, openModal } from './util.js';
import { api } from './api.js';

const focusFallback = {
  read:['feed'], pair:['open-telegram'], 'open-telegram':['telegram', 'pair'], check:['telegram', 'pair'], disconnect:['pair'],
};

function focusKey(body, element = document.activeElement) {
  return body.contains(element) ? element.dataset?.alertFocus : null;
}

export function notificationFocusTarget(controls, key) {
  if (!key) return null;
  for (const candidate of [key, ...(focusFallback[key] || []), 'heading']) {
    const target = controls.find(el => el.dataset.alertFocus === candidate && !el.disabled);
    if (target) return target;
  }
  return null;
}

function restoreFocus(body, key) {
  if (key) notificationFocusTarget([...body.querySelectorAll('[data-alert-focus]')], key)?.focus();
}

export function pendingTelegramLink(telegram, link) {
  return telegram?.available && telegram.pending && !telegram.connected && typeof link === 'string' &&
    /^https:\/\/t\.me\/[A-Za-z0-9_]{5,32}\?start=[A-Za-z0-9_-]{32}$/.test(link) ? link : null;
}

export function createNotificationRead(request, { received, failed }) {
  let pending;
  let controller;
  return {
    invalidate() {
      const previous = controller;
      controller = null;
      pending = null;
      previous?.abort();
    },
    load() {
      if (pending) return pending;
      const ticket = new AbortController();
      controller = ticket;
      pending = Promise.resolve().then(() => request(ticket.signal)).then(data => {
        if (controller === ticket) received(data);
      }).catch(error => {
        if (controller !== ticket) return;
        failed(error);
        throw error;
      }).finally(() => {
        if (controller === ticket) {
          pending = null;
          controller = null;
        }
      });
      return pending;
    },
  };
}

export function initNotifications({ profile, openMatch }) {
  const button = $('#notificationsBtn');
  const badge = $('#notificationsBadge');
  if (!button || !badge) return;
  let active = null;
  let state = null;
  let busy = false;

  function count() {
    const n = state?.items?.filter(item => !item.read).length || 0;
    badge.hidden = n === 0;
    badge.textContent = n > 99 ? '99+' : String(n);
    button.setAttribute('aria-label', n ? 'Оповещения, непрочитанных: ' + n : 'Оповещения');
  }

  const reader = createNotificationRead(signal => api('/notifications', {
    signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
  }), {
    received(updated) {
      if (!Array.isArray(updated?.items) || !updated.telegram || !updated.prefs) throw new TypeError('Invalid notification response');
      const opened = active?.body.isConnected;
      const paired = opened && state?.telegram?.pending && updated.telegram.connected;
      const linkEnded = opened && active.link && !pendingTelegramLink(updated.telegram, active.link);
      const expired = linkEnded && updated.telegram.available && !updated.telegram.connected;
      if (linkEnded) active.link = null;
      const previousItems = state?.items?.map(x => x.id + x.read).join(',');
      const newItems = updated.items.map(x => x.id + x.read).join(',');
      state = updated;
      count();
      if (!opened) return;
      setLoadNote('');
      if (!busy && (!active.loaded || paired || linkEnded || (!active.dirty && previousItems !== newItems &&
          !active.content.contains(document.activeElement)))) draw();
      if (paired && !busy) announce('Telegram подключён. Включи доставку, если хочешь получать сообщения.');
      if (expired && !busy) announce('Ссылка больше не действует. Создай новую.');
    },
    failed(error) {
      const denied = [401, 403].includes(error?.status);
      if (denied) { state = null; count(); }
      if (!active?.body.isConnected) return;
      if (denied) {
        active.content.replaceChildren();
        active.loaded = false;
        active.dirty = false;
        setLoadNote('Нет доступа к оповещениям. Войди снова.');
      } else {
        setLoadNote(active.loaded ? 'Не удалось обновить. Показаны последние загруженные оповещения.' :
          'Не удалось загрузить оповещения. Нажми «Обновить ленту».');
      }
    },
  });
  const load = () => reader.load();
  const reload = () => { reader.invalidate(); return reader.load(); };

  function setLoadNote(text) {
    if (active && active.loadNote.textContent !== text) active.loadNote.textContent = text;
  }

  function announce(text, error = false) {
    const msg = active?.message;
    if (!msg) return;
    msg.textContent = text;
    msg.classList.toggle('alert-error', error);
  }
  const time = new Intl.DateTimeFormat('ru-RU', { timeZone:'Europe/Moscow', day:'numeric', month:'short', hour:'2-digit', minute:'2-digit' });
  function draw(key) {
    if (!active?.body.isConnected || !state) return;
    const { body, content, link } = active;
    if (key === undefined) key = focusKey(body);
    const { telegram, items } = state;
    const before = body.querySelector('form');
    const prefs = active.dirty && before ? {
      signal: before.elements.signal.checked, forecast: before.elements.forecast.checked,
      telegram: telegram.connected && (before.elements.telegram?.checked ?? state.prefs.telegram),
    } : state.prefs;
    const hasUnread = items.some(x => !x.read);
    const validLink = pendingTelegramLink(telegram, link);
    const box = (k, title, description, disabled = false) =>
      '<label class="alert-option"><input type="checkbox" name="' + k + '" data-alert-focus="' + k + '"' + (prefs[k] ? ' checked' : '') + (disabled ? ' disabled' : '') + '><span><b>' + title + '</b><small>' + description + '</small></span></label>';
    content.innerHTML =
      '<section class="alert-section" aria-label="Лента"><div class="alert-head"><h3 tabindex="-1" data-alert-focus="feed">Лента</h3>' +
      (hasUnread ? '<button type="button" class="btn-ghost-sm" data-alert-action="read" data-alert-focus="read">Отметить прочитанным</button>' : '') + '</div>' +
      (items.length ? '<ul class="alert-list">' + items.map(item =>
        '<li class="alert-entry' + (!item.read ? ' alert-new' : '') + '"><span class="alert-kind">' +
        (item.kind === 'signal' ? '⚡ Сигнал · +' + esc(item.value) + '% по модели' : '📊 Прогноз') +
        '</span><b>' + esc(item.match) + '</b><span>' + esc(item.pick) + ' · коэф. ' + esc(item.odds) + ' · вероятность ' + esc(item.p) +
        '%</span><small>' + esc(time.format(item.starts)) + ' МСК' + (item.league ? ' · ' + esc(item.league) : '') +
        '</small><button type="button" class="btn-ghost-sm" data-alert-match="' + esc(item.id) + '" data-alert-focus="match-' + esc(item.id) + '">Открыть матч</button></li>').join('') + '</ul>'
        : '<p class="alert-empty">Пока ничего нового. Здесь будут свежие прогнозы по реальным матчам, если они пройдут фильтр.</p>') + '</section>' +
      '<form class="alert-section alert-settings"><h3 tabindex="-1" data-alert-focus="heading">Что присылать</h3>' +
      box('signal','Сильные сигналы','От +5% расчётного преимущества. Исключаем слабые данные и слишком крайние оценки.') +
      box('forecast','Уверенные прогнозы','Вероятность по модели от 65%, уверенность от 68 из 100.') +
      '<p class="alert-note">Не больше трёх оповещений в день и одного на матч. Это оценки, а не гарантии.</p>' +
      '<h3>Telegram</h3><div class="alert-tg">' +
      (telegram.available ? telegram.connected
        ? '<p>Подключён' + (telegram.label ? ': ' + esc(telegram.label) : '') + '.</p>' +
          (telegram.status && telegram.status !== 'pending' ? '<p>Последняя отправка не подтверждена. Проверь, не заблокирован ли бот.</p>' : '') +
          box('telegram','Дублировать в Telegram','Только личные сообщения бота.') +
          '<div class="alert-buttons"><button type="button" class="btn-ghost-sm" data-alert-action="test" data-alert-focus="test">Тестовое сообщение</button><button type="button" class="btn-ghost-sm" data-alert-action="disconnect" data-alert-focus="disconnect">Отключить</button></div>'
        : '<p>Открой личный чат с ботом и нажми «Запустить». Ссылка действует 10 минут.</p>' +
          (validLink ? '<div class="alert-buttons"><a class="btn-ghost-sm" data-alert-focus="open-telegram" href="' + esc(link) + '" target="_blank" rel="noopener noreferrer">Открыть Telegram ↗</a><button type="button" class="btn-ghost-sm" data-alert-action="check" data-alert-focus="check">Проверить подключение</button></div>'
            : '<button type="button" class="btn-ghost-sm" data-alert-action="pair" data-alert-focus="pair">Подключить Telegram</button>')
        : '<p>Telegram пока не настроен на сервере. Лента на сайте доступна.</p>') +
      '</div><button type="submit" class="btn-primary notch-sm" data-alert-focus="save">Сохранить настройки</button></form>';
    active.loaded = true;
    restoreFocus(body, key);
  }

  async function task(work, success) {
    if (busy) return;
    busy = true;
    const modal = active;
    let failure = null;
    announce('');
    const key = modal && focusKey(modal.body);
    const controls = [...(modal?.body.querySelectorAll('button, input') || [])];
    for (const el of controls) el.disabled = true;
    try { await work(); }
    catch (e) { failure = e.message || 'Не удалось выполнить действие.'; }
    finally {
      busy = false;
      for (const el of controls) el.disabled = false;
      if (active === modal && modal?.body.isConnected) {
        // Disabled controls can lose focus. Restore only if the user hasn't
        // moved to another control while waiting (e.g. the close button).
        const lost = document.activeElement === document.body;
        if (!failure) draw(lost ? key : undefined);
        else if (lost) restoreFocus(modal.body, key);
        announce(failure || (typeof success === 'function' ? success() : success || ''), !!failure);
      }
    }
  }

  async function show() {
    await profile.ready;
    if (!profile.getUser()) return profile.open();
    const body = document.createElement('div');
    body.className = 'alert-dialog';
    const content = document.createElement('div');
    content.className = 'alert-content';
    const tools = document.createElement('div');
    tools.className = 'alert-head';
    const loadNote = document.createElement('p');
    loadNote.className = 'alert-note';
    loadNote.setAttribute('role', 'status');
    loadNote.textContent = 'Загружаю оповещения…';
    const refresh = document.createElement('button');
    refresh.type = 'button';
    refresh.className = 'btn-ghost-sm';
    refresh.textContent = 'Обновить ленту';
    tools.append(loadNote, refresh);
    const message = document.createElement('p');
    message.setAttribute('data-alert-message', '');
    message.setAttribute('role', 'status');
    message.setAttribute('aria-atomic', 'true');
    body.append(tools, content, message);
    const modal = openModal({ title:'Оповещения', sub:'Сигналы, прогнозы и Telegram', body });
    active = { body, content, message, loadNote, link:null, dirty:false, loaded:false };
    const shown = active;
    refresh.addEventListener('click', async () => {
      if (busy || refresh.getAttribute('aria-disabled') === 'true') return;
      refresh.setAttribute('aria-disabled', 'true');
      setLoadNote('Обновляю оповещения…');
      try {
        await load();
        if (active === shown && body.isConnected && !busy) draw();
      } catch { /* The load note already shows the failure. */ }
      finally { refresh.removeAttribute('aria-disabled'); }
    });
    body.addEventListener('change', () => { shown.dirty = true; });
    body.addEventListener('submit', event => {
      event.preventDefault();
      const f = new FormData(event.target);
      void task(async () => {
        reader.invalidate();
        state = await api('/notifications/preferences', { method:'PUT', body:{
          signal:f.has('signal'), forecast:f.has('forecast'), telegram:f.has('telegram'),
        } });
        shown.dirty = false;
        count();
      }, 'Настройки сохранены.');
    });
    body.addEventListener('click', event => {
      const match = event.target.closest('[data-alert-match]');
      if (match) {
        const item = state?.items.find(i => i.id === match.dataset.alertMatch);
        if (!item) return;
        void api('/notifications/read', { method:'POST', body:{ ids:[item.id] } }).then(reload).catch(() => {});
        modal.close();
        openMatch(item.href);
        return;
      }
      const action = event.target.closest('[data-alert-action]')?.dataset.alertAction;
      if (action === 'read') void task(async () => {
        await api('/notifications/read', { method:'POST', body:{ ids:state.items.filter(x => !x.read).map(x => x.id) } }); await reload();
      }, 'Оповещения отмечены прочитанными.');
      if (action === 'pair') void task(async () => {
        reader.invalidate();
        shown.link = (await api('/notifications/telegram/pair', { method:'POST' })).link;
        await reload();
      });
      if (action === 'check') void task(reload, () => {
        if (state.telegram.connected) return 'Telegram подключён. Включи доставку в настройках.';
        if (!state.telegram.available) return 'Telegram пока недоступен.';
        return shown.link ? 'Связь ещё не подтверждена. Нажми «Запустить» у бота.' : 'Ссылка больше не действует. Создай новую.';
      });
      if (action === 'test') void task(async () => { await api('/notifications/telegram/test', { method:'POST' }); await reload(); }, 'Тест отправлен.');
      if (action === 'disconnect') void task(async () => {
        reader.invalidate();
        shown.link = null; state = await api('/notifications/telegram', { method:'DELETE' }); count();
      }, 'Telegram отключён.');
    });
    await load().catch(() => {});
  }

  button.addEventListener('click', show);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && !busy && profile.getUser()) void load().catch(() => {});
  });
  setInterval(() => {
    if (!profile.getUser() || document.visibilityState !== 'visible' || busy) return;
    if (active?.body.isConnected && state?.telegram.pending) void load().catch(() => {});
  }, 4000);
  setInterval(() => {
    if (document.visibilityState === 'visible' && !busy && profile.getUser()) void load().catch(() => {});
  }, 30_000);
  profile.ready.then(() => { if (profile.getUser()) void load().catch(() => {}); });
}
