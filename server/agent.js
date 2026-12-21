import { query } from '@anthropic-ai/claude-agent-sdk';
import path from 'node:path';
import fs from 'node:fs';
import { ROOT, WORKSPACE, agentHome, ownsSession, saveSession, readSystemPrompt } from './store.js';
import { limits } from './access.js';
import { providerConfig, reasoningEnvironment } from './provider-runtime.js';
import { openModelGateway } from './model-gateway.js';
import { defaultTier, isTier } from './model-tiers.js';
import { loadApiKey } from './sstats.js';

const builtinTools = ['WebSearch', 'Agent', 'Task', 'TodoWrite'];
const statsTools = ['sstats_search_matches', 'sstats_get_match', 'sstats_match_preview_stats',
  'sstats_season_standings', 'sstats_league_table', 'sstats_match_text_summary', 'sstats_injuries',
  'sstats_odds', 'sstats_live_odds', 'sstats_bookmakers', 'sstats_leagues', 'sstats_teams',
  'sstats_players', 'pari_countries', 'pari_leagues', 'pari_league', 'pari_matches', 'pari_match',
  'pari_odds_history', 'pari_events', 'pari_teams', 'pari_market_types', 'pari_event_types'
].map(name => 'mcp__sstats__' + name);
const toolAllowlist = [...builtinTools, ...statsTools];
const safeTool = name => toolAllowlist.includes(name);

function agentEnvironment() {
  const keys = ['PATH', 'Path', 'HOME', 'USERPROFILE', 'SystemRoot', 'TEMP', 'TMP',
    'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_MODEL',
    'ANTHROPIC_DEFAULT_HAIKU_MODEL', 'ANTHROPIC_DEFAULT_SONNET_MODEL',
    'ANTHROPIC_DEFAULT_OPUS_MODEL', 'ANTHROPIC_SMALL_FAST_MODEL', 'SSTATS_API_KEY'];
  return Object.fromEntries(keys.filter(k => process.env[k] !== undefined).map(k => [k, process.env[k]]));
}

/** Текущие дата/время для промптов — модель сама время не знает. */
function nowLine() {
  const s = new Intl.DateTimeFormat('ru-RU', {
    weekday: 'long', day: 'numeric', month: 'long', year: 'numeric',
    hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Moscow',
  }).format(new Date());
  return `Текущие дата и время: ${s} (московское). Время матчей в sstats — тоже московское.`;
}

/** Конвейер субагентов (вызываются главном агентом через Task).
 *  Время подставляется на каждый запуск — agents строятся в run(). */
function buildAgents() {
  const T = nowLine();
  return {
    pool: {
      description: 'Этап 1 конвейера прогнозов: собирает пул ПРЕДСТОЯЩИХ матчей под запрос (дата, лиги, команды) через sstats и отсекает начавшиеся/завершённые. Вызывать первым.',
      tools: ['mcp__sstats__sstats_search_matches', 'mcp__sstats__sstats_leagues', 'mcp__sstats__pari_matches'],
      prompt: `Ты — сборщик пула матчей для спортивного аналитика.
${T}
ЗАДАЧА: по запросу собрать пул матчей для анализа — только предстоящие.
ПРАВИЛА (нарушать нельзя):
1. Вызывай sstats_search_matches с upcoming: true (плюс date/from-to из запроса; если дата не указана — сегодня и завтра).
2. Сверяй время начала каждого матча с текущим: матчи, которые уже начались или завершились, в пул НЕ включай — даже если пользователь назвал эту дату.
3. Верни компактно: для каждого матча — id, «Хозяева — Гости», лига, время (МСК), статус, кэфы 1X2 и ТБ/ТМ 2.5 если есть. До 40 матчей, по времени.
4. Если подходящих матчей нет — верни «ПУЛ ПУСТ: <причина>» и одной строкой ближайшие альтернативы (другая дата/лига).
НИЧЕГО не анализируй и не рекомендуй — только пул.`,
    },
    scout: {
      description: 'Этап 2 конвейера: из пула выбирает достойные матчи и собирает факты — форма, кадры, мотивация, новости. Вызывать после pool.',
      tools: ['WebSearch', 'mcp__sstats__sstats_match_preview_stats', 'mcp__sstats__sstats_injuries', 'mcp__sstats__sstats_get_match'],
      prompt: `Ты — скаут-аналитик SportChat.
${T}
Тебе дадут пул предстоящих матчей (id, команды, время, кэфы). ЗАДАЧА: отобрать достойные для прогноза (обычно 4–8) и собрать факты.
1. Отбор: топ-лиги и кэфы 1.15–3.5 в приоритете; кубки молодняка и товарки — только если пул беден.
2. По каждому выбранному: sstats_match_preview_stats (форма, забито/пропущено), sstats_injuries (кадры); WebSearch — только по 1–2 ключевым матчам (новости, ротация, мотивация), не по всем.
3. Верни по каждому матчу: id, «Хозяева — Гости», время, кэф, 3–5 строк фактов (форма 5 матчей со счётами, пропускающие, мотивация). Без выводов и ставок — только факты.`,
    },
    markets: {
      description: 'Этап 3 конвейера: по шорт-листу анализирует ВСЕ рынки (тоталы, форы, обе забьют, угловые) и готовит заготовки ног. Вызывать после scout.',
      tools: ['mcp__sstats__sstats_match_preview_stats', 'mcp__sstats__sstats_odds', 'mcp__sstats__sstats_get_match', 'mcp__sstats__pari_matches', 'mcp__sstats__pari_match', 'mcp__sstats__pari_market_types', 'mcp__sstats__pari_odds_history'],
      prompt: `Ты — маркет-аналитик SportChat (рынки и линии).
${T}
Тебе дадут шорт-лист матчей с фактами формы. ЗАДАЧА: разобрать рынки, а не только победы.
1. sstats_odds для каждого матча: 1X2, тоталы 1.5/2.5/3.5, форы, обе забьют, индивидуальные тоталы, угловые (если есть).
2. По каждому матчу предложи 2–4 лучших варианта ног: рынок (по-русски), кэф, вероятность по фактам, value = P×K−1.
3. Используй разные типы рынков: двойной шанс, минусовая фора фаворита, индивидуальный тотал, ТБ/ТМ — по наилучшему value, а не по привычке к П1.
4. Верни таблицей: матч | id | рынок | кэф | P модели | value | комментарий ≤5 слов. Без итогового прогноза — только заготовки ног.`,
    },
    composer: {
      description: 'Этап 4 конвейера: собирает из данных конвейера готовый прогноз/экспресс в формате аналитика SportChat. Вызывать после markets.',
      tools: [],
      prompt: `Ты — составитель прогноза SportChat.
Тебе дадут: запрос пользователя, пул матчей (со временем и id), факты скаута и заготовки ног маркет-аналитика. ЗАДАЧА: собрать итоговый ответ по формату ниже.
1. СНАЧАЛА прогноз: одиночная ставка («Ставка: <рынок> @ <кэф>») или «ЭКСПРЕСС <итоговый кэф>x» со списком ног «<Матч> — <рынок по-русски> @ <кэф> — почему в 3–7 слов». Итог: произведение кэфов, вероятность захода одной цифрой, выплата с суммы пользователя, если он её назвал.
2. Затем одна компактная таблица обоснования. Без таблиц отсева. Риски — максимум одна строка.
3. Целевой кэф (если задан) собирай из заготовок маркет-аналитика; если точное значение недостижимо — ближайшее и одной строкой почему.
4. Никаких лекций о банке и предложенных сумм. Работай ТОЛЬКО с матчами из пула (id реальный); матч не из пула — не использовать.
5. Одиночная ставка — выведи служебную строку СИГНАЛ (формат: gameId=<id из пула> | матч=… | лига=… | рынок=<исходы|тоталы|угловые|обе забьют> | key=<1|X|2|tb15|tm15|tb25|tm25|tb35|tm35|btts_yes|btts_no> | ставка=… | кэф=… | уверенность=… | дата=…). Экспресс — без СИГНАЛа.`,
    },
    auditor: {
      description: 'Этап 5 конвейера: финальная проверка прогноза — все матчи предстоящие, арифметика, форматы. Отдаёт готовый текст. Вызывать последним.',
      tools: [],
      prompt: `Ты — аудитор прогнозов SportChat.
${T}
Тебе дадут черновик прогноза и данные конвейера (пул со временем матчей). ПРОВЕРЬ И ИСПРАВЬ САМ, молча:
1. Каждый матч в прогнозе есть в пуле и его время В БУДУЩЕМ. Завершённые, идущие или отсутствующие в пуле матчи — убрать или заменить заготовкой маркет-аналитика.
2. Арифметика: произведение кэфов, вероятность, выплата.
3. Рынки по-русски (Тотал больше/меньше, Обе забьют, Двойной шанс, Фора) — без Овер/Андер/BTTS.
4. Формат: прогноз в начале, одна таблица обоснования, риски одной строкой, никаких лекций о банке, никаких «★ Insight», нет блока Sources. СИГНАЛ — только для одиночной ставки и только с реальным gameId.
5. Если достойных предстоящих матчей нет — верни честную строку об этом и предложи другую дату/лигу.
Верни ТОЛЬКО финальный текст ответа для чата, без своих комментариев и пометок.`,
    },
  };
}


export class ChatConnection {
  constructor(ws, { userId, reserve }) {
    this.ws = ws;
    this.userId = userId;
    this.reserve = reserve;
    this.busy = false;
    this.abort = null;
    this.sessionId = null;
  }

  send(obj) {
    if (this.ws?.readyState === 1) this.ws.send(JSON.stringify(obj));
  }

  fail(message) {
    this.send({ t: 'error', message });
    this.send({ t: 'done', stopped: false, failed: true });
  }

  handleMessage(msg) {
    if (msg.t === 'stop') return this.stop();
    if (msg.t !== 'chat') return;
    if (this.busy) return this.send({ t: 'busy' });
    this.run(msg).catch(() => this.fail('Разбор временно недоступен.'));
  }

  stop() { this.abort?.abort(); }

  close() {
    this.ws = null;
    this.stop();
  }

  async run({ text, sessionId, tier = defaultTier }) {
    if (typeof text !== 'string' || !text.trim() || text.length > 12_000) {
      return this.fail('Введи сообщение длиной от 1 до 12 000 символов.');
    }
    if (text.trimStart().startsWith('/')) return this.fail('Команды Claude Code недоступны в чате.');
    if (sessionId != null && !ownsSession(this.userId, sessionId)) {
      return this.fail('Сессия не найдена.');
    }
    if (!isTier(tier)) return this.fail('Выбери один из трёх режимов.');
    const provider = providerConfig(process.env, tier);
    if (!(provider.baseURL && (provider.token || provider.key))) {
      return this.fail('Этот режим пока не подключён. Выбери другой или обратись к администратору.');
    }
    const slot = this.reserve(this.userId);
    if (slot.error) return this.fail(slot.error);
    this.busy = true;
    this.sessionId = sessionId || null;
    this.abort = new AbortController();
    const timeout = setTimeout(() => this.abort?.abort(), limits.timeoutMs);
    let gateway;
    try {
      const env = agentEnvironment();
      env.CLAUDE_CONFIG_DIR = agentHome(this.userId);
      fs.mkdirSync(env.CLAUDE_CONFIG_DIR, { recursive: true, mode: 0o700 });
      gateway = await openModelGateway(provider, { signal: this.abort.signal });
      env.ANTHROPIC_BASE_URL = gateway.url;
      env.ANTHROPIC_AUTH_TOKEN = gateway.token;
      delete env.ANTHROPIC_API_KEY;
      env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = '1';
      const statsKey = loadApiKey();
      if (statsKey) env.SSTATS_API_KEY = statsKey;
      const agents = Object.fromEntries(Object.entries(buildAgents()).map(([name, agent]) => [
        name, { ...agent, tools: agent.tools.filter(safeTool) },
      ]));
      const options = {
        cwd: WORKSPACE,
        settingSources: [],
        strictMcpConfig: true,
        systemPrompt: { type: 'preset', preset: 'claude_code', append: `${readSystemPrompt()}

${nowLine()}` },
        agents,
        includePartialMessages: true,
        permissionMode: 'dontAsk',
        tools: builtinTools,
        allowedTools: toolAllowlist,
        disallowedTools: ['mcp__sstats__sstats_account', 'mcp__sstats__emit_prediction'],
        maxTurns: limits.maxTurns,
        maxBudgetUsd: limits.maxBudgetUsd,
        abortController: this.abort,
        env: { ...env, ...reasoningEnvironment(provider.effort) },
        mcpServers: { sstats: { type: 'stdio', command: process.execPath, args: [path.join(ROOT, 'sstats_mcp', 'server.mjs')] } },
        canUseTool: async (name, input) => safeTool(name)
          ? { behavior: 'allow', updatedInput: input }
          : { behavior: 'deny', message: 'Инструмент недоступен в общедоступном чате.' },
        ...(provider.model ? { model: provider.model } : {}),
        ...(sessionId ? { resume: sessionId } : {}),
      };
      const save = (id) => {
        if (this.sessionId && this.sessionId !== id) return false;
        if (!saveSession(this.userId, id, text.slice(0, 80), tier, { create: !sessionId })) return false;
        this.sessionId = id;
        return true;
      };
      const result = await this.consume(text, options, save, tier);
      if (this.abort.signal.aborted) {
        this.send({ t: 'done', stopped: true });
      } else if (result.result?.subtype !== 'success' || result.result?.is_error || gateway.responseStatus) {
        this.fail(modelFailureMessage(gateway.responseStatus, 'Разбор не завершился. Проверь доступность источников или попробуй более короткий запрос.'));
      } else {
        this.send({ t: 'done', stopped: false });
      }
    } catch (err) {
      if (this.abort.signal.aborted) this.send({ t: 'done', stopped: true });
      else {
        console.error('[turn] error:', err?.name || 'Error');
        this.fail(modelFailureMessage(gateway?.responseStatus, 'Разбор временно недоступен.'));
      }
    } finally {
      gateway?.close();
      clearTimeout(timeout);
      this.busy = false;
      this.abort = null;
      slot.release();
    }
  }

  /**
   * Прогоняет один query() и пересылает все события в браузер.
   * Возвращает {sawText, usedTools, result} — для детекта пустого ответа.
   */
  async consume(promptText, options, save, tier) {
    const state = { sawText: false, usedTools: false, result: null };
    const q = query({ prompt: promptText, options });

    for await (const m of q) {
      if (process.env.SPORTCHAT_DEBUG) console.log('[agent-msg]', m.type, m.subtype || '', m.error || '');
      switch (m.type) {
        case 'system':
          if (m.subtype === 'init') {
            if (!save(m.session_id)) throw new Error('Session ownership changed');
            this.send({
              t: 'init',
              sessionId: m.session_id,
              version: m.claude_code_version,
              tier,
              tools: m.tools || [],
              mcpServers: m.mcp_servers || [],
              skills: m.skills || [],
              slashCommands: m.slash_commands || [],
              plugins: m.plugins || [],
              permissionMode: m.permissionMode,
            });
          }
          break;

        case 'stream_event':
          if (this.handleStreamEvent(m) === 'text') state.sawText = true;
          break;

        case 'assistant':
          if (m.error) break;
          for (const block of m.message?.content || []) {
            if (block.type === 'text') {
              if (block.text?.trim()) state.sawText = true;
              this.send({ t: 'text_final', v: block.text });
            } else if (block.type === 'tool_use') {
              state.usedTools = true;
              this.send({ t: 'tool_final', id: block.id, name: block.name, input: block.input ?? {} });
            }
          }
          // ВАЖНО: полное сообщение тоже уходит клиенту — по нему клиент
          // делает финальный markdown-рендер (reconcileFinal)
          this.send({ t: 'assistant', message: { content: publicBlocks(m.message?.content) } });
          break;

        case 'user': {
          const content = Array.isArray(m.message?.content) ? m.message.content : [];
          for (const block of content) {
            if (block.type === 'tool_result') {
              this.send({
                t: 'tool_result',
                id: block.tool_use_id,
                isError: !!block.is_error,
                preview: block.is_error ? 'Источник не ответил.' : summarizeContent(block.content),
              });
            }
          }
          break;
        }

        case 'tool_progress':
          this.send({ t: 'tool_progress', id: m.tool_use_id, elapsed: m.elapsed_time_seconds });
          break;

        case 'result':
          state.result = m;
          this.send({
            t: 'result',
            subtype: m.subtype,
            isError: !!m.is_error,
            durationMs: m.duration_ms,
            numTurns: m.num_turns,
            costUsd: m.total_cost_usd ?? null,
            usage: m.usage ? { input: m.usage.input_tokens, output: m.usage.output_tokens } : null,
            errors: [],
          });
          break;

        default:
          break;
      }
    }
    return state;
  }

  handleStreamEvent(m) {
    const ev = m.event;
    if (!ev) return;
    switch (ev.type) {
      case 'content_block_start': {
        const b = ev.content_block;
        if (b.type === 'tool_use') {
          this.send({ t: 'block_start', kind: 'tool', id: b.id, name: b.name, index: ev.index });
        } else if (b.type === 'text') {
          this.send({ t: 'block_start', kind: 'text', index: ev.index });
        }
        break;
      }
      case 'content_block_delta': {
        const d = ev.delta;
        const idx = ev.index;
        if (d.type === 'text_delta') {
          this.send({ t: 'text_delta', v: d.text, index: idx });
          return 'text';
        }
        if (d.type === 'input_json_delta') this.send({ t: 'tool_input_delta', v: d.partial_json, index: idx });
        break;
      }
      case 'message_delta':
        if (ev.delta?.stop_reason) this.send({ t: 'stop_reason', reason: ev.delta.stop_reason });
        if (ev.usage?.output_tokens != null) this.send({ t: 'usage_out', tokens: ev.usage.output_tokens });
        break;
      default:
        break;
    }
  }

}

function summarizeContent(content) {
  let text = '';
  if (typeof content === 'string') text = content;
  else if (Array.isArray(content)) {
    text = content
      .map((b) => (b.type === 'text' ? b.text : b.type === 'image' ? '[изображение]' : `[${b.type}]`))
      .join('\n');
  } else if (content) text = JSON.stringify(content);
  text = text.trim();
  if (text.length > 4000) text = `${text.slice(0, 4000)}\n… (обрезано)`;
  return text || '(пусто)';
}

/** Маскируем ключи/токены/query-строки, прежде чем писать в логи. */
function sanitizeLog(s) {
  return String(s ?? '')
    .replace(/sk-or-v1-[A-Za-z0-9]+/g, 'sk-or-v1-***')
    .replace(/sk-[A-Za-z0-9]{8,}/g, 'sk-***')
    .replace(/(Bearer\s+)[A-Za-z0-9._-]+/gi, '$1***')
    .replace(/[?&][^\s"'<>]+/g, '?***');
}

export function modelFailureMessage(status, fallback) {
  switch (status) {
    case 401:
    case 403:
    case 404:
      return 'Этот режим сейчас недоступен. Выбери другой режим или сообщи администратору.';
    case 402:
      return 'Лимит этого режима исчерпан. Выбери другой режим или сообщи администратору.';
    case 429:
      return 'Сервис модели перегружен. Попробуй чуть позже или выбери другой режим.';
    default:
      return fallback;
  }
}

// Do not forward provider model IDs or raw hidden reasoning from SDK messages.
export function publicBlocks(content) {
  if (!Array.isArray(content)) return [];
  return content.flatMap(block => {
    if (block.type === 'text') return [{ type: 'text', text: block.text }];
    if (block.type === 'tool_use') return [{ type: 'tool_use', id: block.id, name: block.name, input: block.input }];
    return [];
  });
}
