import { $, esc, icon } from './util.js';
import { api } from './api.js';

export function initChatStart(badge) {
  const panel = $('#emptyState');
  const input = $('#input');
  const list = $('#startGames');
  const sport = $('#startSport');
  let lastDraft = null;
  let games = [];
  let loading = false;
  let lastLoad = 0;

  function draft(prompt) {
    const current = input.value;
    const prefix = current === lastDraft?.text ? lastDraft.prefix : current.trimEnd();
    input.value = prefix ? prefix + '\n' + prompt : prompt;
    lastDraft = { text: input.value, prefix };
    input.dispatchEvent(new Event('input'));
    input.focus({ preventScroll: true });
    input.setSelectionRange(input.value.length, input.value.length);
    input.scrollIntoView({ block: 'nearest' });
  }

  $('#sportChips').addEventListener('click', event => {
    const button = event.target.closest('[data-prompt]');
    if (button) draft(button.dataset.prompt);
  });
  sport.addEventListener('change', () => {
    if (sport.value) draft(sport.value);
    sport.selectedIndex = 0;
  });
  $('#startSchedule').addEventListener('click', () => document.dispatchEvent(new Event('sc:open-match-center')));
  $('#startAll').addEventListener('click', () => document.dispatchEvent(new CustomEvent('sc:live')));

  list.addEventListener('click', event => {
    if (event.target.closest('[data-retry]')) return load(true);
    const id = event.target.closest('[data-match]')?.dataset.match;
    const g = games.find(game => String(game.id) === id);
    if (!g) return;
    draft(`Разбери матч ${g.home} — ${g.away} (${g.league}, ID ${g.id}). Проверь актуальный счёт и статистику, оцени шансы команд и тотал 2,5.`);
  });

  function render(payload) {
    const fixtures = payload.games || [];
    const priority = g => /^(Premier League|La Liga|Serie A|Bundesliga|Ligue 1|UEFA Champions League|UEFA Europa League|Eredivisie)$/i.test(g.league) ? 1 : 0;
    games = [...fixtures].sort((a,b) => priority(b) - priority(a)).slice(0, 3);
    $('#startCount').textContent = payload.demo ? 'Демо' : fixtures.length || '';
    const focus = document.activeElement?.dataset.match;
    list.innerHTML = games.map(g => {
      const minute = /half[ -]?time|перерыв/i.test(g.stage) ? 'Перерыв' : esc(g.minute) + '′';
      return `<button type="button" class="start-game" data-match="${esc(g.id)}"
        title="Добавить в вопрос" aria-label="Добавить в вопрос матч ${esc(g.home)} — ${esc(g.away)}, ${esc(g.score)}, ${minute}">
        <span class="start-clock">${minute}</span>
        <span class="start-club"><span>${esc(g.home)}</span>${badge(g.home,g.homeId)}</span>
        <strong>${esc(g.score)}</strong>
        <span class="start-club">${badge(g.away,g.awayId)}<span>${esc(g.away)}</span></span>
        ${icon('arrow','start-insert')}
      </button>`;
    }).join('') || '<p>Сейчас нет матчей в эфире. Расписание доступно в матч-центре.</p>';
    if (focus) list.querySelector(`[data-match="${CSS.escape(focus)}"]`)?.focus({ preventScroll: true });
  }

  async function load(force = false) {
    if (loading || document.hidden || !panel.getClientRects().length || (!force && Date.now() - lastLoad < 30000)) return;
    loading = true;
    try {
      const data = await api('/match/now/list');
      render(data);
      lastLoad = Date.now();
    } catch {
      $('#startCount').textContent = '';
      list.innerHTML = '<p>Не удалось загрузить матчи. <button data-retry>Повторить</button></p>';
    } finally { loading = false; }
  }

  new IntersectionObserver(entries => {
    if (entries.some(e => e.isIntersecting)) load();
  }).observe(panel);
  document.addEventListener('visibilitychange', () => load());
  setInterval(() => load(), 30000);
}
