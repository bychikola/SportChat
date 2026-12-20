import { api } from './api.js';
import { esc } from './util.js';
import { markets, selection, oddText } from './livefilters.js';

const rubles = new Intl.NumberFormat('ru-RU', { style: 'currency', currency: 'RUB', maximumFractionDigits: 2 });
const offers = d => !d?.live || d.demo ? [] : Object.keys(markets)
  .filter(key => key !== 'pick').map(key => selection(d, key)).filter(row => row.price != null);

export function createLiveBet(root, refresh) {
  const trigger = root.querySelector('[data-action="bet"]');
  const dialog = document.createElement('dialog');
  dialog.className = 'lc-dialog lc-bet';
  dialog.setAttribute('aria-labelledby', 'lc-bet-title');
  dialog.innerHTML = `<form novalidate>
    <header><h2 id="lc-bet-title">Live-ставка</h2>
      <button type="button" data-close aria-label="Закрыть"><svg><use href="#i-x"/></svg></button>
    </header>
    <div class="lc-fields">
      <div class="lc-bet-match"></div>
      <label>Исход<select name="market" required></select></label>
      <div class="lc-between"><span>Кэф Live</span><strong class="lc-bet-price"></strong></div>
      <label>Сумма, ₽<input name="stake" inputmode="decimal" autocomplete="off" placeholder="Введите сумму" required></label>
      <div class="lc-presets">${[100, 500, 1000, 2000].map(n => `<button type="button" data-sum="${n}">${n} ₽</button>`).join('')}</div>
      <div class="lc-between"><span>Возможная выплата</span><b class="lc-bet-return" aria-live="polite">—</b></div>
    </div>
    <p class="lc-warning" role="alert" hidden></p>
    <footer><small>Только для учёта. Деньги не списываются.</small><button type="submit">Сохранить в «Мои купоны»</button></footer>
  </form>`;
  root.appendChild(dialog);
  const el = s => dialog.querySelector(s);
  const form = el('form'), market = el('select'), stake = el('input');
  const submit = el('[type=submit]'), error = el('[role=alert]');
  let data, displayed, requestId, pending = false, unavailable = false;
  function amount() {
    const raw = stake.value.trim().replace(',', '.');
    const n = Number(raw);
    return /^\d+(\.\d{1,2})?$/.test(raw) && n > 0 && Number.isSafeInteger(Math.round(n * 100)) ? n : null;
  }
  function calculate() {
    const n = amount();
    el('.lc-bet-price').textContent = oddText(displayed?.price);
    el('.lc-bet-return').textContent = n && displayed?.price ? rubles.format(n * displayed.price) : '—';
    submit.disabled = pending || unavailable || !displayed?.price;
  }
  function warn(message) {
    error.hidden = false;
    error.textContent = message;
  }
  function options(key) {
    const rows = offers(data);
    market.innerHTML = '<option value="">Выберите исход</option>' + rows.map(row =>
      `<option value="${row.key}">${esc(row.title)} · ${oddText(row.price)}</option>`).join('');
    displayed = rows.find(row => row.key === key);
    market.value = displayed?.key || '';
    const g = data.match;
    el('.lc-bet-match').innerHTML = `<b>${esc(g.home)} — ${esc(g.away)}</b>
      <small>${esc(g.score)} · ${esc(g.minute)}′ · ${esc(data.model.liveSource || 'Live')}</small>`;
    calculate();
  }
  function update(next, failed) {
    const available = !failed && offers(next).length > 0;
    trigger.disabled = !available;
    trigger.textContent = available ? 'Записать ставку' : next?.demo ? 'Демо' : 'Нет линии';
    if (!dialog.open || pending || !next) return;
    const key = market.value;
    const changed = data.match.score !== next.match.score ||
      (key && displayed?.price !== selection(next, key).price);
    const previousOffers = offers(data).map(x => x.key + x.price).join();
    const previousMinute = data.match.minute;
    data = next;
    unavailable = !available;
    if (changed || previousMinute !== next.match.minute || !available ||
        offers(next).map(x => x.key + x.price).join() !== previousOffers) options(key);
    else calculate();
    if (!available) warn('Линия недоступна. Ставка не записана.');
    else if (changed) warn('Обновились условия. Проверьте счёт и кэф перед сохранением.');
  }
  function open(next, key) {
    if (pending || trigger.disabled) return;
    data = next;
    unavailable = false;
    requestId = Array.from(crypto.getRandomValues(new Uint32Array(4)), x => x.toString(16).padStart(8, '0')).join('');
    stake.value = '';
    error.hidden = true;
    options(selection(next, key).key);
    dialog.showModal();
    (market.value ? stake : market).focus();
  }
  form.addEventListener('input', e => {
    if (e.target === market) displayed = offers(data).find(row => row.key === market.value);
    if (!unavailable) error.hidden = true;
    calculate();
  });
  dialog.addEventListener('cancel', e => { if (pending) e.preventDefault(); });
  dialog.addEventListener('click', e => {
    if (pending) return;
    if (e.target === dialog || e.target.closest('[data-close]')) dialog.close();
    const sum = e.target.closest('[data-sum]');
    if (sum) {
      stake.value = sum.dataset.sum;
      stake.dispatchEvent(new Event('input',{bubbles:true}));
    }
  });
  form.addEventListener('submit', async e => {
    e.preventDefault();
    if (pending || unavailable || !displayed?.price) return;
    const n = amount();
    if (!n) {
      warn('Введите сумму больше нуля с точностью до копеек.');
      stake.focus();
      return;
    }
    const body = { gameId: data.match.id, score: data.match.score, market: displayed.key,
      odds: displayed.price, amount: n, requestId };
    pending = true;
    error.hidden = true;
    for (const control of form.elements) control.disabled = true;
    submit.textContent = 'Проверяем кэф…';
    try {
      const result = await api('/predictions/live', { method: 'POST', body });
      if (!result.ok || !result.id) throw new Error('Сохранение не подтверждено.');
      dialog.close();
      document.dispatchEvent(new Event('sc:badges-refresh'));
      document.dispatchEvent(new CustomEvent('sc:coupon-saved', { detail: result.id }));
    } catch (e) {
      warn(e.message || 'Не удалось сохранить ставку.');
      unavailable = true;
    } finally {
      pending = false;
      for (const control of form.elements) control.disabled = false;
      submit.textContent = 'Сохранить в «Мои купоны»';
      calculate();
      if (dialog.open) refresh();
    }
  });
  return { open, update, close: () => dialog.close() };
}
