const { Router } = require('express');
const path = require('node:path');
const { getAbsoluteFSPath } = require('swagger-ui-dist');
const specification = require('./openapi');

const assets = getAbsoluteFSPath();
const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Question2Answer API</title>
  <link rel="stylesheet" href="./swagger-ui.css">
</head>
<body>
  <div id="swagger-ui"></div>
  <script src="./swagger-ui-bundle.js"></script>
  <script src="./init.js"></script>
</body>
</html>`;

function documentationRoutes() {
  const router = Router();
  router.get('/', (req, res) => {
    if (!req.originalUrl.split('?')[0].endsWith('/')) return res.redirect(308, './doc/');
    res.type('html').send(html);
  });
  router.get('/openapi.json', (req, res) => res.json(specification));
  for (const filename of ['swagger-ui.css', 'swagger-ui-bundle.js']) {
    router.get('/' + filename, (req, res) => res.sendFile(path.join(assets, filename)));
  }
  router.get('/init.js', (req, res) => res.type('js').send(`
    SwaggerUIBundle({
      dom_id: '#swagger-ui',
      url: './openapi.json',
      deepLinking: true,
      validatorUrl: null,
      supportedSubmitMethods: []
    });
  `));
  return router;
}

module.exports = { documentationRoutes };
