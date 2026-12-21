import { api } from './api.js';
import { esc, openModal } from './util.js';

export function inviteFromHash(hash) {
  return /^#invite=([A-Za-z0-9_-]{43})$/.exec(hash)?.[1] || null;
}

export function inviteURL(origin, token) {
  return new URL('/#invite=' + encodeURIComponent(token), origin).href;
}

const labelFor = {
  active:'Действует', expired:'Истекла', revoked:'Отозвана', used:'Использована',
  reserved:'Регистрация начата',
};
const date = new Intl.DateTimeFormat('ru-RU', { dateStyle:'short', timeStyle:'short' });

export function openBetaInvites() {
  const body = document.createElement('div');
  body.className = 'invite-panel';
  body.innerHTML = `
    <p class="pilot-note">Одна ссылка создаёт один аккаунт. Скопируй её сразу: после закрытия окна можно только отозвать ссылку и создать новую.</p>
    <form class="invite-create">
      <label>Подпись для себя <input name="label" maxlength="80" placeholder="Например, тестер A01"></label>
      <label>Срок <select name="days"><option value="1">1 день</option><option value="3">3 дня</option><option value="7" selected>7 дней</option><option value="14">14 дней</option></select></label>
      <button type="submit" class="btn-primary notch-sm">Создать ссылку</button>
    </form>
    <section class="invite-new" hidden>
      <label>Ссылка для тестировщика <input readonly type="text"></label>
      <button type="button" class="btn-ghost-sm" data-invite-copy>Скопировать</button>
    </section>
    <p class="invite-status" role="status"></p><div class="invite-list"></div>`;
  openModal({ title:'Приглашения в бету', body });
  const form = body.querySelector('form');
  const status = body.querySelector('[role="status"]');
  const list = body.querySelector('.invite-list');
  const output = body.querySelector('.invite-new');
  const linkField = output.querySelector('input');
  async function refresh() {
    try {
      const { invites } = await api('/admin/beta-invites', { signal:AbortSignal.timeout(6000) });
      if (!body.isConnected) return;
      list.innerHTML = invites.length ? invites.map(invite => `
        <div class="invite-row"><div><b>${esc(invite.label || 'Без подписи')}</b>
          <small>${esc(labelFor[invite.status] || '')} · до ${esc(date.format(invite.expiresAt))}</small>
          ${invite.userId ? '<small>ID участника: ' + esc(invite.userId) + '</small>' : ''}</div>
          ${invite.status === 'active' ? `<button type="button" class="btn-ghost-sm" data-invite-revoke="${esc(invite.id)}">Отозвать</button>` : ''}
        </div>`).join('') : '<p class="pilot-note">Приглашений пока нет.</p>';
    } catch { if (body.isConnected) list.textContent = 'Не удалось обновить список приглашений.'; }
  }
  let newestId;
  form.addEventListener('submit', async e => {
    e.preventDefault();
    const create = form.querySelector('button');
    if (create.disabled) return;
    create.disabled = true;
    try {
      const data = await api('/admin/beta-invites', { method:'POST',
        body:{ label:form.elements.label.value, days:Number(form.elements.days.value) },
        signal:AbortSignal.timeout(6000),
      });
      if (!body.isConnected) return;
      newestId = data.invite.id;
      linkField.value = inviteURL(location.origin, data.token);
      output.hidden = false;
      status.textContent = 'Ссылка создана. Скопируй её и отправь тестировщику.';
      await refresh();
    } catch (error) {
      status.textContent = error.message || 'Не удалось создать ссылку. Проверь список.';
    } finally { create.disabled = false; }
  });
  output.querySelector('button').addEventListener('click', async () => {
    if (!linkField.value) return;
    try {
      await navigator.clipboard.writeText(linkField.value);
      status.textContent = 'Ссылка скопирована.';
    } catch {
      linkField.focus();
      linkField.select();
      status.textContent = 'Скопируй выделенную ссылку вручную.';
    }
  });
  list.addEventListener('click', async event => {
    const btn = event.target.closest('[data-invite-revoke]');
    if (!btn || btn.disabled || !confirm('Отозвать ссылку? По ней больше нельзя будет зарегистрироваться.')) return;
    btn.disabled = true;
    const id = btn.dataset.inviteRevoke;
    try {
      await api('/admin/beta-invites/' + encodeURIComponent(id), { method:'DELETE', signal:AbortSignal.timeout(6000) });
      if (id === newestId) { output.hidden = true; linkField.value = ''; newestId = null; }
      status.textContent = 'Ссылка отозвана.';
      await refresh();
    } catch (error) { status.textContent = error.message || 'Не удалось отозвать ссылку.'; await refresh(); }
    finally { btn.disabled = false; }
  });
  void refresh();
}
