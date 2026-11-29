// Starts the Telegram bot when TELEGRAM_BOT_TOKEN is set; without it nothing here runs.
//   TELEGRAM_BOT_TOKEN      the token from @BotFather (keep it in .env, never commit it)
//   TELEGRAM_BOT_USERNAME   the bot's username, for t.me links
//   TELEGRAM_WEBHOOK_URL    public HTTPS URL of /api/v1/telegram/webhook; unset = long polling (local dev)
//   TELEGRAM_WEBHOOK_SECRET required with TELEGRAM_WEBHOOK_URL
//   TELEGRAM_ACCOUNTS       0 stops the bot creating Telegram-only accounts (default 1)
const { createTelegramClient, startPolling } = require('./client');
const { createTelegramRepository } = require('./repository');
const { createTelegramBot } = require('./bot');
const { telegramRoutes } = require('./routes');
const { setNotificationChannel } = require('../q2a/mail');

function startTelegram({ pool, readPool, postService, accountService, identify, apiUsage, env = process.env, log = console }) {
  const token = env.TELEGRAM_BOT_TOKEN;
  if (!token) return null;
  const botUsername = String(env.TELEGRAM_BOT_USERNAME ?? '').replace(/^@/, '');
  const webhookUrl = env.TELEGRAM_WEBHOOK_URL || null;
  const webhookSecret = env.TELEGRAM_WEBHOOK_SECRET || null;
  if (webhookUrl && !/^[A-Za-z0-9_-]{16,256}$/.test(webhookSecret ?? '')) {
    throw new Error('TELEGRAM_WEBHOOK_SECRET must be 16-256 letters, digits, _ or - when TELEGRAM_WEBHOOK_URL is set');
  }
  const client = createTelegramClient({ token });
  const repository = createTelegramRepository(pool, readPool);
  const bot = createTelegramBot({
    client, repository, postService, accountService, apiUsage, botUsername, allowAccounts: env.TELEGRAM_ACCOUNTS !== '0', log,
  });
  setNotificationChannel((userid, message) => bot.notifyUser(userid, message));
  client.setMyCommands(bot.menu.map(([command, description]) => ({ command, description }))).catch(error => log.error(error.message));

  let poller = null;
  if (webhookUrl) {
    client.setWebhook(webhookUrl, webhookSecret).then(() => log.log('Telegram bot listening on its webhook'), error => log.error(error.message));
  } else {
    poller = startPolling(client, bot.handleUpdate, { onError: error => log.error(error.message), log });
    log.log('Telegram bot starting with long polling');
  }
  return {
    bot,
    routes: telegramRoutes({ bot, repository, identify, botUsername, webhookSecret: webhookUrl ? webhookSecret : null }),
    stop: async () => { setNotificationChannel(null); if (poller) await poller.stop(); },
  };
}

module.exports = { startTelegram };
