const request = require('supertest');
const { runInNewContext } = require('node:vm');
const { UI_URL } = require('./post-helpers');

let script;
beforeAll(async () => {
  script = (await request(UI_URL).get('/qa-content/qa-api-usage.js').expect(200)).text;
});
const flush = () => new Promise(resolve => setImmediate(resolve));
const response = data => ({ ok: true, text: async () => 'QA_AJAX_RESPONSE\n' + JSON.stringify(data) });

function view(kind, fetch) {
  const events = {};
  const more = { hidden: true, addEventListener: (name, handler) => { events[name] = handler; } };
  const status = { textContent: '' };
  const areas = {
    '[role="status"]': status, '[data-summary]': { hidden: true }, '[data-warning]': { hidden: true },
    '[data-tables]': { hidden: true }, '[data-more]': kind === 'admin' ? more : null
  };
  for (const name of ['users', 'endpoints']) {
    areas['[data-empty="' + name + '"]'] = { hidden: true };
    areas['[data-rows="' + name + '"]'] = {
      rows: [],
      insertRow() {
        const cells = [];
        this.rows.push(cells);
        return { insertCell() { const cell = {}; cells.push(cell); return cell; } };
      }
    };
  }
  const values = ['totalRequests', 'freeAllowance', 'remainingFreeCalls'].map(value => ({ dataset: { value } }));
  const panel = {
    dataset: { apiUsage: kind, code: 'fixture-code', loading: 'Loading', unavailable: 'Try again', forbidden: 'Admins only' },
    querySelector: selector => areas[selector], querySelectorAll: () => values,
    setAttribute: (name, value) => { panel[name] = value; }
  };
  runInNewContext(script, {
    fetch, URLSearchParams, qa_root: '/', qa_request: 'api-usage',
    document: {
      readyState: 'loading', querySelectorAll: () => [panel],
      addEventListener: (name, handler) => { events[name] = handler; }
    },
    window: { addEventListener: (name, handler) => { events[name] = handler; } }
  });
  events.DOMContentLoaded();
  return { status, notices: areas, values, more, events, panel };
}

test('regular usage loads, refreshes the warning at 20, and shows an error for an unavailable response', async () => {
  const fetch = jest.fn()
    .mockResolvedValueOnce(response({ totalRequests: 19, freeAllowance: 20, remainingFreeCalls: 1, allowanceExhausted: false }))
    .mockResolvedValueOnce(response({ totalRequests: 20, freeAllowance: 20, remainingFreeCalls: 0, allowanceExhausted: true }))
    .mockRejectedValueOnce(new Error('network'));
  const ui = view('summary', fetch);
  expect(ui.status.textContent).toBe('Loading');
  await flush();
  expect(ui.values.map(value => value.textContent)).toEqual(['19', '20', '1']);
  expect(ui.notices['[data-summary]'].hidden).toBe(false);
  expect(ui.notices['[data-warning]'].hidden).toBe(true);
  await ui.events['qa:api-usage-refresh']();
  expect(ui.notices['[data-warning]'].hidden).toBe(false);
  expect(ui.values[2].textContent).toBe('0');
  ui.events.pageshow({ persisted: true });
  await flush();
  expect(ui.status.textContent).toBe('Try again');
  expect(ui.notices['[data-summary]'].hidden).toBe(true);
});

test('admin usage displays safe table text and empty states, and appends a paged result', async () => {
  const fetch = jest.fn()
    .mockResolvedValueOnce(response({
      endpoints: [], users: [{ userId: 3, handle: '<b>name</b>', email: 'fixture@example.test', totalRequests: 0 }], nextAfter: 3
    }))
    .mockResolvedValueOnce(response({ users: [{ userId: 4, handle: 'reader', email: 'reader@example.test', totalRequests: 23 }], nextAfter: null }));
  const ui = view('admin', fetch);
  expect(ui.status.textContent).toBe('Loading');
  expect(ui.notices['[data-tables]'].hidden).toBe(true);
  await flush();
  expect(ui.notices['[data-tables]'].hidden).toBe(false);
  expect(ui.notices['[data-empty="endpoints"]'].hidden).toBe(false);
  expect(ui.notices['[data-empty="users"]'].hidden).toBe(true);
  const rows = ui.notices['[data-rows="users"]'].rows;
  expect(rows[0]).toEqual([{ textContent: '<b>name</b>' }, { textContent: 'fixture@example.test' }, { textContent: '0' }]);
  await ui.events.click();
  expect(fetch.mock.calls[1][1].body.get('after')).toBe('3');
  expect(rows).toHaveLength(2);
  expect(ui.more.hidden).toBe(true);
});

test('admin usage shows populated endpoint totals and an access error on a denied load', async () => {
  const success = view('admin', jest.fn().mockResolvedValue(response({
    endpoints: [{ method: 'PATCH', endpoint: '/api/v1/posts/:postid', totalRequests: 7 }], users: [], nextAfter: null
  })));
  const denied = view('admin', jest.fn().mockResolvedValue(response({ error: { code: 'forbidden' } })));
  await flush();
  expect(success.notices['[data-rows="endpoints"]'].rows[0]).toEqual([
    { textContent: 'PATCH' }, { textContent: '/api/v1/posts/:postid' }, { textContent: '7' }
  ]);
  expect(success.notices['[data-empty="users"]'].hidden).toBe(false);
  expect(denied.status.textContent).toBe('Admins only');
  expect(denied.notices['[data-tables]'].hidden).toBe(true);
});
