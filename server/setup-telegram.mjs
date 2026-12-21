import { telegramConfig, telegramWebhookPath } from './notifications.js';

const tg = telegramConfig();
if (!tg) {
  console.error('Укажи SPORTCHAT_ORIGIN (HTTPS), SPORTCHAT_TELEGRAM_BOT_TOKEN, SPORTCHAT_TELEGRAM_BOT_USERNAME и SPORTCHAT_TELEGRAM_WEBHOOK_SECRET.');
  process.exitCode = 1;
} else {
  async function call(method, payload = {}) {
    const response = await fetch('https://api.telegram.org/bot' + tg.token + '/' + method, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
      redirect: 'error', signal: AbortSignal.timeout(10_000),
    });
    const data = await response.json().catch(() => null);
    if (!response.ok || !data?.ok) throw new Error(method + ': HTTP ' + response.status);
    return data.result;
  }
  try {
    const target = tg.origin + telegramWebhookPath;
    const bot = await call('getMe');
    if (bot.username?.toLowerCase() !== tg.username.toLowerCase()) throw new Error('Имя бота не совпадает с токеном.');
    const before = await call('getWebhookInfo');
    if (before.url && before.url !== target && process.argv[2] !== '--replace-existing-webhook') {
      throw new Error('У бота уже настроен другой webhook. Возьми отдельного бота или осознанно используй --replace-existing-webhook.');
    }
    await call('setWebhook', { url:target, secret_token:tg.secret, allowed_updates:['message'],
      drop_pending_updates:false, max_connections:4 });
    const after = await call('getWebhookInfo');
    if (after.url !== target) throw new Error('Telegram не подтвердил адрес.');
    console.log('Telegram подтвердил webhook: ' + target + '. Проверь подключение личным сообщением.');
  } catch (e) {
    // Network errors may include the URL with the bot token; never print them.
    const msg = /^(getMe|getWebhookInfo|setWebhook): HTTP \d{3}$|^(Имя бота|У бота|Telegram не подтвердил)/u.test(e.message) ?
      e.message : 'Не удалось связаться с Telegram.';
    console.error(msg); process.exitCode = 1;
  }
}
