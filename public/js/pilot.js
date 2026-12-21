import { $, esc, openModal, toast } from './util.js';
import { api } from './api.js';

export const pilotDays = ['2026-12-26','2026-12-27','2026-12-29','2026-12-30'];
const labels = { arsenal:'Арсенал', liverpool:'Ливерпуль' };
const names = { arsenal:['arsenal','арсенал'], liverpool:['liverpool','ливерпуль'] };
const normalize = value => String(value || '').trim().toLowerCase();
export function pilotMatches(matches, team = null) {
  const aliases = names[team] || Object.values(names).flat();
  return (Array.isArray(matches) ? matches : []).filter(m => m && /^\d{1,15}$/.test(String(m.id)) &&
    [m.home, m.away].some(name => aliases.includes(normalize(name))));
}

export function initPilot({ profile, openMatch, askMatch }) {
  const button = $('#pilotBtn');
  if (!button) return;
  profile.ready.then(async () => {
    if (!profile.getUser()) return;
    try {
      await api('/pilot', { signal:AbortSignal.timeout(6000) });
      button.hidden = false;
    } catch {} // only invited accounts see the experiment
  });
  button.addEventListener('click', () => {
    const body = document.createElement('div');
    body.className = 'pilot-panel';
    body.innerHTML = '<div role="status" data-pilot-state>Загружаю пилот…</div>';
    const modal = openModal({ title:'Моя команда', sub:'Закрытый тест на два тура АПЛ', body });
    void mount(body, modal).catch(() => {
      if (body.isConnected) body.querySelector('[data-pilot-state]').textContent = 'Не удалось открыть пилот. Закрой окно и попробуй снова.';
    });
  });

  async function mount(body, modal) {
    let prefs = await api('/pilot', { signal:AbortSignal.timeout(6000) });
    if (!body.isConnected) return;
    const assistant = prefs.group === 'B';
    body.innerHTML = `
      <div role="status" data-pilot-state></div>
      ${assistant ? `<form class="pilot-controls"><label>Запомнить команду
        <select name="team"><option value="">Не следить</option><option value="arsenal">Арсенал</option><option value="liverpool">Ливерпуль</option></select></label>
        <button type="submit" class="btn-primary notch-sm">Сохранить</button>
        ${prefs.telegramAvailable ? '<label class="pilot-tg"><span><input type="checkbox" name="telegram"> Сообщать в Telegram о подтверждённых изменениях</span></label>' : ''}
      </form><p class="pilot-note">Выбор сохраняется в аккаунте. ${prefs.telegramAvailable
        ? 'Для доставки привяжи Telegram через колокольчик. Сообщение придёт только при подтверждённом изменении.'
        : 'Telegram для этого пилота пока не подключён.'}</p>`
      : '<p class="pilot-note">Короткие карточки матчей «Арсенала» и «Ливерпуля».</p>'}
      <label class="pilot-date">День матча
        <select data-pilot-day>${pilotDays.map(day => `<option value="${day}">${day.slice(8)} декабря</option>`).join('')}</select>
      </label>
      <div data-pilot-matches aria-live="polite"></div>
      ${prefs.canPublish ? `<details class="pilot-admin"><summary>Опубликовать подтверждённое обновление</summary>
        <form data-pilot-admin>
          <label>Команда<select name="team" required><option value="arsenal">Арсенал</option><option value="liverpool">Ливерпуль</option></select></label>
          <label>Матч<input name="match" required maxlength="120" placeholder="Халл — Ливерпуль"></label>
          <label>ID матча SStats<input name="matchId" required inputmode="numeric" pattern="[0-9]{1,15}"></label>
          <label>Начало матча по Москве<input name="starts" type="datetime-local" required></label>
          <label>Что изменилось<textarea name="fact" required maxlength="350" rows="2"></textarea></label>
          <label>Почему важно<textarea name="why" required maxlength="650" rows="3"></textarea></label>
          <label>Ссылка на АПЛ или клуб<input name="source" type="url" required maxlength="420"></label>
          <label><span><input name="verified" type="checkbox" required> Проверил изменение по официальному источнику</span></label>
          <button type="submit" class="btn-primary notch-sm">Поставить в очередь Telegram</button>
          <p role="status" data-pilot-admin-status></p>
        </form></details>` : ''}`;
    const state = body.querySelector('[data-pilot-state]');
    const day = body.querySelector('[data-pilot-day]');
    const list = body.querySelector('[data-pilot-matches]');
    const form = body.querySelector('.pilot-controls');
    const adminForm = body.querySelector('[data-pilot-admin]');
    adminForm?.addEventListener('submit', async event => {
      event.preventDefault();
      const submit = adminForm.querySelector('button');
      if (submit.disabled) return;
      const status = adminForm.querySelector('[data-pilot-admin-status]');
      const fields = Object.fromEntries(new FormData(adminForm));
      submit.disabled = true;
      status.textContent = 'Ставлю в очередь…';
      try {
        const queued = await api('/pilot/update', { method:'POST', body:{
          ...fields, verified:fields.verified === 'on', changed:true,
          starts:Date.parse(fields.starts + '+03:00'),
        }, signal:AbortSignal.timeout(6000) });
        status.textContent = queued.queued ? 'Добавлено в очередь: ' + queued.queued + '. Это ещё не подтверждение доставки.' :
          'Новых получателей нет. Проверь подписки или было ли сообщение по этому матчу.';
        if (queued.queued) adminForm.reset();
      } catch (e) { status.textContent = e.message || 'Не удалось сохранить обновление.'; }
      finally { submit.disabled = false; }
    });
    if (form) {
      form.elements.team.value = prefs.team || '';
      const tg = form.elements.telegram;
      if (tg) {
        tg.checked = prefs.telegramEnabled;
        tg.disabled = !prefs.team;
        form.elements.team.addEventListener('change', () => {
          tg.disabled = !form.elements.team.value;
          if (tg.disabled) tg.checked = false;
        });
      }
    }
    let ticket;
    let current = [];
    let demo = false;
    async function read() {
      ticket?.abort();
      const request = new AbortController();
      ticket = request;
      const date = day.value;
      current = [];
      list.textContent = 'Загружаю матчи…';
      try {
        const response = await api('/feed?date=' + encodeURIComponent(date), {
          signal:AbortSignal.any([request.signal, AbortSignal.timeout(22_000)]),
        });
        if (!body.isConnected || ticket !== request) return;
        current = pilotMatches(response.matches, prefs.team);
        demo = response.demo === true;
        const dataNote = demo ? '<p class="pilot-note">Демо-данные. Это не реальные составы или расписание.</p>' : '';
        const empty = 'Нет карточек по выбранной команде на эту дату. Проверь другой день.';
        list.innerHTML = dataNote + (current.length ? current.map(m => `
          <article class="pilot-card"><b>${esc(m.home)} — ${esc(m.away)}</b>
          <small>${esc(m.league || 'Футбол')}${m.time ? ' · ' + esc(m.time) + ' МСК' : ''}</small>
          ${demo ? '' : `<div class="pilot-actions"><button type="button" class="btn-ghost-sm" data-pilot-open="${esc(m.id)}">Открыть матч</button>
          ${assistant ? `<button type="button" class="btn-ghost-sm" data-pilot-ask="${esc(m.id)}">Почему?</button>` : ''}</div>`}
          </article>`).join('') : '<p class="pilot-note">' + empty + '</p>');
      } catch {
        if (body.isConnected && ticket === request) {
          list.innerHTML = '<p>Матчи временно недоступны.</p><button type="button" class="btn-ghost-sm" data-pilot-retry>Повторить</button>';
        }
      }
    }
    form?.addEventListener('submit', async event => {
      event.preventDefault();
      const save = form.querySelector('button');
      if (save.disabled) return;
      save.disabled = true;
      state.textContent = 'Сохраняю…';
      try {
        prefs = await api('/pilot', { method:'PUT', body:{
          team:form.elements.team.value || null, telegram:form.elements.telegram?.checked === true,
        }, signal:AbortSignal.timeout(6000) });
        state.textContent = prefs.team ? 'Запомнил: ' + labels[prefs.team] + '.' : 'Команда больше не сохранена.';
        if (body.isConnected) void read();
      } catch { state.textContent = 'Не удалось сохранить выбор. Попробуй ещё раз.'; }
      finally { save.disabled = false; if (body.isConnected && document.activeElement === document.body) save.focus(); }
    });
    day.addEventListener('change', read);
    list.addEventListener('click', e => {
      const btn = e.target.closest('button');
      if (!btn) return;
      if ('pilotRetry' in btn.dataset) { void read(); return; }
      const m = current.find(x => String(x.id) === (btn.dataset.pilotOpen || btn.dataset.pilotAsk));
      if (!m) return;
      if (btn.dataset.pilotAsk && assistant && !demo) {
        const input = $('#input');
        if (input?.value.trim()) return toast('Сначала сохрани или отправь черновик в чате.', 'warn');
        modal.close();
        askMatch(m, day.value);
      } else if (btn.dataset.pilotOpen) {
        modal.close();
        openMatch('/?match=' + String(m.id) + '&date=' + day.value);
      }
    });
    await read();
  }
}
