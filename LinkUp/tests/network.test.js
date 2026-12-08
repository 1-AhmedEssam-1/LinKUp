const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { createNetworkServer } = require('../network/server');
const { appFor, request, account, befriend, message, connect, welcomed, pause, until } = require('./helpers.cjs');

test('HTTP: registered users, exact UTF-8, privacy, replay cursor, idempotent retries', async t => {
  const app = await appFor(t), a = await account(app), b = await account(app), c = await account(app);
  await befriend(app, a, b);
  const text = 'مرحبا "quotes" | {braces} \\ literal \\n \\t\nSecond line';
  const packet = message(b.clientId, text);
  const result = await request(app, '/messages', { method: 'POST', session: a, body: packet });
  assert.equal(result.status, 202); assert.equal(result.data.status, 'sent');
  assert.equal((await request(app, '/messages', { method: 'POST', session: a, body: packet })).data.duplicate, true);
  const inbox = (await request(app, '/messages', { session: b })).data.messages;
  assert.equal(inbox.length, 1); assert.equal(inbox[0].text, text); assert.equal(inbox[0].from, a.clientId);
  assert.deepEqual((await request(app, `/messages?after=${inbox[0].id}`, { session: b })).data.messages, []);
  assert.deepEqual((await request(app, '/messages', { session: c })).data.messages, []);
  assert.equal((await request(app, '/messages', { method: 'POST', session: a, body: { ...packet, text: 'different' } })).status, 409);
});

test('HTTP rejects anonymous access, invalid input/cursors and oversized bodies', async t => {
  const app = await appFor(t), a = await account(app);
  assert.equal((await request(app, '/messages')).status, 401);
  assert.equal((await request(app, '/clients', { method: 'POST' })).status, 404);
  for (const after of ['-1', '1.5', 'abc', '9007199254740992']) assert.equal((await request(app, `/messages?after=${after}`, { session: a })).status, 400);
  assert.equal((await request(app, '/messages', { method: 'POST', session: a, raw: '{' })).status, 400);
  assert.equal((await request(app, '/messages', { method: 'POST', session: a, body: { type: 'chat' } })).status, 400);
  assert.equal((await request(app, '/messages', { method: 'POST', session: a, body: message(crypto.randomUUID()) })).status, 404);
  assert.equal((await request(app, '/messages', { method: 'POST', session: a, raw: 'x'.repeat(40000) })).status, 413);
  assert.equal((await request(app, '/messages', { method: 'POST', session: a, raw: 'hi', headers: { 'Content-Type': 'text/plain' } })).status, 415);
});

test('WebSocket: authenticated two-way routing, simultaneous sends and disconnect isolation', async t => {
  const app = await appFor(t), sa = await account(app), sb = await account(app), sc = await account(app);
  await befriend(app, sa, sb);
  const a = await welcomed(app, sa), b = await welcomed(app, sb), c = await welcomed(app, sc);
  a.send(JSON.stringify(message(sb.clientId, 'A to B'))); b.send(JSON.stringify(message(sa.clientId, 'B to A')));
  assert.equal((await b.next('chat')).text, 'A to B'); assert.equal((await a.next('chat')).text, 'B to A');
  assert.equal((await a.next('ack')).status, 'sent'); assert.equal((await b.next('ack')).status, 'sent');
  assert.deepEqual(await app.service.store.inbox(sc.clientId), []);
  const closed = once(c, 'close'); c.close(); await closed;
  await until(() => app.service.metrics().webSocketConnections === 2);
  a.send(JSON.stringify(message(sb.clientId, 'Still connected')));
  assert.equal((await b.next('chat')).text, 'Still connected');
});

test('WebSocket reconnect replays missed messages once and preserves account identity', async t => {
  const app = await appFor(t), sa = await account(app), sb = await account(app);
  await befriend(app, sa, sb);
  const a = await welcomed(app, sa), b = await welcomed(app, sb);
  const closed = once(b, 'close'); b.close(); await closed;
  for (let i = 1; i <= 3; i++) { a.send(JSON.stringify(message(sb.clientId, String(i)))); await a.next('ack'); }
  const resumed = await welcomed(app, sb); let last;
  for (let i = 1; i <= 3; i++) { last = await resumed.next('chat'); assert.equal(last.text, String(i)); }
  assert.equal(resumed.welcome.clientId, sb.user.id);
  const done = once(resumed, 'close'); resumed.close(); await done;
  const again = await welcomed(app, sb, last.id);
  assert.equal(again.welcome.clientId, sb.clientId);
  assert.equal((await app.service.store.inbox(sb.clientId, last.id)).length, 0);
});

test('HTTP and WebSocket interoperate; live metrics include both transports', async t => {
  const app = await appFor(t, { metricsIntervalMs: 30 }), sa = await account(app), sb = await account(app);
  await befriend(app, sa, sb);
  const a = await welcomed(app, sa);
  await request(app, '/messages', { session: sb });
  await request(app, '/messages', { method: 'POST', session: sb, body: message(sa.clientId, 'HTTP to WS') });
  assert.equal((await a.next('chat')).text, 'HTTP to WS');
  a.send(JSON.stringify(message(sb.clientId, 'WS to HTTP'))); await a.next('ack');
  assert.equal((await request(app, '/messages', { session: sb })).data.messages[0].text, 'WS to HTTP');
  const metrics = (await request(app, '/api/metrics', { session: sa })).data;
  assert.equal(metrics.activeConnections, 2); assert.equal(metrics.acceptedMessages, 2);
  assert.equal((await a.next('metrics')).type, 'metrics');
});

test('heartbeat removes a silent socket without disrupting another user', async t => {
  const app = await appFor(t, { heartbeatMs: 100 }), sa = await account(app), sb = await account(app);
  await befriend(app, sa, sb);
  const healthy = await welcomed(app, sa);
  const silent = await welcomed(app, sb, 0, { autoPong: false });
  await once(silent, 'close');
  await until(() => app.service.metrics().webSocketConnections === 1);
  assert.equal(healthy.readyState, 1);
});

test('HTTP activity expires and polling resumes with the same authenticated session', async t => {
  const app = await appFor(t, { httpLeaseMs: 50 }), a = await account(app);
  await request(app, '/messages', { session: a }); assert.equal(app.service.metrics().httpPollingClients, 1);
  await pause(70); assert.equal(app.service.metrics().httpPollingClients, 0);
  await request(app, '/messages', { session: a }); assert.equal(app.service.metrics().httpPollingClients, 1);
});

test('anonymous and revoked WebSocket sessions are rejected; bad chat does not crash server', async t => {
  const app = await appFor(t), sa = await account(app), sb = await account(app);
  await befriend(app, sa, sb);
  const anonymous = await connect(app);
  assert.equal((await anonymous.next('error')).code, 'AUTH_ERROR');
  const a = await welcomed(app, sa), b = await welcomed(app, sb);
  a.send('{'); assert.equal((await a.next('error')).code, 'INVALID_MESSAGE');
  a.send(Buffer.from('binary')); assert.equal((await a.next('error')).code, 'INVALID_MESSAGE');
  a.send(JSON.stringify(message(sb.clientId, 'valid'))); assert.equal((await b.next('chat')).text, 'valid');
  const closed = once(a, 'close');
  await request(app, '/api/auth/logout', { method: 'POST', session: sa });
  assert.equal((await closed)[0], 1008);
  assert.equal((await request(app, '/messages', { session: sa })).status, 401);
});

test('concurrent message acceptance commits in cursor order and deduplicates retries', async t => {
  const app = await appFor(t), a = await account(app), b = await account(app);
  await befriend(app, a, b);
  const packets = Array.from({ length: 20 }, (_, i) => message(b.clientId, String(i + 1)));
  await Promise.all(packets.map(body => request(app, '/messages', { method: 'POST', session: a, body })));
  await Promise.all(packets.map(body => request(app, '/messages', { method: 'POST', session: a, body })));
  const inbox = (await request(app, '/messages', { session: b })).data.messages;
  assert.equal(inbox.length, 20);
  assert.equal(new Set(inbox.map(p => p.messageId)).size, 20);
  assert.ok(inbox.every((m, i) => i === 0 || m.id > inbox[i - 1].id));
});

test('app restart keeps PostgreSQL accounts, sessions, messages and deduplication', async t => {
  const app = await appFor(t), a = await account(app), b = await account(app);
  await befriend(app, a, b);
  const body = message(b.clientId, 'Persisted');
  await request(app, '/messages', { method: 'POST', session: a, body }); await app.close();
  const resumed = await createNetworkServer({ database: app.database });
  const address = await resumed.listen(0, '127.0.0.1'); resumed.base = `http://127.0.0.1:${address.port}`;
  t.after(() => resumed.close());
  assert.equal((await request(resumed, '/session', { session: a })).data.clientId, a.clientId);
  assert.equal((await request(resumed, '/messages', { session: b })).data.messages[0].text, body.text);
  assert.equal((await request(resumed, '/messages', { method: 'POST', session: a, body })).data.duplicate, true);
  // Close before appFor's database cleanup (after hooks are registered in order).
  await resumed.close();
});

test('private history includes sent/received messages but never another pair conversation', async t => {
  const app = await appFor(t), a = await account(app), b = await account(app), c = await account(app);
  await befriend(app, a, b);
  await request(app, '/messages', { method: 'POST', session: a, body: message(b.clientId, 'private') });
  await befriend(app, a, c);
  assert.equal((await request(app, `/api/messages?peer=${b.clientId}`, { session: a })).data.messages.length, 1);
  assert.equal((await request(app, `/api/messages?peer=${a.clientId}`, { session: b })).data.messages.length, 1);
  assert.deepEqual((await request(app, `/api/messages?peer=${a.clientId}`, { session: c })).data.messages, []);
  const summaries = (await request(app, '/api/conversations', { session: a })).data.conversations;
  assert.equal(summaries.length, 1);
  assert.equal(summaries[0].peer.id, b.clientId);
  assert.equal(summaries[0].lastMessage.text, 'private');
  assert.deepEqual((await request(app, '/api/conversations', { session: c })).data.conversations, []);
});

test('startup port conflict is a handled rejection and all resources close', async t => {
  const first = await appFor(t);
  const second = await createNetworkServer({ database: first.database });
  await assert.rejects(second.listen(first.server.address().port, '127.0.0.1'), error => error.code === 'EADDRINUSE');
  await second.close();
});

test('failed PostgreSQL insert rolls back the cursor; HTTP storage failure returns no ACK', async t => {
  const app = await appFor(t), a = await account(app), b = await account(app);
  await befriend(app, a, b);
  await assert.rejects(app.service.store.accept(a.clientId, {
    messageId: 'invalid-internal-packet', to: b.clientId, text: null,
  }), error => error.code === '23502');
  assert.equal(Number((await app.database.query('SELECT value FROM message_clock')).rows[0].value), 0);
  assert.deepEqual(await app.service.store.inbox(b.clientId), []);
  const original = app.service.store.accept;
  app.service.store.accept = async () => { throw new Error('Storage unavailable'); };
  const failed = await request(app, '/messages', { method: 'POST', session: a, body: message(b.clientId) });
  assert.equal(failed.status, 500); assert.equal(failed.data.status, undefined);
  app.service.store.accept = original;
  assert.equal((await request(app, '/messages', { method: 'POST', session: a, body: message(b.clientId) })).status, 202);
});

test('expired login closes its WebSocket while another device remains connected', async t => {
  const app = await appFor(t, { heartbeatMs: 100 }), sa = await account(app), sb = await account(app);
  await befriend(app, sa, sb);
  const a = await welcomed(app, sa), b = await welcomed(app, sb);
  const closed = once(a, 'close');
  await app.database.query("UPDATE sessions SET expires_at = CURRENT_TIMESTAMP - INTERVAL '1 minute' WHERE id = $1", [sa.sessionId]);
  assert.equal((await closed)[0], 1008);
  assert.equal(b.readyState, 1);
});
