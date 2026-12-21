/* Профиль пользователя: вход по email/телефону, карточка профиля.
 * Основа для Фаз B–G плана профилей; Telegram-вход подключается позже
 * (см. инструкцию в server/auth.js и PLAN-PROFILE.md). */

import { $, esc, toast, openModal } from './util.js';
import { api } from './api.js';
import { selectStorageAccount } from './account-storage.js';
import { inviteFromHash, openBetaInvites } from './beta-invites.js';

export function createProfile() {
  let user = null;
  const linkInvite = inviteFromHash(location.hash);
  if (linkInvite) history.replaceState(history.state, '', location.pathname + location.search);
  localStorage.removeItem('sc_authToken');

  function initials(name) {
    return String(name || '?').trim().slice(0, 1).toUpperCase();
  }

  /* ── кнопка в табло ── */
  function renderHeaderBtn() {
    const btn = $('#profileBtn');
    if (!btn) return;
    if (user) {
      btn.innerHTML = `<span class="profile-ava" style="background:${avaGradient(user.avatarColor)}">${esc(initials(user.name))}</span>`;
      btn.title = `Профиль: ${user.name}`;
    } else {
      btn.innerHTML = '<span class="profile-ava profile-ava-empty">?</span>';
      btn.title = 'Войти в профиль';
    }
  }

  function avaGradient(color) {
    const map = {
      a: 'linear-gradient(160deg, #ffb454, #e8912b)',
      b: 'linear-gradient(160deg, #46d39a, #2ea87a)',
      c: 'linear-gradient(160deg, #7fb5ff, #4f86d8)',
      d: 'linear-gradient(160deg, #c792ff, #8b46d3)',
    };
    return map[color] || map.a;
  }

  /* ── модалка входа/регистрации ── */
  function openAuthModal(registrationLink = null) {
    const body = document.createElement('div');
    body.innerHTML = `
      <div class="auth-seg" role="tablist">
        <button data-m="login" class="active">Вход</button>
        <button data-m="register">Регистрация</button>
      </div>
      <div class="field">
        <label for="authLogin">Email или телефон</label>
        <input type="text" id="authLogin" autocomplete="username" placeholder="you@example.com · +79991234567">
      </div>
      <div class="field">
        <label for="authPass">Пароль</label>
        <input type="password" id="authPass" autocomplete="current-password" placeholder="Минимум 6 символов">
      </div>
      <div class="field" id="authNameField" hidden>
        <label for="authName">Имя</label>
        <input type="text" id="authName" placeholder="Как отображать в профиле">
      </div>
      <div class="field" id="authInviteField" hidden>
        <label for="authInvite">Код приглашения</label>
        <input id="authInvite" type="password" maxlength="200" autocomplete="off" placeholder="Код от организатора беты">
      </div>
      <button class="btn-primary notch-sm auth-submit" id="authSubmit">Войти</button>
      <div class="form-error" id="authErr" role="alert"></div>
      <div class="hint auth-hint" id="authHint"></div>`;

    let mode = registrationLink ? 'register' : 'login';
    let inviteRequired = !!registrationLink;
    let unique = !!registrationLink;
    let badLink = false;
    openModal({ title:registrationLink ? 'Приглашение в закрытую бету' : 'Вход и регистрация', body });
    const err = body.querySelector('#authErr');
    const loginInput = body.querySelector('#authLogin');
    const nameField = body.querySelector('#authNameField');
    const submitBtn = body.querySelector('#authSubmit');
    const pass = body.querySelector('#authPass');
    const inviteField = body.querySelector('#authInviteField');
    const inviteInput = body.querySelector('#authInvite');
    const hint = body.querySelector('#authHint');
    const renderMode = () => {
      nameField.hidden = mode !== 'register';
      inviteField.hidden = !(inviteRequired && !unique && mode === 'register');
      body.querySelectorAll('.auth-seg button').forEach(b => b.classList.toggle('active', b.dataset.m === mode));
      pass.autocomplete = mode === 'register' ? 'new-password' : 'current-password';
      hint.textContent = mode === 'register' && unique
        ? (badLink ? 'Ссылка больше не действует. Попроси новую у организатора.' :
          registrationLink ? 'Заполни данные, чтобы создать аккаунт.' : 'Открой одноразовую ссылку от организатора.')
        : inviteRequired ? 'Новые аккаунты в бете создаются по приглашению.' : '';
      submitBtn.textContent = mode === 'register' ? 'Создать аккаунт' : 'Войти';
    };
    renderMode();
    void api('/auth/registration').then(async meta => {
      inviteRequired = !!meta.inviteRequired;
      unique = !!meta.uniqueInvites;
      renderMode();
      if (!unique || !registrationLink) return;
      try { await api('/auth/invitation/check', { method:'POST', body:{ invite:registrationLink }, signal:AbortSignal.timeout(6000) }); }
      catch (error) { if (error.status === 403) { badLink = true; if (body.isConnected) renderMode(); } }
    }).catch(() => {});


    body.querySelectorAll('.auth-seg button').forEach((b) => {
      b.addEventListener('click', () => {
        mode = b.dataset.m;
        body.querySelectorAll('.auth-seg button').forEach((x) => x.classList.toggle('active', x === b));
        err.classList.remove('show');
        renderMode();
      });
    });

    const submit = async () => {
      if (submitBtn.disabled) return;
      if (mode === 'register' && unique && (!registrationLink || badLink)) {
        err.textContent = badLink ? 'Попроси новую ссылку у организатора.' : 'Для регистрации нужна одноразовая ссылка.';
        err.classList.add('show');
        return;
      }
      err.classList.remove('show');
      const busy = submitBtn.textContent;
      submitBtn.disabled = true;
      submitBtn.textContent = mode === 'register' ? 'Создаю…' : 'Вхожу…';
      try {
        const loginVal = loginInput.value.trim();
        const type = loginVal.includes('@') ? 'email' : 'phone';
        const payload = mode === 'register'
          ? { type, login: loginVal, password: body.querySelector('#authPass').value, name: body.querySelector('#authName').value, ...(inviteRequired && { invite: registrationLink || inviteInput.value }) }
          : { login: loginVal, password: body.querySelector('#authPass').value };
        await api(`/auth/${mode}`, { method: 'POST', body: payload });
        location.reload();
      } catch (e) {
        err.textContent = e.message;
        err.classList.add('show');
        submitBtn.disabled = false;
        submitBtn.textContent = busy;
      }
    };
    submitBtn.addEventListener('click', submit);
    body.addEventListener('keydown', (e) => { if (e.target.matches('input') && e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) submit(); });
    // клавиатура под ввод: «+» → телефонная, иначе — с @
    loginInput.addEventListener('input', () => {
      loginInput.inputMode = loginInput.value.startsWith('+') ? 'tel' : 'email';
    });
    setTimeout(() => loginInput.focus(), 100);
  }

  /* ── модалка профиля ── */
  async function openProfileModal() {
    const body = document.createElement('div');
    body.innerHTML = '<div class="mm-loading">Загружаю профиль…</div>';
    let signalsStats = null;
    try {
      signalsStats = (await api('/signals')).stats;
    } catch { /* статистика не критична */ }

    const created = user.createdAt ? new Date(user.createdAt).toLocaleDateString('ru-RU') : '—';
    const acc = signalsStats?.accuracy;
    const footSave = document.createElement('button');
    footSave.className = 'btn-primary notch-sm';
    footSave.textContent = 'Сохранить имя';
    const footLogout = document.createElement('button');
    footLogout.className = 'btn-danger';
    footLogout.textContent = 'Выйти';
    const modal = openModal({ title: 'Профиль', foot: [footLogout, footSave], body });

    body.innerHTML = `
      <div class="profile-card notch">
        <span class="profile-ava profile-ava-big" style="background:${avaGradient(user.avatarColor)}">${esc(initials(user.name))}</span>
        <div class="profile-id">
          <b>${esc(user.name)}</b>
          <span class="mm-hint">${user.provider === 'phone' ? '📱' : '✉'} ${esc(user.login)}</span>
        </div>
        ${user.premium ? '<span class="st st-ok">PREMIUM</span>' : ''}
      </div>
      <div class="profile-stats">
        <div class="cap-card notch"><span class="cap-k">Сигналов</span><span class="cap-v">${signalsStats?.total ?? 0}</span></div>
        <div class="cap-card notch"><span class="cap-k">Завершено</span><span class="cap-v">${signalsStats?.settled ?? 0}</span></div>
        <div class="cap-card notch"><span class="cap-k">Точность</span><span class="cap-v">${acc != null ? acc + '%' : '—'}</span></div>
      </div>
      <div class="field">
        <label for="authName">Имя</label>
        <input type="text" id="profName" value="${esc(user.name)}">
      </div>
      <div class="field">
        <label>С нами с</label>
        <div class="hint">${created}</div>
      </div>
      ${user.admin ? '<button type="button" class="btn-ghost-sm" data-beta-invites hidden>Приглашения в бету</button>' : ''}
      <div class="hint">Вход через Telegram — скоро (кнопка появится в окне входа).</div>`;
    const invitationAdmin = body.querySelector('[data-beta-invites]');
    if (invitationAdmin) {
      void api('/auth/registration').then(meta => { invitationAdmin.hidden = !meta.uniqueInvites; }).catch(() => {});
      invitationAdmin.addEventListener('click', () => { modal.close(); openBetaInvites(); });
    }

    footSave.addEventListener('click', async () => {
      try {
        const j = await api('/auth/me', { method: 'PATCH', body: { name: body.querySelector('#profName').value } });
        user = j.user;
        renderHeaderBtn();
        modal.close();
        openProfileModal();
      } catch (e) { toast(e.message, 'err'); }
    });
    footLogout.addEventListener('click', async () => {
      try {
        await api('/auth/logout', { method: 'POST' });
        location.reload();
      } catch (e) { toast(e.message, 'err'); }
    });
  }

  async function boot() {
    try {
      const j = await api('/auth/me');
      user = j.user;
    } catch { user = null; }
    selectStorageAccount(user?.id);
    renderHeaderBtn();
  }

  const ready = boot();
  if (linkInvite) ready.then(() => {
    if (user) toast('Ты уже в аккаунте. Чтобы создать другой, выйди и снова открой полученную ссылку.', 'info', 6500);
    else openAuthModal(linkInvite);
  });

  $('#profileBtn')?.addEventListener('click', async () => {
    await ready; // boot мог ещё не проверить токен — ждём, иначе гонка
    user ? openProfileModal() : openAuthModal(linkInvite);
  });

  renderHeaderBtn();

  return { ready, getUser: () => user, open: async () => { await ready; user ? openProfileModal() : openAuthModal(linkInvite); } };
}
