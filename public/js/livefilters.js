// Все условия относятся к одному рынку, включая коэффициент и вероятность.
export const markets = {
  pick: ['Прогноз модели · 1X2', '1X2'],
  p1: ['Победа хозяев', 'П1', 'h'],
  px: ['Ничья', 'X', 'x'],
  p2: ['Победа гостей', 'П2', 'a'],
  tb25: ['Тотал больше 2,5', 'ТБ 2,5', 'over25'],
  tm25: ['Тотал меньше 2,5', 'ТМ 2,5', 'under25'],
  bttsYes: ['Обе забьют — да', 'ОЗ да', 'bttsYes'],
  bttsNo: ['Обе забьют — нет', 'ОЗ нет', 'bttsNo'],
};
export const defaults = {
  market: 'pick', low: null, high: null, chance: null, from: null, to: null, quoted: false, order: 'default',
};
export const oddText = n => Number.isFinite(n) && n > 1
  ? n.toLocaleString('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 3 }) : '—';

export function settled(g, key) {
  const [a,b] = g.score.split(':').map(Number);
  if (key === 'tb25' || key === 'tm25') return a + b >= 3;
  if (key === 'bttsYes' || key === 'bttsNo') return a > 0 && b > 0;
  return false;
}

export function selection(d, market) {
  const { match, model, odds = {}, pick } = d;
  const outcomes = ['p1', 'px', 'p2'];
  const best = ({ '1': 'p1', X: 'px', '2': 'p2' })[pick?.market]
    ?? outcomes.reduce((a,b) => model[b] > model[a] ? b : a);
  const key = market === 'pick' ? best : market;
  const [name, short, field] = markets[key];
  const closed = settled(match, key);
  const raw = Number(odds[field] ?? (key === best ? pick?.odds : null));
  const price = !closed && raw > 1 && Number.isFinite(raw) ? raw : null;
  const over = model.over25Probability;
  const probability = Number.isFinite(over) && ['tb25','tm25'].includes(key)
    ? (key === 'tb25' ? over : 1 - over) : model[key] / 100;
  const title = key === 'p1' ? 'Победа ' + match.home : key === 'p2' ? 'Победа ' + match.away : name;
  return { key, title, short, price, closed, probability, percent: model[key], best: key === best };
}

export const inTime = (g, f) => (f.from == null || g.minute >= f.from) && (f.to == null || g.minute <= f.to);
export function passes(s, f) {
  if (!s || s.closed || !Number.isFinite(s.percent) || s.probability + 1e-10 < (f.chance || 0) / 100) return false;
  if (s.price == null) return !f.quoted && f.low == null && f.high == null && !f.order.startsWith('price');
  return (f.low == null || s.price >= f.low) && (f.high == null || s.price <= f.high);
}

export function summary(f) {
  const parts = [];
  if (f.market !== 'pick') parts.push(markets[f.market][1]);
  if (f.low != null || f.high != null) {
    parts.push('Кэф ' + (f.low && f.high ? oddText(f.low) + '–' + oddText(f.high)
      : f.low ? 'от ' + oddText(f.low) : 'до ' + oddText(f.high)));
  } else if (f.quoted) parts.push('С кэфом');
  if (f.chance) parts.push('От ' + f.chance + '%');
  if (f.to != null) parts.push((f.from ?? 0) + '–' + f.to + '′');
  else if (f.from != null) parts.push('С ' + f.from + '′');
  return parts;
}

const storeKey = 'sportchat.live.filters.v1';
export function readFilters() {
  try {
    const f = JSON.parse(localStorage.getItem(storeKey));
    if (f && Object.hasOwn(markets, f.market) && typeof f.order === 'string'
      && ['low','high','chance','from','to'].every(k => f[k] == null || Number.isFinite(f[k]))) return { ...defaults, ...f };
  } catch { /* приватный режим */ }
  return { ...defaults };
}

export function saveFilters(f) {
  try { localStorage.setItem(storeKey, JSON.stringify(f)); } catch { /* настройки остаются в памяти */ }
}

export function createFilterDialog(root, apply) {
  const dialog = document.createElement('dialog');
  dialog.className = 'lc-dialog';
  dialog.setAttribute('aria-labelledby', 'lc-filter-title');
  dialog.innerHTML = `<form novalidate>
    <header><h2 id="lc-filter-title">Фильтры Live</h2>
      <button type="button" aria-label="Закрыть фильтры" data-close><svg><use href="#i-x"/></svg></button>
    </header>
    <div class="lc-fields">
      <label>Рынок прогноза<select name="market">${Object.entries(markets).map(([v,[name]]) =>
        `<option value="${v}">${name}</option>`).join('')}</select></label>
      <fieldset><legend>Коэффициент</legend>
        <div><label>От<input name="low" inputmode="decimal" placeholder="1,01"></label>
          <label>До<input name="high" inputmode="decimal" placeholder="Без лимита"></label></div>
        <div class="lc-presets">${['1,30','1,50','1,80','2,00'].map(n =>
          `<button type="button" data-odd="${n}">от ${n}</button>`).join('')}</div>
      </fieldset>
      <label class="lc-check"><input name="quoted" type="checkbox">Только с live-коэффициентом</label>
      <label>Вероятность от, %<input name="chance" inputmode="numeric" placeholder="0–100"></label>
      <fieldset><legend>Минута матча</legend>
        <div><label>От<input name="from" inputmode="numeric" placeholder="0"></label>
          <label>До<input name="to" inputmode="numeric" placeholder="До конца"></label></div>
      </fieldset>
    </div>
    <p class="lc-warning" role="alert" hidden></p>
    <footer><button type="button" data-reset>Сбросить</button><button type="submit">Применить</button></footer>
  </form>`;
  root.appendChild(dialog);
  const form = dialog.querySelector('form'), fields = form.elements;
  const error = form.querySelector('[role=alert]');
  let current;
  function showError(name, message) {
    error.hidden = false;
    error.textContent = message;
    fields[name].focus();
    fields[name].setAttribute('aria-invalid','true');
  }
  function syncQuoted() {
    const required = !!(fields.low.value.trim() || fields.high.value.trim() || current.order.startsWith('price'));
    fields.quoted.disabled = required;
    fields.quoted.parentElement.classList.toggle('is-required', required);
    fields.quoted.checked = required || current.quoted;
  }
  form.addEventListener('input', e => {
    error.hidden = true;
    form.querySelectorAll('[aria-invalid]').forEach(x => x.removeAttribute('aria-invalid'));
    if (e.target === fields.quoted) current.quoted = fields.quoted.checked;
    syncQuoted();
  });
  form.addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.hasAttribute('data-close')) dialog.close();
    if (b.hasAttribute('data-reset')) { dialog.close(); apply({ ...defaults }); }
    if (b.dataset.odd) {
      fields.low.value = b.dataset.odd;
      fields.low.dispatchEvent(new Event('input',{bubbles:true}));
    }
  });
  dialog.addEventListener('click', e => { if (e.target === dialog) dialog.close(); });
  form.addEventListener('submit', e => {
    e.preventDefault();
    const f = { ...current, market: fields.market.value };
    for (const key of ['low','high','chance','from','to']) {
      const raw = fields[key].value.trim().replace(',', '.');
      const price = key === 'low' || key === 'high';
      if (!raw) { f[key] = null; continue; }
      const n = Number(raw);
      if (price && (!/^\d+(\.\d{1,3})?$/.test(raw) || n <= 1 || !Number.isFinite(n)))
        return showError(key, 'Введите кэф больше 1, например 1,50.');
      if (!price && (!/^\d+$/.test(raw) || n > (key === 'chance' ? 100 : 150)))
        return showError(key, key === 'chance' ? 'Укажите целое число от 0 до 100.' : 'Укажите минуту от 0 до 150.');
      f[key] = n;
    }
    if (f.high != null && f.low > f.high) return showError('high','Верхняя граница кэфа меньше нижней.');
    if (f.to != null && f.from > f.to) return showError('to','Конечная минута раньше начальной.');
    if (f.order === 'default' && (f.market !== 'pick' || f.chance > 0 || f.low || f.high || f.quoted)) f.order = 'prob';
    dialog.close();
    apply(f);
  });
  return {
    close: () => dialog.close(),
    open(f) {
      current = { ...f };
      for (const key of ['market','low','high','chance','from','to']) {
        fields[key].value = String(f[key] ?? '').replace('.', ',');
        fields[key].removeAttribute('aria-invalid');
      }
      error.hidden = true;
      syncQuoted();
      dialog.showModal();
      form.querySelector('.lc-fields').scrollTop = 0;
    },
  };
}
