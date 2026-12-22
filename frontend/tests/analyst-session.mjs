import assert from 'node:assert/strict';
import test from 'node:test';
import { api } from '../src/api/client.js';

test('analyst key is sent only during session exchange', async t => {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push([url, options]);
    return options.method === 'DELETE' ? new Response(null, { status: 204 }) : Response.json({});
  });
  await api.createAnalystSession('example-key');
  await api.getAnalystSession();
  await api.saveAnalystReview('abc', { status: 'confirmed' });
  await api.listCases();
  await api.clearAnalystSession();
  assert.equal(calls[0][0], '/api/session/analyst');
  assert.deepEqual(JSON.parse(calls[0][1].body), { access_key: 'example-key' });
  assert.equal(calls.at(-1)[1].method, 'DELETE');
  assert.ok(!JSON.stringify(calls.slice(1)).includes('example-key'));
  for (const [, options] of calls) {
    assert.equal(options.credentials, 'include');
    assert.equal(new Headers(options.headers).has('authorization'), false);
  }
});
