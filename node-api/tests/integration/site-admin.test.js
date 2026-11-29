const request = require('supertest');
const { createApp } = require('../../src/app');
const { createApiUsageService } = require('../../src/services/api-usage');
const { createAuthService } = require('../../src/services/auth');
const { createRecalcService } = require('../../src/services/recalc');
const { createSiteAdminService } = require('../../src/services/site-admin');
const { FLAGS, LEVEL } = require('../../src/q2a/permissions');
const { fakeRepository, optionsWith } = require('./fake-repository');

describe('admin option rules (admin-default.php, qa_default_option())', () => {
  const { normalize, defaultOption } = createSiteAdminService({}, { identify: async () => null });
  const options = values => ({ get: name => values[name] ?? '' });
  test('numbers and checkboxes become integers, within their limits', () => {
    expect(normalize('max_rate_user_qs', '12abc')).toBe(12);
    expect(normalize('flagging_hide_after', '1')).toBe(2);
    expect(normalize('page_size_qs', '5000')).toBe(50);
    expect(normalize('captcha_on_feedback', null)).toBe(0);
  });
  test('the site address gets a trailing slash and block lists are tidied', () => {
    expect(normalize('site_url', 'http://example.test')).toBe('http://example.test/');
    expect(normalize('block_bad_words', 'darn,  heck;gosh')).toBe('darn , heck , gosh');
    expect(normalize('block_ips_write', '10.0.0.1 - 10.0.0.9, 192.168.*.*')).toBe('10.0.0.1-10.0.0.9 , 192.168.*.*');
  });
  test('defaults that depend on the host and on other options', () => {
    const site = { host: 'www.example.org', https: true, directory: '/qa' };
    expect(defaultOption('site_url', options({}), site)).toBe('https://www.example.org/qa/');
    expect(defaultOption('from_email', options({}), site)).toBe('no-reply@example.org');
    expect(defaultOption('site_title', options({}), site)).toBe('Example Q&A');
    expect(defaultOption('show_custom_sidebar', options({ custom_sidebar: 'x' }), site)).toBe(1);
    expect(defaultOption('mailing_body', options({ site_title: 'S', site_url: 'http://s/' }), site)).toBe('\n\n\n--\nS\nhttp://s/');
  });
});

describe('site administration routes (service replaced)', () => {
  const calls = [];
  const proxy = () => new Proxy({}, { get: (target, name) => async req => { calls.push([name, req]); return { state: '' }; } });
  const app = createApp({ service: {}, siteAdminService: proxy(), recalcService: proxy() });
  test('route each operation', async () => {
    calls.length = 0;
    const send = (method, url, body = {}) => request(app)[method](url).set('X-Q2A-Request', '1').send(body).expect(200);
    await send('put', '/api/v1/admin/options', { values: {} });
    await send('post', '/api/v1/admin/options/reset', { names: [] });
    await send('post', '/api/v1/admin/categories');
    await send('put', '/api/v1/admin/categories/4');
    await send('delete', '/api/v1/admin/categories/4');
    await send('post', '/api/v1/admin/pages');
    await send('delete', '/api/v1/admin/widgets/2');
    await send('post', '/api/v1/admin/user-titles');
    await send('put', '/api/v1/admin/user-fields/3');
    await send('post', '/api/v1/admin/recalc', { state: 'dorecountposts' });
    await send('post', '/api/v1/admin/mailing/step');
    await send('put', '/api/v1/admin/plugins', { directories: [] });
    expect(calls.map(([name]) => name)).toEqual(['saveOptions', 'resetOptions', 'saveCategory', 'saveCategory', 'deleteCategory', 'savePage', 'deleteWidget', 'saveUserTitle', 'saveUserField', 'perform', 'mailingStep', 'setEnabledPlugins']);
    expect(calls[3][1].body.categoryid).toBe(4);
  });
});

describe('admin AI usage route', () => {
  const users = {
    admin: { id: 1, level: LEVEL.ADMIN, flags: 0, email: 'private@example.test' },
    super: { id: 2, level: LEVEL.SUPER, flags: 0 },
    regular: { id: 3, level: LEVEL.BASIC, flags: 0 },
    moderator: { id: 4, level: LEVEL.MODERATOR, flags: 0 },
    blocked: { id: 5, level: LEVEL.ADMIN, flags: FLAGS.USER_BLOCKED },
  };
  const stats = {
    totalRecordedRequests: 2,
    successfulEvaluations: 1,
    failedProviderAttempts: 1,
    totalRecordedTokens: 42,
    byDate: [{ date: '2026-11-20', requests: 2 }],
    byStatus: [{ statusCode: 200, requests: 1 }, { statusCode: 502, requests: 1 }],
  };
  const getUsageStatistics = jest.fn().mockResolvedValue(stats);
  const app = createApp({
    service: {},
    siteAdminService: createSiteAdminService({}, {
      identify: async token => Object.hasOwn(users, token) ? users[token] : null,
      aiRepository: { getUsageStatistics },
    }),
  });
  const getUsage = () => request(app).get('/api/v1/admin/ai/usage');

  beforeEach(() => getUsageStatistics.mockClear());

  test.each(['admin', 'super'])('returns aggregate statistics with no-store for %s', async token => {
    const response = await getUsage().set('Cookie', `q2a_node_session=${token}`)
      .expect(200).expect('Cache-Control', 'no-store');
    expect(response.body).toEqual(stats);
    expect(getUsageStatistics).toHaveBeenCalledTimes(1);
  });

  test.each(['regular', 'moderator', 'blocked'])('rejects %s before querying the usage table', async token => {
    const response = await getUsage().set('Cookie', `q2a_node_session=${token}`).expect(403);
    expect(response.body).toEqual({ error: { code: 'no_privileges' } });
    expect(getUsageStatistics).not.toHaveBeenCalled();
  });

  test('requires an authenticated session', async () => {
    await getUsage().expect(401, { error: { code: 'unauthenticated' } });
    expect(getUsageStatistics).not.toHaveBeenCalled();
  });
});

describe('site administration write authorization', () => {
  async function setup(level, flags, { metered = true } = {}) {
    const user = { userid: 1, level, flags };
    const sessions = new Set();
    const auth = createAuthService({
      findById: async () => ({ ...user }),
      createSession: async (id, hash) => sessions.add(hash),
      findSession: async hash => sessions.has(hash) ? { ...user } : null,
    }, { jwtSecret: 'site-admin-authorization-test-secret' });
    const token = level === null ? null : (await auth.startSession(user.userid, '127.0.0.1')).token;
    const identify = token => token ? auth.me(token) : null;
    const fake = fakeRepository({
      findActor: () => ({ ...user }),
      loadOptions: optionsWith(),
      countOf: 0,
      postsForDeleting: [7],
    });
    const increment = jest.fn();
    const deletePost = jest.fn();
    const app = createApp({
      service: auth,
      apiUsage: metered ? createApiUsageService({ increment }, { identify }) : null,
      siteAdminService: createSiteAdminService(fake.repository, { identify }),
      recalcService: createRecalcService(fake.repository, { identify, postChangeService: { deletePost } }),
    });
    const call = (method, path) => {
      const req = request(app)[method](`/api/v1/admin${path}`).set('X-Q2A-Request', '1');
      return token ? req.set('Cookie', `q2a_node_session=${token}`) : req;
    };
    return { auth, token, user, fake, increment, deletePost, call };
  }

  const saveOptions = call => call('put', '/options').send({ values: { site_title: 'Updated' } });
  const recalc = (call, state = 'dorecountposts_postcount') => call('post', '/recalc').send({ state });

  test.each([
    ['anonymous', null, 0, 401, 'unauthenticated'],
    ['regular user', LEVEL.BASIC, 0, 403, 'no_privileges'],
    ['blocked administrator', LEVEL.ADMIN, FLAGS.USER_BLOCKED, 403, 'no_privileges'],
    ['blocked super administrator', LEVEL.SUPER, FLAGS.USER_BLOCKED, 403, 'no_privileges'],
  ])('rejects a %s before writing usage counters or doing admin work', async (name, level, flags, status, code) => {
    const { call, fake, increment, deletePost } = await setup(level, flags);
    const error = { error: { code } };
    await saveOptions(call).expect(status, error);
    await call('put', '/default-avatar').set('Content-Type', 'image/png').send(Buffer.from('image')).expect(status, error);
    await call('post', '/mailing/test').send({}).expect(status, error);
    await recalc(call, 'dodeletehidden_comments\t1\t0\t0').expect(status, error);
    expect(fake.calls).toEqual([]);
    expect(fake.afterCommit).toEqual([]);
    expect(deletePost).not.toHaveBeenCalled();
    expect(increment).not.toHaveBeenCalled();
  });

  test.each([LEVEL.ADMIN, LEVEL.SUPER])('preserves option writes and recalculation for level %i', async level => {
    const { call, fake, increment } = await setup(level, 0);
    await saveOptions(call).expect(200, { saved: { site_title: 'Updated' }, recalcHotness: false });
    await recalc(call).expect(200, { state: 'dorecountposts_votecount\t0\t0\t0' });
    expect(fake.named('setOption')).toEqual([['setOption', 'site_title', 'Updated']]);
    expect(fake.named('qcountUpdate')).toEqual([['qcountUpdate']]);
    expect(increment.mock.calls.map(([entry]) => entry.endpoint)).toEqual(['/api/v1/admin/options', '/api/v1/admin/recalc']);
  });

  test.each([true, false])('denies a session after blocking its account (metering enabled: %s)', async metered => {
    const { call, user, auth, token, fake, increment } = await setup(LEVEL.ADMIN, 0, { metered });
    await saveOptions(call).expect(200);
    await recalc(call).expect(200);
    fake.calls.length = 0;
    increment.mockClear();

    user.flags |= FLAGS.USER_BLOCKED;
    await expect(auth.me(token)).resolves.toMatchObject({ id: user.userid, flags: FLAGS.USER_BLOCKED });
    const error = { error: { code: 'no_privileges' } };
    await saveOptions(call).expect(403, error);
    await recalc(call, 'invalid').expect(403, error);
    expect(fake.calls).toEqual(metered ? [] : [['findActor', user.userid], ['findActor', user.userid]]);
    expect(increment).not.toHaveBeenCalled();
  });
});
