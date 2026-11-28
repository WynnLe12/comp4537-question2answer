// A small client for the Telegram Bot API (https://core.telegram.org/bots/api) over Node's fetch.
// Errors name the method and Telegram's description, never the URL, which holds the bot token.
class TelegramError extends Error {
  constructor(method, status, description) {
    super(`Telegram ${method} failed (${status}): ${description}`);
    Object.assign(this, { method, status, description });
  }
}

function createTelegramClient({ token, fetchImpl = globalThis.fetch, apiBase = 'https://api.telegram.org' }) {
  if (!token) throw new Error('TELEGRAM_BOT_TOKEN is required');
  async function call(method, params = {}, { signal } = {}) {
    let response;
    try {
      response = await fetchImpl(`${apiBase}/bot${token}/${method}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(params), signal,
      });
    } catch (error) {
      if (error.name === 'AbortError') throw error;
      throw new TelegramError(method, 0, 'network error');
    }
    const data = await response.json().catch(() => ({}));
    if (!data.ok) throw new TelegramError(method, response.status, data.description ?? 'no description');
    return data.result;
  }
  return {
    call,
    sendMessage: (chatId, text, extra = {}) => call('sendMessage', { chat_id: chatId, text, parse_mode: 'HTML', link_preview_options: { is_disabled: true }, ...extra }),
    editMessageText: (chatId, messageId, text, extra = {}) => call('editMessageText', { chat_id: chatId, message_id: messageId, text, parse_mode: 'HTML', link_preview_options: { is_disabled: true }, ...extra }),
    answerCallbackQuery: (id, text) => call('answerCallbackQuery', { callback_query_id: id, ...(text ? { text } : {}) }),
    getUpdates: (offset, timeout, options) => call('getUpdates', { offset, timeout, allowed_updates: ['message', 'callback_query'] }, options),
    deleteWebhook: () => call('deleteWebhook', {}),
    getWebhookInfo: () => call('getWebhookInfo', {}),
    setWebhook: (url, secret) => call('setWebhook', { url, secret_token: secret, allowed_updates: ['message', 'callback_query'] }),
    setMyCommands: commands => call('setMyCommands', { commands }),
  };
}

// Long polling for local development: no public URL or HTTPS needed. Each update is handled in
// order; a failure in one is logged and polling carries on.
// Telegram refuses getUpdates while the bot has a webhook, and removing it would take the bot away
// from the deployed server that set it, so polling does not start while one is set.
function startPolling(client, handleUpdate, { timeout = 30, onError = error => console.error(error.message), log = console } = {}) {
  const controller = new AbortController();
  let offset = 0;
  let stopped = false;
  const done = (async () => {
    const info = await client.getWebhookInfo().catch(error => { onError(error); return null; });
    if (info?.url) {
      log.error(`Telegram bot not started: this bot already sends its updates to a webhook (${new URL(info.url).host}), ` +
        'probably the deployed server. Use a different bot token here, or stop the server and clear it with deleteWebhook.');
      return;
    }
    while (!stopped) {
      let updates;
      try {
        updates = await client.getUpdates(offset, timeout, { signal: controller.signal });
      } catch (error) {
        if (stopped) break;
        onError(error);
        await new Promise(resolve => setTimeout(resolve, 5000));
        continue;
      }
      for (const update of updates) {
        offset = update.update_id + 1;
        await handleUpdate(update).catch(onError);
      }
    }
  })();
  return { stop: () => { stopped = true; controller.abort(); return done; } };
}

module.exports = { createTelegramClient, startPolling, TelegramError };
