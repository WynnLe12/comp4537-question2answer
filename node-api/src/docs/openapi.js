const { cookieName } = require('../http/cookies');

const paths = {};
const string = { type: 'string' };
const boolean = { type: 'boolean' };
const integer = { type: 'integer' };
const id = { type: 'integer', minimum: 1, maximum: 4294967295 };
const blobId = { type: 'string', pattern: '^[0-9]+$' };
const array = items => ({ type: 'array', items });
const choice = (...values) => ({ enum: values });
const nullable = schema => ({ anyOf: [schema, { type: 'null' }] });
const object = (properties = {}, required = []) => ({
  type: 'object', properties, ...(required.length ? { required } : {})
});
const map = additionalProperties => ({ type: 'object', additionalProperties });
const json = (schema, example) => ({ 'application/json': { schema, example } });
const body = (properties, example, required = []) => ({
  required: required.length > 0, content: json(object(properties, required), example)
});
const binary = media => ({
  required: true, content: Object.fromEntries(media.map(type => [type, { schema: { type: 'string', format: 'binary' } }]))
});
const errorSchema = object({
  error: object({ code: string, fields: map(string), maxSize: integer }, ['code'])
}, ['error']);
const errorDescriptions = {
  400: 'Invalid input or malformed JSON', 401: 'Authentication required or credentials rejected',
  403: 'Request or operation forbidden', 404: 'Resource unavailable', 409: 'Conflict',
  413: 'Request body too large', 429: 'Request limit reached', 502: 'AI provider failed',
  503: 'Service unavailable', 504: 'AI provider timed out'
};
const commandHeader = {
  in: 'header', name: 'X-Q2A-Request', required: true, schema: choice('1'),
  description: 'Required on application writes. Send application/json, or the binary media type shown for uploads.'
};
const cookieHeader = {
  description: 'Sets or clears the host-only session cookie as applicable. HttpOnly, SameSite=Strict, Path=/api/v1, and Secure in production.',
  schema: string
};
const visitorHeader = {
  description: 'May set the HttpOnly qa_id cookie to identify an anonymous Q2A visitor.', schema: string
};
const rateHeaders = {
  'Retry-After': { description: 'Seconds until retry, or an HTTP date when supplied by the provider.', schema: string },
  RateLimit: { description: 'Current rate limit information when the request reaches the limiter.', schema: string },
  'RateLimit-Policy': { description: 'Applicable in-memory policy when the request reaches the limiter.', schema: string }
};
const accessRules = {
  public: { security: [], description: 'Public.' },
  optional: { security: [{}, { SessionCookie: [] }], description: 'A valid session identifies the caller. Q2A site options and resource visibility govern guest access.' },
  user: { security: [{ SessionCookie: [] }], description: 'Signed-in user. Q2A permission and ownership checks apply where relevant.' },
  moderator: { security: [{ SessionCookie: [] }], description: 'Signed-in user with the Q2A moderation or account-management permission required for this action and target.' },
  admin: { security: [{ SessionCookie: [] }], description: 'Site administrator privileges required.' },
  bridge: { security: [{ BridgeKey: [] }], description: 'Internal PHP service request. Available on the private API listener.' },
  telegram: { security: [{ TelegramSecret: [] }], description: 'Internal service callback from Telegram. Available in webhook mode.' }
};
const pathSchemas = {
  type: choice('questions', 'users', 'tags', 'categories'), box: choice('inbox', 'outbox'),
  handle: { ...string, maxLength: 20 }
};

function operation(method, path, tag, summary, options = {}) {
  const {
    access = 'user', description = '', payload, example, schema, status = 200, errors = {},
    headers, query = [], parameter = {}, textResponse, command = method !== 'get', rate = false
  } = options;
  const authorization = accessRules[access];
  const parameters = Array.from(path.matchAll(/\{(\w+)\}/g), ([, name]) => ({
    name, in: 'path', required: true, schema: parameter[name] ?? pathSchemas[name] ?? id
  }));
  if (command) parameters.push(commandHeader);
  parameters.push(...query);

  const success = { description: status === 201 ? 'Created' : status === 204 ? 'No content' : status === 302 ? 'Redirect to the local PHP login page' : 'Success' };
  if (example !== undefined) {
    const required = Object.keys(example);
    success.content = json(schema ?? object(Object.fromEntries(required.map(key => [key, exampleSchema(example[key])])), required), example);
  }
  if (textResponse) success.content = { 'text/plain': { schema: string, example: textResponse } };
  if (headers || rate) success.headers = { ...(rate ? rateHeaders : {}), ...headers };

  const responses = { [status]: success };
  for (const [code, error] of Object.entries({ 503: 'service_unavailable', ...errors })) {
    const examples = [...new Set([error].flat().concat(
      code === '400' && method !== 'get' ? ['invalid_json'] : [],
      code === '403' && command ? ['request_not_allowed'] : []
    ))];
    responses[code] = {
      description: errorDescriptions[code],
      content: { 'application/json': {
        schema: errorSchema,
        examples: Object.fromEntries(examples.map(code => [code, { value: { error: { code } } }]))
      } },
      ...(rate ? { headers: rateHeaders } : {})
    };
  }
  (paths[path] ??= {})[method] = {
    tags: [tag], summary, description: [authorization.description, description].filter(Boolean).join(' '),
    security: authorization.security, ...(parameters.length ? { parameters } : {}),
    ...(payload ? { requestBody: payload } : {}), responses
  };
}

function exampleSchema(value) {
  if (value === null) return { type: 'null' };
  if (Array.isArray(value)) return array(value.length ? exampleSchema(value[0]) : {});
  if (typeof value === 'object') {
    return object(Object.fromEntries(Object.entries(value).map(([key, item]) => [key, exampleSchema(item)])), Object.keys(value));
  }
  return { type: typeof value === 'number' ? (Number.isInteger(value) ? 'integer' : 'number') : typeof value };
}

const route = (tag, prefix) => (method, path, summary, options) =>
  operation(method, prefix + path, tag, summary, options);
const v1 = '/api/v1';
const writeErrors = { 400: 'invalid_json', 403: 'request_not_allowed', 413: 'payload_too_large' };
const userErrors = { ...writeErrors, 401: 'unauthenticated' };
const postErrors = { ...userErrors, 400: 'invalid_input', 404: 'post_not_found' };
const adminErrors = { ...userErrors, 400: ['invalid_input', 'validation_failed'], 403: 'no_privileges' };

operation('get', '/health', 'Service', 'Check database-backed API health', { access: 'public', example: { status: 'ok' } });
operation('get', '/demo', 'Service', 'Redirect to the development login page', {
  access: 'public', status: 302, description: 'Also accepts /demo/. Available on the local listener.',
  headers: { Location: { schema: string, example: 'http://localhost:8081/?qa=login' } }, textResponse: 'Found. Redirecting to http://localhost:8081/?qa=login'
});

const user = { id: 7, handle: 'reader', email: 'reader@example.com', level: 0, flags: 0 };
const password = { ...string, format: 'password' };
const newPassword = { ...password, minLength: 8 };
const auth = route('Authentication', v1 + '/auth');
auth('post', '/register', 'Create an account and establish a session', {
  access: 'public', status: 201, headers: { 'Set-Cookie': cookieHeader },
  description: 'The handle excludes reserved values and @, + and /. Email confirmation may restrict subsequent services.',
  payload: body({ handle: { ...string, minLength: 1, maxLength: 20 }, email: { ...string, format: 'email', maxLength: 80 }, password: newPassword },
    { handle: 'reader', email: 'reader@example.com', password: 'fictional-passphrase' }, ['handle', 'email', 'password']),
  example: { user }, errors: { ...writeErrors, 400: 'validation_failed', 409: 'validation_failed', 429: 'rate_limited' }
});
auth('post', '/login', 'Sign in with email or handle and password', {
  access: 'public', headers: { 'Set-Cookie': cookieHeader },
  description: 'JWT expires after 24 hours by default, with a browser session cookie. With remember=true, the token and persistent cookie last 30 days.',
  payload: body({ emailhandle: { ...string, minLength: 1 }, password, remember: boolean },
    { emailhandle: 'reader@example.com', password: 'fictional-passphrase', remember: false }, ['emailhandle', 'password']),
  example: { user }, errors: { ...writeErrors, 400: 'validation_failed', 401: 'invalid_credentials', 429: 'rate_limited' }
});
auth('get', '/me', 'Read the current account', { example: { user }, errors: { 401: 'unauthenticated' } });
auth('post', '/logout', 'Revoke the current session and clear the cookie', {
  access: 'optional', status: 204, headers: { 'Set-Cookie': cookieHeader }, errors: writeErrors
});

const content = {
  content: { ...string, maxLength: 12000 }, format: choice('', 'html'), notify: boolean,
  email: nullable({ ...string, maxLength: 80 }), name: nullable(string)
};
const questionFields = {
  title: { ...string, maxLength: 800 }, tags: { anyOf: [string, array(string), { type: 'null' }] },
  categoryid: nullable(id), extra: nullable(string)
};
const questions = route('Questions', v1 + '/questions');
const posts = route('Posts', v1 + '/posts');
const createPost = (type, payload, description, action) => ({
  access: 'optional', status: 201, payload, description,
  headers: { 'Set-Cookie': visitorHeader },
  example: { id: 42, type, queued: false },
  errors: { ...postErrors, 400: ['invalid_input', 'validation_failed'], 409: 'duplicate_content', 429: action + '_limit' }
});
questions('post', '', 'Create a question', createPost('Q',
  body({ ...content, ...questionFields, followAnswerId: nullable(id) },
    { title: 'How do I test a JSON API?', content: 'I have a local test server.', tags: ['testing'] }, ['title']),
  'Site settings determine body, tags, category, anonymity and moderation requirements. Queued posts return Q_QUEUED.', 'ask'));
questions('post', '/{questionid}/answers', 'Create an answer', createPost('A',
  body(content, { content: 'Send a request and check its response.' }, ['content']),
  'Answer creation depends on question visibility and posting permissions. Queued answers return A_QUEUED.', 'answer'));
posts('post', '/{postid}/comments', 'Comment on a question or answer', createPost('C',
  body(content, { content: 'Can you share your test setup?' }, ['content']),
  'The path identifies the parent post. Queued comments return C_QUEUED.', 'comment'));
posts('patch', '/{postid}', 'Edit a question, answer or comment', {
  access: 'optional', description: 'Requires author or moderator privileges as configured. convertToCommentOn is available for answers where permitted.',
  payload: body({ ...content, ...questionFields, silent: boolean, convertToCommentOn: nullable(id) }, { content: 'Updated explanation.' }),
  example: { id: 42, type: 'A' }, errors: { ...postErrors, 400: ['invalid_input', 'validation_failed'], 403: 'edit_not_allowed', 429: 'comment_limit' }
});
posts('put', '/{postid}/vote', 'Set or remove the current caller’s vote', {
  payload: body({ vote: choice(-1, 0, 1) }, { vote: 1 }, ['vote']),
  example: { vote: 1, post: { id: 42, upvotes: 3, downvotes: 1, netvotes: 2 } },
  errors: { ...postErrors, 403: ['vote_not_allowed', 'vote_disabled_hidden', 'vote_disabled_queued', 'vote_must_confirm', 'vote_down_must_confirm'], 429: 'vote_limit' }
});
posts('post', '/{postid}/status', 'Hide, reshow, approve or reject a post', {
  access: 'optional', description: 'The action requires the corresponding post ownership or moderation permission.',
  payload: body({ action: choice('hide', 'reshow', 'approve', 'reject') }, { action: 'hide' }, ['action']),
  example: { id: 42, type: 'A_HIDDEN' }, errors: { ...postErrors, 403: ['hide_not_allowed', 'reshow_not_allowed', 'approve_not_allowed', 'reject_not_allowed'] }
});
posts('delete', '/{postid}', 'Permanently delete a hidden post', {
  access: 'optional', description: 'Requires Q2A delete permission for this post, including dependent posts where applicable.',
  example: { id: 42, deleted: true }, errors: { ...postErrors, 403: 'delete_not_allowed' }
});
posts('post', '/{postid}/claim', 'Claim a post authored with the current visitor cookie', {
  description: 'Requires a signed-in user and the matching anonymous visitor identity.',
  example: { id: 42, userid: 7 },
  errors: { ...postErrors, 403: 'claim_not_allowed', 429: ['ask_limit', 'answer_limit', 'comment_limit'] }
});
posts('put', '/{postid}/flag', 'Flag a post', {
  access: 'optional', example: { id: 42, flagcount: 1, type: 'A' },
  errors: { ...postErrors, 403: ['flag_not_allowed', 'flag_must_confirm', 'no_permission'], 429: 'flag_limit' }
});
posts('delete', '/{postid}/flag', 'Remove the caller’s flag', {
  access: 'optional', example: { id: 42, flagcount: 0 }, errors: { ...postErrors, 403: 'unflag_not_allowed' }
});
posts('delete', '/{postid}/flags', 'Clear all flags from a post', {
  access: 'moderator', example: { id: 42, flagcount: 0 }, errors: { ...postErrors, 403: 'clearflags_not_allowed' }
});
questions('put', '/{questionid}/selected-answer', 'Set or clear the selected answer', {
  access: 'optional', description: 'Requires ownership or the applicable selection permission. Send null to clear the selection.',
  payload: body({ answerId: nullable(id) }, { answerId: 42 }), example: { id: 41, selectedAnswerId: 42 },
  schema: object({ id, selectedAnswerId: nullable(id) }, ['id', 'selectedAnswerId']),
  errors: { ...postErrors, 403: 'select_not_allowed', 404: ['post_not_found', 'question_not_found', 'answer_not_found'] }
});
questions('post', '/{questionid}/close', 'Close a question with a note or duplicate reference', {
  access: 'optional', description: 'Requires the applicable close permission. Q2A may interpret the details as a duplicate question reference.',
  payload: body({ details: string }, { details: 'Resolved by an earlier question.' }, ['details']),
  example: { id: 41, closedBy: { note: 'Resolved by an earlier question.' } },
  schema: object({ id, closedBy: { oneOf: [object({ note: string }, ['note']), object({ duplicateOf: id }, ['duplicateOf'])] } }, ['id', 'closedBy']),
  errors: { ...postErrors, 400: 'validation_failed', 403: 'close_not_allowed', 404: ['post_not_found', 'question_not_found'] }
});
questions('delete', '/{questionid}/close', 'Reopen a closed question', {
  access: 'optional', description: 'Requires the applicable reopen permission.', example: { id: 41 },
  errors: { ...postErrors, 403: 'reopen_not_allowed', 404: ['post_not_found', 'question_not_found'] }
});

const favorites = route('Favorites', v1 + '/favorites');
for (const [method, favorite] of [['put', true], ['delete', false]]) {
  favorites(method, '/{type}/{entityid}', favorite ? 'Add an entity to the caller’s favorites' : 'Remove an entity from the caller’s favorites', {
    description: 'The path identifies the entity type and ID. The favorites service does not look up the target entity.',
    example: { entityType: 'questions', entityId: 41, favorite }, errors: { ...userErrors, 400: 'invalid_input', 403: 'favorite_not_allowed', 404: 'not_found' }
  });
}
const messages = route('Messages', v1);
const message = body({ content: { ...string, minLength: 1, maxLength: 12000 } }, { content: 'Thanks for the explanation.' }, ['content']);
const messageErrors = { ...userErrors, 400: ['invalid_input', 'validation_failed'], 404: 'user_not_found' };
messages('post', '/users/{handle}/messages', 'Send a private message', {
  status: 201, payload: message, example: { id: 21, to: { userid: 8, handle: 'author' }, emailed: false },
  errors: { ...messageErrors, 403: ['no_permission', 'messages_disabled'], 429: 'message_limit' }
});
messages('post', '/users/{handle}/wall', 'Write on a user’s wall', {
  status: 201, payload: message, example: { id: 21 },
  errors: { ...messageErrors, 403: ['no_permission', 'wall_blocked', 'wall_must_confirm', 'wall_must_be_approved'], 429: 'wall_limit' }
});
messages('delete', '/wall-posts/{messageid}', 'Delete a wall post where permitted', {
  example: { id: 21, deleted: true }, errors: { ...userErrors, 403: 'delete_not_allowed', 404: 'message_not_found' }
});
messages('delete', '/messages/{box}/{messageid}', 'Hide a private message from the caller’s inbox or outbox', {
  example: { id: 21, box: 'inbox', deleted: true }, errors: { ...userErrors, 404: ['not_found', 'message_not_found'] }
});

const profile = map(nullable(string));
const account = route('Account', v1 + '/account');
account('patch', '', 'Update the current account profile', {
  payload: body({ handle: string, email: string, avatar: choice('', 'uploaded', 'gravatar'), profile, messages: boolean, wallPosts: boolean, mailings: boolean },
    { profile: { location: 'Vancouver' } }),
  example: { user: { id: 7, handle: 'reader', email: 'reader@example.com', flags: 0 }, errors: {} }, errors: userErrors
});
account('put', '/password', 'Change the current account password', {
  payload: body({ oldPassword: password, newPassword }, { oldPassword: 'old-fictional-password', newPassword: 'new-fictional-password' }, ['oldPassword', 'newPassword']),
  example: { changed: true }, errors: { ...userErrors, 400: 'invalid_input' }
});
account('post', '/confirmation-email', 'Send a confirmation email to the current account', {
  example: { sent: true }, errors: { ...userErrors, 503: 'service_unavailable' }
});
const handleCode = body({ handle: string, code: string }, { handle: 'reader', code: 'example-code' });
account('post', '/confirm-email', 'Confirm an account email address', {
  access: 'optional', description: 'Pass the confirmation code and handle for email-link verification, or confirm using the associated session and code.',
  payload: body({ handle: string, code: string }, { handle: 'reader', code: 'example-code' }, ['code']),
  example: { confirmed: true }, errors: { ...userErrors, 400: ['invalid_input', 'validation_failed', 'invalid_code'] }
});
account('post', '/password-reset', 'Request a password reset email', {
  access: 'public', description: 'Only available while signed out. The site settings determine whether a handle can be used.',
  payload: body({ emailHandle: string }, { emailHandle: 'reader@example.com' }, ['emailHandle']), example: { sent: true },
  errors: { ...writeErrors, 400: ['invalid_input', 'captcha_required'], 403: 'already_logged_in', 404: 'user_not_found' }
});
account('post', '/password-reset/complete', 'Set a new password using a reset code', {
  access: 'public', headers: { 'Set-Cookie': cookieHeader },
  payload: body({ emailHandle: string, code: string, newPassword }, { emailHandle: 'reader@example.com', code: 'example-code', newPassword: 'new-fictional-password' }, ['emailHandle', 'code', 'newPassword']),
  example: { user }, errors: { ...writeErrors, 400: ['validation_failed', 'invalid_code'], 403: 'already_logged_in' }
});
account('post', '/unsubscribe', 'Unsubscribe from mailing emails', {
  access: 'optional', description: 'Uses the current account or a handle and unsubscribe code.', payload: handleCode,
  example: { unsubscribed: true }, errors: { ...userErrors, 400: 'invalid_input' }
});
const images = binary(['image/*']);
account('put', '/avatar', 'Upload an avatar for the current account', {
  description: 'Send a raw image, up to 2 MiB. Image decoding errors may be returned in a 200 response.',
  payload: images, example: { avatar: { blobid: '5', width: 96, height: 96 } },
  schema: { oneOf: [object({ avatar: object({ blobid: blobId, width: integer, height: integer }, ['blobid', 'width', 'height']) }, ['avatar']), object({ error: string }, ['error'])] },
  errors: { ...userErrors, 429: 'upload_limit' }
});
operation('post', v1 + '/feedback', 'Feedback', 'Send feedback to the site team', {
  access: 'optional', description: 'Requires feedback to be enabled and the relevant Q2A permission. Browser defaults to User-Agent.',
  payload: body({ message: string, name: string, email: string, referer: string, browser: string }, { message: 'The example was helpful.' }, ['message']),
  example: { sent: true }, errors: { ...writeErrors, 400: ['invalid_input', 'validation_failed', 'captcha_required'], 403: 'no_permission', 404: 'not_found' }
});

const query = (name, schema, description) => ({ in: 'query', name, schema, description });
operation('post', v1 + '/uploads', 'Uploads', 'Upload an editor attachment', {
  access: 'optional', status: 201, payload: binary(['application/octet-stream', 'image/*']),
  description: 'Send raw file bytes. Q2A site and request limits apply and may be smaller than the transport limit.',
  query: [
    query('name', { ...string, maxLength: 255 }, 'Original filename'), query('maxSize', integer, 'Maximum size in bytes'),
    query('onlyImage', choice('1'), 'Set to 1 to accept images only'),
    query('maxWidth', integer, 'Maximum image width'), query('maxHeight', integer, 'Maximum image height')
  ],
  headers: { 'Set-Cookie': visitorHeader },
  example: { upload: { blobid: '5', bloburl: 'https://forum.example.com/?qa=blob&qa_blobid=5', format: 'png', width: 120, height: 80 } },
  schema: object({ upload: object({ blobid: blobId, bloburl: string, format: string, width: integer, height: integer }, ['blobid', 'bloburl', 'format']) }, ['upload']),
  errors: { ...writeErrors, 400: ['max_upload_size', 'image_not_read', 'validation_failed', 'general_error'], 403: 'no_permission', 429: 'upload_limit' }
});

const ai = route('AI evaluations and usage', v1 + '/ai');
const evaluation = {
  evaluationId: 16, score: 80, feedback: 'Clear explanation with room for one example.',
  suggestions: ['Add an example request.'], modelName: 'gpt-4.1-mini'
};
const evaluationFields = {
  evaluationId: integer, score: { type: 'integer', minimum: 0, maximum: 100 }, feedback: string,
  suggestions: array(string), modelName: string
};
const evaluationSchema = object(evaluationFields, Object.keys(evaluationFields));
const aiUsage = { totalRecordedRequests: 3, successfulEvaluations: 2, failedProviderAttempts: 1, totalRecordedTokens: 780 };
ai('get', '/answers/{answerId}/evaluation', 'Read the saved evaluation for the current version of a visible answer', {
  access: 'optional', description: 'Returns evaluation: null when no result matches the current question and answer text.',
  example: { evaluation }, schema: object({ evaluation: nullable(evaluationSchema) }, ['evaluation']),
  errors: { 400: 'invalid_input', 404: 'post_unavailable' }
});
ai('post', '/evaluate', 'Generate an answer evaluation or reuse a matching result', {
  description: 'Blocked users may be refused. With answerId the server reads the visible stored posts and reuses a current evaluation when present. If supplied, questionId must identify the parent question. Without answerId supply both nonblank texts. The in-memory limit is 10 calls per IP and 10 per user in 15 minutes, including cache hits. Provider requests time out after 30 seconds. The provider may also return a rate-limit error.',
  payload: {
    required: true, content: json({
      anyOf: [
        object({ answerId: id, questionId: nullable(id) }, ['answerId']),
        object({ answerId: { type: 'null' }, questionId: nullable(id), question: { ...string, minLength: 1, maxLength: 5000 }, answer: { ...string, minLength: 1, maxLength: 10000 } }, ['question', 'answer'])
      ]
    }, { question: 'How should I test a JSON API?', answer: 'Use an HTTP client and check the response.' })
  },
  example: { ...evaluation, tokensUsed: 390 }, schema: object({ ...evaluationFields, tokensUsed: nullable(integer) }, Object.keys(evaluationFields)),
  rate: true, errors: { ...userErrors, 400: 'invalid_input', 403: 'no_permission', 404: 'post_unavailable',
    429: ['ai_rate_limit_exceeded', 'ai_provider_rate_limited'], 502: ['ai_provider_unavailable', 'ai_provider_invalid_response'],
    503: ['service_unavailable', 'ai_provider_unavailable'], 504: 'ai_provider_timeout' }
});
const historyItem = {
  evaluation_id: 16, question_id: 41, answer_id: 42, question_text: 'How should I test this?',
  answer_text: 'Use an HTTP client.', score: 80, feedback: evaluation.feedback, suggestions: evaluation.suggestions,
  model_name: evaluation.modelName, created_at: '2026-01-10T12:00:00.000Z'
};
ai('get', '/evaluations', 'List the caller’s evaluation history', {
  description: 'Returns at most 50 evaluations generated for this account, newest first.',
  example: { evaluations: [historyItem] },
  schema: object({ evaluations: array({ ...exampleSchema(historyItem), properties: {
    ...exampleSchema(historyItem).properties, question_id: nullable(id), answer_id: nullable(id)
  } }) }, ['evaluations']), errors: { 401: 'unauthenticated' }
});
ai('get', '/usage', 'Read the caller’s AI provider statistics', {
  description: 'Counts recorded provider attempts for answer evaluation, including recorded provider failures. Cache hits and rejections before a provider attempt do not create usage rows.',
  example: aiUsage, errors: { 401: 'unauthenticated' }
});

const admin = route('Site administration', v1 + '/admin');
const adminOperation = (method, path, summary, options) =>
  admin(method, path, summary, { access: 'admin', errors: method === 'get' ? { 401: 'unauthenticated', 403: 'no_privileges' } : adminErrors, ...options });

const usage = route('API consumption', v1);
const usageCount = { anyOf: [{ type: 'integer', minimum: 0 }, { type: 'string', pattern: '^[0-9]+$' }] };
const summaryFields = {
  totalRequests: usageCount, freeAllowance: choice(20),
  remainingFreeCalls: { type: 'integer', minimum: 0, maximum: 20 },
  allowanceExhausted: boolean, allowanceExceeded: boolean
};
usage('get', '/usage', 'Read your general API consumption', {
  description: 'Returns only the current account’s usage. At 19 calls there is 1 remaining. At 20, allowanceExhausted becomes true. At 21, allowanceExceeded also becomes true. Calls continue after the allowance is exhausted. Very large totals may be returned as decimal strings. This lookup does not increment usage.',
  schema: object(summaryFields, Object.keys(summaryFields)),
  example: { totalRequests: 21, freeAllowance: 20, remainingFreeCalls: 0, allowanceExhausted: true, allowanceExceeded: true },
  errors: { 401: 'unauthenticated' }
});
usage('get', '/admin/usage/endpoints', 'List general API endpoint request totals', {
  access: 'admin',
  description: 'Includes admitted anonymous and authenticated functional HTTP traffic. Endpoint values are Express route templates. This report is excluded from accounting.',
  schema: object({ endpoints: array(object({ method: choice('GET', 'POST', 'PUT', 'PATCH', 'DELETE'),
    endpoint: string, totalRequests: usageCount }, ['method', 'endpoint', 'totalRequests'])) }, ['endpoints']),
  example: { endpoints: [{ method: 'PATCH', endpoint: '/api/v1/posts/:postid', totalRequests: 45 }] },
  errors: { 401: 'unauthenticated', 403: 'no_privileges' }
});
usage('get', '/admin/usage/users', 'List per-account general API consumption', {
  access: 'admin',
  description: 'Lists at most 50 Q2A accounts per page, including accounts with zero calls. Pass nextAfter as after to load the next page. A null nextAfter marks the last page. This report is excluded from accounting.',
  query: [query('after', { type: 'integer', minimum: 0, maximum: 4294967295 }, 'Exclusive user ID cursor, defaults to 0')],
  schema: object({ users: array(object({ userId: id, handle: string, email: string, totalRequests: usageCount },
    ['userId', 'handle', 'email', 'totalRequests'])), nextAfter: nullable(id) }, ['users', 'nextAfter']),
  example: { users: [{ userId: 7, handle: 'reader', email: 'reader@example.com', totalRequests: 23 }], nextAfter: null },
  errors: { 400: 'invalid_input', 401: 'unauthenticated', 403: 'no_privileges' }
});
adminOperation('get', '/ai/usage', 'Read site-wide AI provider statistics', {
  description: 'Groups recorded provider attempts by UTC database date and recorded status code.',
  example: { ...aiUsage, byDate: [{ date: '2026-01-10', requests: 3 }], byStatus: [{ statusCode: 200, requests: 2 }] }
});
adminOperation('put', '/default-avatar', 'Upload the site’s default avatar', {
  description: 'Send a raw image, up to 2 MiB.', payload: images, example: { blobid: '5', width: 96, height: 96 },
  errors: { ...adminErrors, 400: ['validation_failed', 'image_not_read'] }
});
adminOperation('put', '/options', 'Save site options', {
  description: 'Option keys and allowed values follow the Q2A site configuration.',
  payload: body({ values: map({ type: ['string', 'number', 'boolean', 'null'] }) }, { values: { site_title: 'Example Q2A' } }, ['values']),
  example: { saved: { site_title: 'Example Q2A' }, recalcHotness: false },
  schema: object({ saved: map(string), recalcHotness: boolean }, ['saved', 'recalcHotness'])
});
adminOperation('post', '/options/reset', 'Reset selected site options to their defaults', {
  payload: body({ names: array(string), site: object({ host: string, https: boolean, directory: string }) }, { names: ['site_title'] }, ['names']),
  example: { saved: { site_title: 'Question2Answer' } }, schema: object({ saved: map(string) }, ['saved'])
});
adminOperation('post', '/recalc', 'Run or continue a recalculation job', {
  payload: body({ state: string, seconds: { type: 'number', minimum: 0, maximum: 10 } }, { state: 'dorecountposts', seconds: 1 }, ['state']),
  example: { state: '' }, description: 'Use a supported operation name or the continuation state returned by the previous call.'
});
for (const [action, summary, example] of [
  ['test', 'Send a test mailing to the administrator', { sent: true }],
  ['start', 'Start site mailing', { started: true }],
  ['stop', 'Stop site mailing', { stopped: true }],
  ['step', 'Send the next mailing batch', { active: true, sent: 3 }]
]) {
  adminOperation('post', '/mailing/' + action, summary, { example });
}
adminOperation('put', '/plugins', 'Set enabled plugin directories', {
  payload: body({ directories: array(string) }, { directories: ['xml-sitemap'] }, ['directories']),
  example: { directories: ['xml-sitemap'] }
});

const resources = [
  ['categories', 'category', 'categoryid',
    { categoryid: nullable(id), name: string, parentid: nullable(id), setParent: boolean, content: nullable(string), slug: nullable(string), position: integer },
    { name: 'Testing', slug: 'testing' }, ['name'], { categoryid: 3, recalc: false }, 'category_not_found'],
  ['pages', 'custom page', 'pageid',
    { pageid: nullable(id), name: string, external: boolean, url: nullable(string), heading: nullable(string), content: nullable(string), slug: nullable(string), permit: integer, position: string, newWindow: boolean },
    { name: 'Help', heading: 'Help', content: 'Contact the site team.' }, ['name'], { pageid: 3, slug: 'help', errors: {} }, 'page_not_found'],
  ['widgets', 'widget', 'widgetid',
    { widgetid: nullable(id), templates: array({ ...string, pattern: '^[a-zA-Z_-]+$' }), title: string, position: string },
    { templates: ['questions'], title: 'Help' }, ['templates'], { widgetid: 3 }, 'widget_not_found'],
  ['user-fields', 'user field', 'fieldid',
    { fieldid: nullable(id), name: string, type: integer, onRegister: boolean, permit: integer, position: integer },
    { name: 'Location', onRegister: false }, ['name'], { fieldid: 3, title: 'location', errors: {} }, 'field_not_found']
];
for (const [resource, label, key, fields, request, required, example, missing] of resources) {
  const path = '/' + resource;
  const member = path + '/{' + key + '}';
  adminOperation('post', path, 'Save a ' + label, { payload: body(fields, request, required), example });
  const { [key]: ignored, ...updateFields } = fields;
  const { slug, title, ...updated } = example;
  adminOperation('put', member, 'Update a ' + label, {
    payload: body(updateFields, request, required), example: updated, errors: { ...adminErrors, 404: missing }
  });
  const category = resource === 'categories';
  adminOperation('delete', member, 'Delete a ' + label, {
    ...(category ? { payload: body({ reassignTo: nullable(id) }, { reassignTo: null }) } : {}),
    example: { [key]: 3, deleted: true, ...(category ? { recalc: true, parentid: 2 } : {}) },
    ...(category ? { schema: object({ categoryid: id, deleted: boolean, recalc: boolean, parentid: nullable(id) }, ['categoryid', 'deleted', 'recalc', 'parentid']) } : {}),
    errors: { ...adminErrors, 404: missing }
  });
}
adminOperation('post', '/categories/{categoryid}/reassign', 'Reassign posts from a category', {
  payload: body({ reassignTo: nullable(id) }, { reassignTo: 4 }),
  example: { categoryid: 3, recalc: true }, errors: { ...adminErrors, 404: 'category_not_found' }
});
adminOperation('post', '/user-titles', 'Save or remove a points-based user title', {
  payload: body({ oldPoints: nullable(integer), remove: boolean, title: string, points: { type: ['integer', 'string'] } }, { title: 'Contributor', points: 100 }),
  example: { titles: { 100: 'Contributor' }, errors: {} },
  schema: object({ titles: map(string), errors: map(string) }, ['titles', 'errors'])
});

const users = route('User moderation', v1 + '/users');
const moderate = (method, path, summary, example, payload) =>
  users(method, '/{handle}' + path, summary, {
    access: 'moderator', example, payload,
    errors: { ...userErrors, 400: 'invalid_input', 404: 'user_not_found',
      403: ({ '/level': 'level_not_allowed', '/approve': 'level_not_allowed', '/block': method === 'put' ? 'block_not_allowed' : 'unblock_not_allowed', '/hide-posts': 'hide_not_allowed' })[path] ?? (method === 'delete' ? 'delete_not_allowed' : 'edit_not_allowed') }
  });
moderate('patch', '', 'Edit a user profile where permitted', { handle: 'reader', errors: {} },
  body({ email: string, removeAvatar: boolean, profile }, { profile: { location: 'Vancouver' } }));
moderate('delete', '', 'Delete a user account where permitted', { handle: 'reader', deleted: true });
moderate('put', '/level', 'Change a global or category user level', { handle: 'reader', level: 50 },
  body({ level: integer, categoryLevels: array(object({ categoryid: id, level: integer }, ['categoryid', 'level'])) }, { level: 50 }));
moderate('post', '/approve', 'Approve a user account', { handle: 'reader', level: 10 });
moderate('put', '/block', 'Block a user account', { handle: 'reader', blocked: true });
moderate('delete', '/block', 'Unblock a user account', { handle: 'reader', blocked: false });
moderate('post', '/hide-posts', 'Hide a user’s recent posts where permitted', { hidden: 3 });

const internal = route('Internal PHP bridge', v1 + '/internal');
internal('post', '/reads', 'Run a batch of allowlisted Q2A read builders or helpers', {
  access: 'bridge', command: false, description: 'Results correspond to reads in order. Rows and column visibility depend on the builder and may be private.',
  payload: body({ reads: { ...array(object({ name: string, args: array({}), count: boolean }, ['name', 'args'])), maxItems: 100 } }, { reads: [] }, ['reads']),
  example: { results: [] }, errors: { 400: 'invalid_input', 404: 'not_found', 413: 'payload_too_large' }
});
internal('post', '/cache', 'Write a base64 image-cache record', {
  access: 'bridge', command: false, status: 204,
  payload: body({ type: string, cacheid: { anyOf: [integer, { ...string, pattern: '^\\d+$' }] }, content: { ...string, contentEncoding: 'base64' } },
    { type: 'avatar', cacheid: '42', content: 'ZXhhbXBsZQ==' }, ['type', 'cacheid', 'content']),
  errors: { 400: 'invalid_input', 404: 'not_found', 413: 'payload_too_large' }
});

const telegram = route('Telegram', v1 + '/telegram');
telegram('get', '/link', 'Check whether the current account has a linked Telegram chat', {
  description: 'Available when Telegram is configured.', example: { linked: true }, errors: { 401: 'unauthenticated' }
});
telegram('post', '/link', 'Create a one-time Telegram account linking URL', {
  description: 'Available when Telegram is configured. Treat the generated URL as private until it is redeemed or expires.',
  status: 201, example: { url: 'https://t.me/example_q2a_bot?start=example-link-code', expiresIn: 900 }, errors: userErrors
});
telegram('post', '/webhook', 'Accept a Telegram bot update', {
  access: 'telegram', command: false, description: 'Telegram receives an immediate acknowledgment and the bot processes the update separately.',
  payload: body({ update_id: integer, message: map({}), callback_query: map({}) }, { update_id: 42, message: { message_id: 12, text: '/help', chat: { id: 123, type: 'private' } } }, ['update_id']),
  textResponse: 'OK', errors: { 400: 'invalid_json', 403: 'forbidden', 413: 'payload_too_large' }
});

module.exports = {
  openapi: '3.1.0',
  info: {
    title: 'Question2Answer API', version: '1.0.0',
    description: 'Question2Answer REST API, version v1. Cross-origin browser clients should send credentials from an allowed, same-site origin because the host-only cookie uses SameSite=Strict. Allowed CORS preflight requests return 204. Most writes require JSON and X-Q2A-Request: 1. When no fields are needed send {}. Some responses include localized error codes.\n\n' +
      'General consumption has a 20-call allowance per account. Calls continue after exhaustion. Admitted functional requests count once before business processing, including validation failures and cached AI evaluations. Admitted anonymous requests count only toward endpoint totals. A verified PHP bridge batch counts once if it contains a primary application-data read. Linked Telegram content reads and question posting count toward the account only. Auth and identity, health, documentation, HEAD/OPTIONS, cache and background-only bridge work, usage reports (including AI usage), Telegram delivery and bot-only actions, and requests rejected by transport or route guards are excluded. An accounting failure returns 503 before the operation runs. AI provider usage and rate limits are independent.'
  },
  servers: [{ url: '/' }],
  paths,
  components: {
    securitySchemes: {
      SessionCookie: { type: 'apiKey', in: 'cookie', name: cookieName, description: 'Signed JWT set by login, registration or password reset and backed by a revocable database session.' },
      BridgeKey: { type: 'apiKey', in: 'header', name: 'X-Q2A-Bridge-Key' },
      TelegramSecret: { type: 'apiKey', in: 'header', name: 'X-Telegram-Bot-Api-Secret-Token' }
    }
  }
};
