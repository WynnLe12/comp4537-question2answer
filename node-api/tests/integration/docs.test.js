const request = require('supertest');
const { createApp } = require('../../src/app');
const { telegramRoutes } = require('../../src/telegram/routes');

function fullApp() {
  const deps = Object.fromEntries([
    'service', 'aiService', 'voteService', 'postService', 'postChangeService',
    'favoriteService', 'messageService', 'accountService', 'feedbackService', 'apiUsage',
    'userAdminService', 'siteAdminService', 'recalcService', 'uploadService', 'readPool'
  ].map(name => [name, {}]));
  return createApp({
    ...deps,
    identify: jest.fn(),
    telegramRoutes: telegramRoutes({ bot: {}, webhookSecret: 'test-only', repository: {} })
  });
}

test('serves the documentation and only its intended assets', async () => {
  const client = request(fullApp());
  await client.get('/doc').expect(308).expect('Location', './doc/');
  const { text } = await client.get('/doc/').expect(200).expect('Content-Type', /text\/html/)
    .expect('Content-Security-Policy', /script-src 'self'/);
  for (const file of ['swagger-ui.css', 'swagger-ui-bundle.js', 'init.js']) {
    expect(text).toContain('./' + file);
    await client.get('/doc/' + file).expect(200).expect('Content-Type', file.endsWith('.css') ? /css/ : /javascript/);
  }
  const initializer = await client.get('/doc/init.js').expect(200);
  expect(initializer.text).toContain('./openapi.json');
  expect(initializer.text).toContain('supportedSubmitMethods: []');
  await client.get('/doc/openapi.json').expect(200).expect('Content-Type', /application\/json/);
  await client.get('/doc/package.json').expect(404);
  await client.get('/doc/swagger-initializer.js').expect(404);
});

test('documentation stays outside application authentication and service calls', async () => {
  const service = { me: jest.fn(), login: jest.fn() };
  const identify = jest.fn();
  const client = request(createApp({ service, identify, aiService: { getUsage: jest.fn() } }));
  await client.get('/doc/openapi.json').set('Cookie', 'q2a_node_session=test-only').expect(200);
  expect(service.me).not.toHaveBeenCalled();
  expect(service.login).not.toHaveBeenCalled();
  expect(identify).not.toHaveBeenCalled();
});

test('OpenAPI covers all mounted application operations and identifies access requirements', async () => {
  const app = fullApp();
  const { body: spec } = await request(app).get('/doc/openapi.json').expect(200);
  const expected = new Set();
  const mounts = ['auth', 'ai', 'posts', 'questions', 'favorites', 'users', 'wall-posts',
    'messages', 'account', 'feedback', 'admin/usage', 'admin', 'usage', 'uploads', 'internal', 'telegram'].map(path => '/api/v1/' + path);

  function addRoutes(layers, prefix = '') {
    for (const { route } of layers.filter(layer => layer.route)) {
      for (const path of [route.path].flat()) {
        if (path === '/demo/') continue; // Trailing slash alias.
        const routePath = prefix + (prefix && path === '/' ? '' : path.replace(/:(\w+)/g, '{$1}'));
        for (const method of Object.keys(route.methods)) expected.add(method + ' ' + routePath);
      }
    }
  }
  addRoutes(app.router.stack);
  for (const layer of app.router.stack.filter(layer => layer.handle.stack && !layer.match('/doc'))) {
    const mount = mounts.find(prefix => layer.match(prefix) && layer.path === prefix);
    expect(mount).toBeDefined();
    addRoutes(layer.handle.stack, mount);
  }
  const actual = new Set();
  for (const [path, methods] of Object.entries(spec.paths)) {
    for (const [method, operation] of Object.entries(methods)) {
      actual.add(method + ' ' + path);
      const names = [...path.matchAll(/\{(\w+)\}/g)].map(([, name]) => name);
      expect((operation.parameters ?? []).filter(parameter => parameter.in === 'path').map(parameter => parameter.name)).toEqual(names);
      if (path.startsWith('/api/v1/admin/')) {
        expect(operation.security).toEqual([{ SessionCookie: [] }]);
        expect(operation.description).toMatch(/Site administrator/);
      }
    }
  }
  expect(actual).toEqual(expected);
  expect(spec.components.securitySchemes.SessionCookie).toMatchObject({ in: 'cookie', name: 'q2a_node_session' });
  expect(spec.paths['/api/v1/internal/reads'].post.security).toEqual([{ BridgeKey: [] }]);
  expect(spec.paths['/api/v1/telegram/webhook'].post.security).toEqual([{ TelegramSecret: [] }]);
});
