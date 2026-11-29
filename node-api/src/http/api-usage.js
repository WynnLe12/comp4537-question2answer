const { Router } = require('express');
const { readToken } = require('./cookies');

async function countRequest(req, res, next) {
  const usage = req.app.locals.apiUsage;
  if (usage && req.method !== 'HEAD') {
    const base = req.baseUrl.toLowerCase();
    const endpoint = req.route.path === '/' ? base : base + req.route.path;
    await usage.recordRequest({ method: req.method, endpoint, token: readToken(req), actor: req.aiUser });
  }
  next();
}

// Add accounting immediately before the final route handler, after router and route guards.
// Route methods remain registered with Express, which supplies the matched path template.
function meteredRouter({ exclude = [], authorize } = {}) {
  const router = Router();
  for (const method of ['get', 'post', 'put', 'patch', 'delete']) {
    const register = router[method].bind(router);
    router[method] = (path, ...handlers) => {
      if (!exclude.includes(path)) {
        const meter = authorize ? async (req, res, next) => {
          if (req.app.locals.apiUsage) await authorize(readToken(req));
          return countRequest(req, res, next);
        } : countRequest;
        handlers.splice(-1, 0, meter);
      }
      return register(path, ...handlers);
    };
  }
  return router;
}

module.exports = { countRequest, meteredRouter };
