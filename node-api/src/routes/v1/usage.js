const { Router } = require('express');
const { readToken, requireApiRequest } = require('../../http/cookies');

function usageRoutes(apiUsage, admin = false) {
  const router = Router();
  router.use(requireApiRequest);
  if (admin) {
    router.get('/endpoints', async (req, res) => res.json(await apiUsage.endpoints(readToken(req))));
    router.get('/users', async (req, res) => res.json(await apiUsage.users(readToken(req), req.query.after)));
  } else {
    router.get('/', async (req, res) => res.json(await apiUsage.summary(readToken(req))));
  }
  return router;
}

module.exports = { usageRoutes };
