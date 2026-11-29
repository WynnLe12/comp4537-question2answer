// HTTP side of the Telegram bot:
// - POST /api/v1/telegram/webhook: updates from Telegram when the bot runs in webhook mode. Telegram
//   sends the secret given to setWebhook in X-Telegram-Bot-Api-Secret-Token; anything else is refused.
// - POST /api/v1/telegram/link: a signed-in site user gets a one-time t.me link that connects their
//   Telegram chat to their account.
const { meteredRouter } = require('../http/api-usage');
const { timingSafeEqual } = require('node:crypto');
const { readToken, requireApiRequest } = require('../http/cookies');

const sameSecret = (given, expected) => {
  const a = Buffer.from(String(given ?? ''));
  const b = Buffer.from(String(expected));
  return a.length === b.length && timingSafeEqual(a, b);
};

function telegramRoutes({ bot = null, repository, identify, botUsername, webhookSecret = null }) {
  const router = meteredRouter({ exclude: ['/webhook'] });
  if (bot && webhookSecret) {
    router.post('/webhook', (req, res) => {
      if (!sameSecret(req.get('X-Telegram-Bot-Api-Secret-Token'), webhookSecret)) return res.status(403).json({ error: { code: 'forbidden' } });
      // Answer at once so Telegram does not resend; the bot replies through the API.
      res.sendStatus(200);
      bot.handleUpdate(req.body ?? {});
    });
  }
  router.post('/link', requireApiRequest, async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const user = await identify(readToken(req));
    if (!user) return res.status(401).json({ error: { code: 'unauthenticated' } });
    const { token, ttl } = await repository.createLinkToken(user.id);
    res.status(201).json({ url: `https://t.me/${botUsername}?start=${token}`, expiresIn: ttl });
  });
  router.get('/link', requireApiRequest, async (req, res) => {
    const user = await identify(readToken(req));
    if (!user) return res.status(401).json({ error: { code: 'unauthenticated' } });
    res.json({ linked: Boolean(await repository.chatForUser(user.id)) });
  });
  return router;
}

module.exports = { telegramRoutes };
