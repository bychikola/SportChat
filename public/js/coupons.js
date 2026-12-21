/* «Мои купоны» (PLAN-COUPONS К2): ставки пользователя в реальном времени —
 * live-счёт/минута, досрочный расчёт, цвета статусов как в БК.
 * Данные: /api/predictions (экспрессы) + /api/signals (одиночные). Поллинг 20с. */
import { $, esc, icon, toast } from './util.js';
import { api } from './api.js';
import { oddText } from './livefilters.js';

const COUPON_STATUS = {
  pending: ['В РАБОТЕ', 'run'],
  live: ['ИДЁТ', 'live'],
  won: ['СЫГРАЛО', 'ok'],
  lost: ['НЕ ЗАШЛО', 'err'],
  void: ['ВОЗВРАТ', 'void'],
};
const LEG_STATUS = {
  pending: ['ожидает', 'void'],
  live: ['идёт', 'live'],
  won: ['зашло', 'ok'],
  lost: ['не зашло', 'err'],
  void: ['возврат', 'void'],
};

export function createCoupons() {
  let filter = 'all';
  let timer = null;

  const isOpen = () => document.body.classList.contains('coupons-open');
  let savedId = null;
  function open(id = null) {
    savedId = id;
    if (savedId) {
      filter = 'all';
      document.querySelectorAll('#couponsView .cp-filters .feed-filter')
        .forEach(b => b.classList.toggle('active', b.dataset.f === 'all'));
      toast('Live-ставка добавлена в «Мои купоны»', 'ok', 2800);
    }
    $('#couponsView').hidden = false;
    document.body.classList.add('coupons-open');
    document.body.classList.remove('feed-open', 'events-open', 'stats-open', 'side-open');
    load();
    startPolling();
  }
  function close() {
    $('#couponsView').hidden = true;
    document.body.classList.remove('coupons-open');
    stopPolling();
  }
  function toggle() { isOpen() ? close() : open(); }
  function startPolling() {
    stopPolling();
    timer = setInterval(() => {
      if (document.visibilityState === 'visible' && isOpen()) load(true);
    }, 20_000);
  }
  function stopPolling() { if (timer) { clearInterval(timer); timer = null; } }

  const fmtMoney = (n) => `${Number(n).toLocaleString('ru-RU', { maximumFractionDigits: 2 })} ₽`;

  function legRow(l, type) {
    const st = l.status || 'pending';
    const live = st === 'live' && l.live;
    const presumed = l.presumed === 'won' ? ' <b class="cp-presumed ok">✓ рассчитано досрочно</b>'
      : l.presumed === 'lost' ? ' <b class="cp-presumed err">✗ рассчитано досрочно</b>' : '';
    const score = live
      ? `<span class="cp-score live">${esc(l.live.score)}<small>${l.live.minute ? `· ${l.live.minute}'` : ''}</small></span>`
      : (l.status === 'won' || l.status === 'lost' || l.status === 'void')
        ? `<span class="cp-score">${esc(l.score || 'финал')}</span>`
        : `<span class="cp-score pending">${l.start ? esc(l.start.split(' · ')[0]) : '—'}<small>${l.start ? esc(l.start.split(' · ')[1] || '') : ''}</small></span>`;
    const [label, cls] = LEG_STATUS[l.presumed === 'won' ? 'won' : l.presumed === 'lost' ? 'lost' : st] || LEG_STATUS.pending;
    return `
      <div class="cp-leg ${cls}">
        <svg><use href="#${st === 'won' ? 'i-check' : st === 'lost' ? 'i-x' : st === 'live' ? 'i-bolt' : 'i-clock'}"/></svg>
        <span class="cp-leg-match">${esc(l.match)}<small>${esc(l.market)}</small></span>
        ${score}
        <span class="cp-leg-odds">${oddText(Number(l.odds))}</span>
        <span class="cp-leg-st"><span class="st st-${cls}">${label}</span>${presumed}</span>
      </div>`;
  }

  function couponCard(c) {
    const [label, cls] = COUPON_STATUS[c.status] || COUPON_STATUS.pending;
    const active = ['live','pending'].includes(c.status);
    const payout = c.amount && (active || c.status === 'won') ? fmtMoney(c.amount * c.odds) : null;
    const lostNote = c.status === 'lost' && c.amount ? 'возврат 0 ₽' : '';
    return `
      <div class="coupon-card st-${cls} notch${c.source === 'live' ? ' cp-recorded' : ''}${savedId === c.id ? ' cp-saved' : ''}">
        <div class="cp-head">
          <svg><use href="#i-ticket"/></svg>
          <b>${c.source === 'live' ? 'СТАВКА' : c.type === 'express' ? 'ЭКСПРЕСС' : 'ОДИНОЧНАЯ'} · ${esc(c.id ? c.id.slice(0, 18) : '')}</b>
          <span class="st st-${cls} ${c.status === 'live' ? 'cp-live-pulse' : ''}">${label}</span>
        </div>
        <div class="cp-body">
          ${c.legs.map((l) => legRow(l, c.type)).join('')}
        </div>
        <div class="cp-foot">
          <span>Кэф <b>${oddText(Number(c.odds))}</b></span>
          ${c.amount ? `<span>Сумма <b>${fmtMoney(c.amount)}</b></span>` : ''}
          ${payout ? `<span class="cp-payout ok">${active ? 'Возможная выплата' : 'Выплата'} <b>${payout}</b></span>` : ''}
          ${c.placed ? `<span>При записи <b>${esc(c.placed.score)} · ${esc(c.placed.minute)}′</b> · ${esc(c.placed.source)}</span>` : ''}
          ${lostNote ? `<span class="cp-payout err">${lostNote}</span>` : ''}
          <span class="cp-date">${esc((c.createdAt || '').slice(0, 10))}</span>
          ${c.status === 'lost' ? `<button class="btn-secondary notch-sm cp-review" data-id="${esc(c.id)}" title="Разобрать причины ошибки в чате">Разбор ошибки</button>` : ''}
        </div>
      </div>`;
  }

  function render(payload) {
    const { expressCoupons, singleCoupons } = payload;
    const all = [
      ...expressCoupons.map((p) => ({ ...p, type: (p.legs || []).length > 1 ? 'express' : 'single' })),
      ...singleCoupons.map((s) => ({
        id: s.id.slice(0, 8), type: 'single', status: s.status, odds: s.odds,
        amount: s.amount, createdAt: s.createdAt,
        legs: [{ gameId: s.gameId, match: s.match, market: s.market || s.pick, key: s.key,
                 odds: s.odds, status: s.status, score: s.result?.score, live: s.live }],
      })),
    ].sort((a, b) => {
      const rank = { live: 0, pending: 1, won: 2, void: 3, lost: 4 };
      return (rank[a.status] ?? 9) - (rank[b.status] ?? 9) ||
             new Date(b.createdAt) - new Date(a.createdAt);
    });
    const liveN = all.filter((c) => c.status === 'live' || c.status === 'pending').length;
    const lc = $('#cpLiveCount');
    if (lc) lc.textContent = liveN ? String(liveN) : '';

    const list = all.filter((c) => filter === 'all'
      ? true
      : filter === 'active' ? c.status === 'live' || c.status === 'pending'
      : ['won', 'lost', 'void'].includes(c.status));

    $('#couponsList').innerHTML = list.length
      ? list.map(couponCard).join('')
      : '<div class="empty-note">Купонов пока нет. Запиши ставку в Live или прими прогноз в чате — они появятся здесь и будут отслеживаться в реальном времени.</div>';
    const saved = $('#couponsList .cp-saved');
    if (saved) {
      saved.scrollIntoView({ block: 'nearest' });
      savedId = null;
    }
    // L5: разбор ошибки — автозапрос в чат с фактами купона
    document.querySelectorAll('.cp-review').forEach((b) => {
      b.addEventListener('click', () => {
        const coupon = list.find((x) => x.id === b.dataset.id);
        if (!coupon) return;
        const legsTxt = coupon.legs.map((l) =>
          `• ${l.match} — ${l.market} @ ${l.odds} — ${l.status === 'won' ? 'зашло' : 'не зашло'}${l.score ? ` (финал ${l.score})` : ''}`).join('\n');
        const q = `Разбор ошибки модели: купон ${coupon.id} (кэф ${coupon.odds}x) не зашёл.
Ноги:
${legsTxt}

Объясни по-честному: главная причина переоценки модели (какой фактор был учтён неверно), масштаб ошибки в процентах, и чему модель должна научиться на этом матче.`;
        const input = document.getElementById('input');
        input.value = q;
        input.dispatchEvent(new Event('input'));
        document.body.classList.remove('coupons-open');
        input.focus();
        toast('Запрос на разбор отправлен в чат', 'ok', 3000);
      });
    });
  }

  async function load(silent = false) {
    if (!silent) $('#couponsList').innerHTML = '<div class="empty-note">Загружаю купоны…</div>';
    try {
      const [preds, sigs] = await Promise.all([
        api('/predictions'),
        api('/signals'),
      ]);
      render({ expressCoupons: preds.predictions || [], singleCoupons: sigs.signals || [] });
    } catch (e) {
      const box = $('#couponsList');
      if (e.status === 401) {
        box.innerHTML = '<div class="empty-note cp-guest"><p>Войди, чтобы увидеть свои купоны. Они доступны только тебе.</p><button type="button" class="btn-primary">Войти</button></div>';
        box.querySelector('button').addEventListener('click', () => document.querySelector('#profileBtn')?.click());
      } else if (!silent) {
        box.innerHTML = '<div class="empty-note cp-guest"><p>Купоны сейчас недоступны.</p><button type="button" class="btn-secondary">Повторить</button></div>';
        box.querySelector('button').addEventListener('click', () => load());
      }
    }
  }

  document.querySelector('#couponsView .cp-filters')?.addEventListener('click', (e) => {
    const b = e.target.closest('.feed-filter');
    if (!b) return;
    filter = b.dataset.f;
    document.querySelectorAll('#couponsView .cp-filters .feed-filter')
      .forEach((x) => x.classList.toggle('active', x === b));
    load(true);
  });
  $('#couponsRefresh')?.addEventListener('click', () => load());

  // К4: мгновенное обновление по WS-пушу (без ожидания поллинга)
  window.addEventListener('bet-update', () => { if (isOpen()) load(true); });

  return { open, close, toggle, isOpen, load };
}
