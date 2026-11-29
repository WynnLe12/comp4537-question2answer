const request = require('supertest');
const { createApp } = require('../../src/app');
const { createApiUsageService } = require('../../src/services/api-usage');
const { telegramRoutes } = require('../../src/telegram/routes');

function fixture() {
  const users = {
    alice: { id: 1, level: 0, flags: 0 },
    bob: { id: 2, level: 0, flags: 0 },
    admin: { id: 3, level: 100, flags: 0 },
    blocked: { id: 4, level: 100, flags: 2 }
  };
  const totals = new Map();
  const repository = {
    increment: jest.fn(async ({ userId }) => {
      if (userId) totals.set(userId, (totals.get(userId) ?? 0) + 1);
    }),
    totalForUser: async id => totals.get(id) ?? 0,
    listEndpoints: jest.fn(async () => [{ method: 'GET', endpoint: '/api/v1/ai/evaluations', totalRequests: 1 }]),
    listUsers: jest.fn(async () => [{ userId: 2, handle: 'bob', email: 'bob@example.test', totalRequests: 0 }])
  };
  const identify = async token => users[token] ?? null;
  const apiUsage = createApiUsageService(repository, { identify });
  const authResult = { token: 'alice', user: users.alice, ttl: 86400 };
  const postChangeService = {
    editPost: jest.fn(async ({ postid }) => ({ id: postid })),
    deletePost: jest.fn(async ({ postid }) => ({ id: postid, deleted: true }))
  };
  const aiService = {
    evaluate: jest.fn(async () => ({ evaluationId: 19, feedback: 'Saved evaluation.' })),
    getHistory: async () => [],
    getUsage: async () => ({ totalRecordedRequests: 0 }),
    getAnswerEvaluation: async () => null
  };
  const webhook = jest.fn();
  const readPool = { getConnection: jest.fn(async () => ({ query: async () => [[], []], release() {} })) };
  const app = createApp({
    apiUsage, identify, aiService, postChangeService, readPool, bridgeSecret: 'fixture-only',
    voteService: { vote: async () => ({ vote: 1 }) },
    postService: { createQuestion: async () => ({ id: 42, type: 'Q', queued: false }) },
    siteAdminService: { getAiUsage: async () => ({ totalRecordedRequests: 0 }) },
    service: { login: async () => authResult, register: async () => authResult, me: identify, logout: async () => {} },
    telegramRoutes: telegramRoutes({ bot: { handleUpdate: webhook }, webhookSecret: 'fixture-only', identify,
      repository: { chatForUser: async () => 123 } })
  });
  const client = request(app);
  return { client, repository, postChangeService, aiService, webhook, totals };
}

const cookie = user => 'q2a_node_session=' + user;
const get = (client, path, user = 'alice') => client.get('/api/v1' + path).set('Cookie', cookie(user));
const write = (client, method, path, body = {}, user = 'alice') =>
  client[method]('/api/v1' + path).set('Cookie', cookie(user)).set('X-Q2A-Request', '1').send(body);

test('returns 0, 19, 20 and 21 correctly and continues serving functional requests', async () => {
  const { client } = fixture();
  const verify = async (totalRequests, remainingFreeCalls, allowanceExhausted, allowanceExceeded) => {
    const result = await get(client, '/usage?userId=2').expect(200);
    expect(result.body).toEqual({ totalRequests, freeAllowance: 20, remainingFreeCalls, allowanceExhausted, allowanceExceeded });
  };
  await verify(0, 20, false, false);
  await Promise.all(Array.from({ length: 19 }, () => get(client, '/ai/evaluations').expect(200)));
  await verify(19, 1, false, false);
  await write(client, 'post', '/questions').expect(201);
  await verify(20, 0, true, false);
  await write(client, 'patch', '/posts/456').expect(200);
  await verify(21, 0, true, true);
  await write(client, 'delete', '/posts/457').expect(200);
  await verify(22, 0, true, true);
  expect((await get(client, '/usage', 'bob').expect(200)).body.totalRequests).toBe(0);
});

test('normalizes method and route, records anonymous endpoint traffic and validation failures', async () => {
  const { client, repository } = fixture();
  await write(client, 'patch', '/posts/123').expect(200);
  await write(client, 'patch', '/POSTS/456?x=7').expect(200);
  await write(client, 'put', '/posts/123/vote', { vote: 20 }).expect(400);
  await client.get('/api/v1/ai/answers/12/evaluation').set('X-User-Id', '1').expect(200);
  await write(client, 'delete', '/posts/456').expect(200);
  expect(repository.increment.mock.calls.flat()).toEqual([
    { userId: 1, method: 'PATCH', endpoint: '/api/v1/posts/:postid' },
    { userId: 1, method: 'PATCH', endpoint: '/api/v1/posts/:postid' },
    { userId: 1, method: 'PUT', endpoint: '/api/v1/posts/:postid/vote' },
    { userId: null, method: 'GET', endpoint: '/api/v1/ai/answers/:answerId/evaluation' },
    { userId: 1, method: 'DELETE', endpoint: '/api/v1/posts/:postid' }
  ]);
});

test('keeps identity, operational traffic and usage reports outside accounting', async () => {
  const { client, repository, webhook } = fixture();
  for (const path of ['/auth/register', '/auth/login', '/auth/logout']) await write(client, 'post', path);
  for (const path of ['/auth/me', '/usage', '/ai/usage', '/admin/usage/users', '/admin/usage/endpoints', '/admin/ai/usage']) {
    await get(client, path, 'admin').expect(200);
  }
  await client.get('/health').set('Cookie', cookie('alice')).expect(200);
  await client.get('/doc/openapi.json').set('Cookie', cookie('alice')).expect(200);
  await client.head('/api/v1/ai/evaluations').set('Cookie', cookie('alice')).expect(200);
  await client.options('/api/v1/questions').set('Origin', 'http://localhost:8081').expect(204);
  await client.post('/api/v1/questions').send({}).expect(403);
  await client.get('/api/v1/missing').expect(404);
  await client.post('/api/v1/telegram/webhook').set('X-Telegram-Bot-Api-Secret-Token', 'fixture-only').send({ update_id: 1 }).expect(200);
  expect(webhook).toHaveBeenCalledTimes(1);
  expect(repository.increment).not.toHaveBeenCalled();
});

test('metered bridge batches require the bridge secret and a verified cookie for personal usage', async () => {
  const { client, repository } = fixture();
  const setup = { name: 'qa_db_time_selectspec', args: [] };
  const content = { name: 'qa_db_full_post_selectspec', args: [1, 9] };
  const bridge = (key, user, reads) => client.post('/api/v1/internal/reads')
    .set('X-Q2A-Bridge-Key', key).set('X-User-Id', '1').set('Cookie', cookie(user)).send({ reads });
  await bridge('wrong', 'alice', [content]).expect(404);
  await bridge('fixture-only', 'alice', [setup]).expect(200);
  await bridge('fixture-only', 'invalid', [content]).expect(200);
  await bridge('fixture-only', 'alice', [setup, content, content]).expect(200);
  expect(repository.increment.mock.calls.flat()).toEqual([
    { userId: null, method: 'POST', endpoint: '/api/v1/internal/reads' },
    { userId: 1, method: 'POST', endpoint: '/api/v1/internal/reads' }
  ]);
});

test('counts admitted cache hits and preserves independent AI throttling', async () => {
  const { client, repository, aiService } = fixture();
  for (let attempt = 0; attempt < 10; attempt++) {
    const response = await write(client, 'post', '/ai/evaluate', { answerId: 5 }).expect(200);
    expect(response.body.evaluationId).toBe(19);
  }
  await write(client, 'post', '/ai/evaluate', { answerId: 5 }).expect(429);
  expect(aiService.evaluate).toHaveBeenCalledTimes(10);
  expect(repository.increment).toHaveBeenCalledTimes(10);
  expect((await get(client, '/ai/usage').expect(200)).body.totalRecordedRequests).toBe(0);
});

test('authorizes report access, validates cursor and stops before mutations when accounting fails', async () => {
  const { client, repository, postChangeService } = fixture();
  for (const path of ['/usage', '/admin/usage/endpoints', '/admin/usage/users']) await get(client, path, 'invalid').expect(401);
  for (const path of ['/admin/usage/endpoints', '/admin/usage/users']) {
    await get(client, path).expect(403);
    await get(client, path, 'blocked').expect(403);
    await get(client, path, 'admin').expect(200);
  }
  await get(client, '/admin/usage/users?after=1&after=2', 'admin').expect(400);
  await get(client, '/admin/usage/users?after=7', 'admin').expect(200);
  expect(repository.listUsers).toHaveBeenLastCalledWith(7, 51);
  repository.increment.mockRejectedValueOnce(new Error('DB unavailable'));
  await write(client, 'patch', '/posts/1').expect(503);
  expect(postChangeService.editPost).not.toHaveBeenCalled();
});
