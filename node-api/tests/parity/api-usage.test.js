const request = require('supertest');
const cheerio = require('cheerio');
const { randomBytes } = require('node:crypto');
const { readFile } = require('node:fs/promises');
const { join } = require('node:path');
const { createPool } = require('../../src/db');
const { createApiUsageRepository } = require('../../src/repositories/api-usage');
const { API_URL, UI_URL, siteDriver } = require('./post-helpers');

const pool = createPool();
const suffix = randomBytes(4).toString('hex');
const alice = request.agent(API_URL);
const bob = request.agent(API_URL);
const admin = siteDriver('api-usage-admin', UI_URL, pool);
const regular = siteDriver('api-usage-regular', UI_URL, pool);
const write = (agent, method, path, body) => agent[method]('/api/v1' + path).set('X-Q2A-Request', '1').send(body);
const get = (agent, path) => agent.get('/api/v1' + path);
const register = async (agent, handle) => (await write(agent, 'post', '/auth/register', {
  handle, email: handle + '@example.test', password: 'FixturePass123!'
}).expect(201)).body.user.id;
let aliceId, bobId, regularHandle;

beforeAll(async () => {
  aliceId = await register(alice, 'meter-a' + suffix);
  bobId = await register(bob, 'meter-b' + suffix);
  const adminHandle = 'meter-c' + suffix;
  regularHandle = 'meter-d' + suffix;
  await admin.register(adminHandle);
  await regular.register(regularHandle);
  await pool.execute('UPDATE qa_users SET level=100 WHERE handle=?', [adminHandle]);
});
afterAll(() => pool.end());

test('persists concurrent HTTP and repository increments and an idempotent migration preserves existing data', async () => {
  const repo = createApiUsageRepository(pool);
  const endpoint = '/api/v1/ai/evaluations';
  const endpointTotal = async () => (await repo.listEndpoints()).find(row => row.method === 'GET' && row.endpoint === endpoint)?.totalRequests ?? 0;
  expect((await get(alice, '/usage').expect(200)).body).toMatchObject({ totalRequests: 0, remainingFreeCalls: 20 });
  const baseline = await endpointTotal();
  await Promise.all(Array.from({ length: 19 }, () => get(alice, '/ai/evaluations').expect(200)));
  expect((await get(alice, '/usage').expect(200)).body).toMatchObject({ totalRequests: 19, remainingFreeCalls: 1 });
  await get(alice, '/ai/evaluations').expect(200);
  expect((await get(alice, '/usage').expect(200)).body).toMatchObject({ totalRequests: 20, allowanceExhausted: true, allowanceExceeded: false });
  await Promise.all([get(alice, '/ai/evaluations').expect(200), get(bob, '/ai/evaluations').expect(200)]);
  expect((await get(alice, '/usage').expect(200)).body).toMatchObject({ totalRequests: 21, remainingFreeCalls: 0, allowanceExceeded: true });
  await get(alice, '/ai/evaluations').expect(200);
  expect(await repo.totalForUser(aliceId)).toBe(22);
  expect(await repo.totalForUser(bobId)).toBe(1);
  expect(await endpointTotal()).toBe(baseline + 23);
  await expect(repo.increment({ userId: aliceId, method: 'GET', endpoint: 'x'.repeat(192) })).rejects.toThrow();
  expect(await repo.totalForUser(aliceId)).toBe(22);

  const migration = await readFile(join(__dirname, '../../migrations/003_api_usage.sql'), 'utf8');
  for (const statement of migration.split(';').map(value => value.trim()).filter(Boolean)) await pool.query(statement);
  const secondPool = createPool();
  try {
    expect(await createApiUsageRepository(secondPool).totalForUser(aliceId)).toBe(22);
  } finally {
    await secondPool.end();
  }
  const [[foreignKey]] = await pool.query(
    `SELECT DELETE_RULE FROM information_schema.REFERENTIAL_CONSTRAINTS
     WHERE CONSTRAINT_SCHEMA = DATABASE() AND CONSTRAINT_NAME = 'fk_node_api_usage_user'`
  );
  expect(foreignKey.DELETE_RULE).toBe('CASCADE');
});

const prefix = 'QA_AJAX_RESPONSE\n';
async function relay(client, view, code, after) {
  const response = await client.post('/').type('form').send({
    qa: 'ajax', qa_operation: 'api_usage', code, view, ...(after === undefined ? {} : { after })
  }).expect(200).expect('Cache-Control', /no-store/);
  expect(response.text.startsWith(prefix)).toBe(true);
  return JSON.parse(response.text.slice(prefix.length));
}

test('PHP usage displays and refreshes the signed-in user without counting the report itself', async () => {
  const client = regular._client;
  const page = await client.get('/?qa=api-usage').expect(200);
  const $ = cheerio.load(page.text);
  expect($('h1').text().trim()).toBe('My API Usage');
  const panel = $('[data-api-usage="summary"]');
  expect(panel).toHaveLength(1);
  expect(panel.find('[role=status]').first().text()).toBe('Loading API usage…');
  expect(panel.find('[data-warning]').text()).toContain('You have used all 20 free API calls.');
  expect(panel.find('[data-warning]').attr('hidden')).toBeDefined();
  expect($('script[src*="qa-api-usage.js"]')).toHaveLength(1);

  const code = panel.attr('data-code');
  const before = await relay(client, 'summary', code);
  expect(await relay(client, 'summary', code)).toEqual(before);
  const questions = await client.get('/?qa=questions').expect(200);
  const nextPanel = cheerio.load(questions.text)('[data-api-usage="summary"]');
  expect(nextPanel).toHaveLength(1);
  const after = await relay(client, 'summary', nextPanel.attr('data-code'));
  expect(after.totalRequests).toBeGreaterThan(before.totalRequests);
  const [[{ userid }]] = await pool.execute('SELECT userid FROM qa_users WHERE handle = ?', [regularHandle]);
  expect(after.totalRequests).toBe(await createApiUsageRepository(pool).totalForUser(userid));
});

test('different resource IDs are stored under one method and Express route template', async () => {
  const repo = createApiUsageRepository(pool);
  const endpoint = '/api/v1/posts/:postid';
  const total = async () => (await repo.listEndpoints()).find(row => row.method === 'PATCH' && row.endpoint === endpoint)?.totalRequests ?? 0;
  const before = await total();
  await write(alice, 'patch', '/posts/4294967294', { content: 'Example edit' }).expect(404);
  await write(bob, 'patch', '/posts/4294967295', { content: 'Another example edit' }).expect(404);
  expect(await total()).toBe(before + 2);
  expect((await repo.listEndpoints()).some(row => row.endpoint.includes('429496729'))).toBe(false);
});

test('administrator views use persisted statistics and include zero-use accounts without sensitive fields', async () => {
  const unused = request.agent(API_URL);
  const unusedId = await register(unused, 'meter-e' + suffix);
  const path = '/?qa=admin/api-usage';
  const $denied = cheerio.load((await regular._client.get(path).expect(200)).text);
  expect($denied('[data-api-usage=admin]')).toHaveLength(0);
  expect(await relay(regular._client, 'admin', 'unused')).toEqual({ error: { code: 'forbidden' } });
  expect(await relay(request(UI_URL), 'summary', 'unused')).toEqual({ error: { code: 'signIn' } });

  const $ = cheerio.load((await admin._client.get(path).expect(200)).text);
  const panel = $('[data-api-usage=admin]');
  expect(panel.find('caption').map((_, cell) => $(cell).text()).get()).toEqual(['API Endpoint Statistics', 'User API Consumption']);
  expect(panel.find('th').map((_, cell) => $(cell).text()).get()).toEqual(['Method', 'Endpoint', 'Total Requests', 'User', 'Email', 'Total Requests']);
  const code = panel.attr('data-code');
  expect(await relay(admin._client, 'admin', 'invalid')).toEqual({ error: { code: 'expired' } });
  const reports = await relay(admin._client, 'admin', code);
  expect(reports.endpoints).toEqual(await createApiUsageRepository(pool).listEndpoints());
  const paged = await relay(admin._client, 'admin', code, unusedId - 1);
  expect(paged.users.find(row => row.userId === unusedId)).toEqual({
    userId: unusedId, handle: 'meter-e' + suffix, email: 'meter-e' + suffix + '@example.test', totalRequests: 0
  });
  expect(paged).not.toHaveProperty('endpoints');
});
