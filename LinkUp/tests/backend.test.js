const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { createHash } = require('node:crypto');
const { validateRegistration, verifyPassword } = require('../backend/auth');
const { createTestDatabase } = require('./database-helper.cjs');
const { appFor, request, account, befriend, login, PASSWORD } = require('./helpers.cjs');

test('registration validates types/lengths, normalizes usernames and preserves passwords', () => {
  const password = '  spaces are part of this password  ';
  assert.deepEqual(validateRegistration({ username: ' Ahmed ', password }), { username: 'Ahmed', password });
  assert.equal(validateRegistration({ username: 'أحمد', password }).username, 'أحمد');
  for (const input of [null, [], 'text', {}, { username: 3, password }, { username: 'ab', password },
    { username: 'invalid name', password }, { username: 'valid', password: 'short' },
    { username: 'valid', password: 'x'.repeat(129) }]) assert.throws(() => validateRegistration(input));
});

test('signup stores salted scrypt in PostgreSQL, exposes only public fields', async t => {
  const app = await appFor(t);
  const result = await request(app, '/api/auth/register', { method: 'POST', body: { username: ' Ahmed ', password: PASSWORD } });
  assert.equal(result.status, 201);
  assert.deepEqual(Object.keys(result.data.user).sort(), ['createdAt', 'id', 'username']);
  assert.equal(result.data.user.username, 'Ahmed');
  const row = (await app.database.query('SELECT * FROM users WHERE username_key = $1', ['ahmed'])).rows[0];
  assert.ok(row.password_hash.startsWith('scrypt$v1$')); assert.notEqual(row.password_hash, PASSWORD);
  assert.equal(await verifyPassword(PASSWORD, row.password_hash), true);
  assert.equal(await verifyPassword('incorrect password', row.password_hash), false);
  assert.equal(await verifyPassword(PASSWORD, 'malformed'), false);
});

test('unique salts and normalized concurrent duplicate signup', async t => {
  const app = await appFor(t);
  const create = username => request(app, '/api/auth/register', { method: 'POST', body: { username, password: PASSWORD } });
  const results = await Promise.all([create('Ahmed'), create('AHMED')]);
  assert.deepEqual(results.map(r => r.status).sort(), [201, 409]);
  assert.equal((await create(' ahmed ')).status, 409);
  assert.equal((await create('Other')).status, 201);
  const rows = (await app.database.query('SELECT password_hash FROM users')).rows;
  assert.equal(rows.length, 2); assert.notEqual(rows[0].password_hash, rows[1].password_hash);
});

test('login issues HttpOnly cookie, hashed database token, and current-user session', async t => {
  const app = await appFor(t), a = await account(app, 'Ahmed');
  const raw = await request(app, '/api/auth/login', { method: 'POST', body: { username: ' AHMED ', password: PASSWORD } });
  assert.equal(raw.status, 200); assert.ok(raw.cookie.includes('HttpOnly')); assert.ok(raw.cookie.includes('SameSite=Strict'));
  assert.equal(raw.data.token, undefined); assert.equal(raw.data.user.password_hash, undefined);
  const token = raw.cookie.split(';')[0].split('=')[1];
  const stored = (await app.database.query('SELECT token_hash FROM sessions WHERE id = $1', [raw.data.sessionId])).rows[0].token_hash;
  assert.notEqual(stored, token); assert.equal(stored, createHash('sha256').update(token).digest('hex'));
  const current = await request(app, '/api/auth/me', { session: a });
  assert.equal(current.status, 200); assert.equal(current.data.user.username, 'Ahmed');
  assert.equal(current.data.clientId, a.user.id);
});

test('wrong password and unknown account have identical generic errors', async t => {
  const app = await appFor(t); await account(app, 'Ahmed');
  const wrong = await request(app, '/api/auth/login', { method: 'POST', body: { username: 'Ahmed', password: 'wrong' } });
  const unknown = await request(app, '/api/auth/login', { method: 'POST', body: { username: 'Unknown', password: 'wrong' } });
  assert.equal(wrong.status, 401); assert.deepEqual(wrong.data, unknown.data);
  assert.equal(wrong.cookie, null);
});

test('logout revokes one device session while another login remains valid', async t => {
  const app = await appFor(t), a = await account(app, 'Ahmed'), second = await login(app, 'Ahmed');
  const out = await request(app, '/api/auth/logout', { method: 'POST', session: a });
  assert.equal(out.status, 200); assert.ok(out.cookie.includes('Max-Age=0'));
  assert.equal((await request(app, '/api/auth/me', { session: a })).status, 401);
  assert.equal((await request(app, '/api/auth/me', { session: second })).status, 200);
  assert.equal((await request(app, '/api/auth/logout', { method: 'POST', session: a })).status, 200);
});

test('expired and tampered sessions cannot access user/message endpoints', async t => {
  const app = await appFor(t), a = await account(app);
  await app.database.query("UPDATE sessions SET expires_at = CURRENT_TIMESTAMP - INTERVAL '1 minute' WHERE id = $1", [a.sessionId]);
  for (const endpoint of ['/api/auth/me', '/messages', '/api/users', '/api/metrics']) {
    assert.equal((await request(app, endpoint, { session: a })).status, 401);
  }
  assert.equal((await request(app, '/session', { session: { cookie: 'linkup_session=invalid' } })).status, 401);
});

test('registration/login input, type, body limits and per-IP throttles', async t => {
  const app = await appFor(t, { signupLimit: { limit: 4 }, loginLimit: { limit: 2 } });
  assert.equal((await request(app, '/api/auth/register', { method: 'POST', raw: '{' })).status, 400);
  assert.equal((await request(app, '/api/auth/register', { method: 'POST', raw: 'x'.repeat(40000) })).status, 413);
  assert.equal((await request(app, '/api/auth/register', { method: 'POST', raw: '{}', headers: { 'Content-Type': 'text/plain' } })).status, 415);
  assert.equal((await request(app, '/api/auth/register', { method: 'POST', body: {} })).status, 400);
  assert.equal((await request(app, '/api/auth/register', { method: 'POST', body: {} })).status, 429);
  for (let i = 0; i < 2; i++) assert.equal((await request(app, '/api/auth/login', { method: 'POST', body: {} })).status, 400);
  assert.equal((await request(app, '/api/auth/login', { method: 'POST', body: {} })).status, 429);
});

test('cross-origin state changes are rejected, safe assets and signup still load', async t => {
  const app = await appFor(t);
  assert.equal((await request(app, '/api/auth/login', { method: 'POST', body: {}, headers: { Origin: 'https://unrelated.example' } })).status, 403);
  assert.equal((await fetch(app.base + '/signup')).status, 200);
  for (const route of ['/frontend/pages/js/registration.js', '/frontend/pages/css/homepage.css', '/frontend/Assets/LOGO.png', '/network-test']) {
    const result = await fetch(app.base + route); assert.equal(result.status, 200); await result.arrayBuffer();
  }
  assert.equal((await request(app, '/__proto__')).status, 404);
});

test('Secure cookie is enabled when configured', async t => {
  const app = await appFor(t, { secureCookies: true }); await account(app, 'Ahmed');
  const response = await request(app, '/api/auth/login', { method: 'POST', body: { username: 'Ahmed', password: PASSWORD } });
  assert.ok(response.cookie.includes('; Secure'));
});

test('PostgreSQL file-backed engine preserves users, sessions and messages across reopen', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'linkup-postgres-'));
  assert.ok(path.resolve(directory).startsWith(path.resolve(os.tmpdir()) + path.sep));
  let db = await createTestDatabase(path.join(directory, 'pgdata'));
  let app;
  t.after(async () => { if (app) await app.close(); if (db) await db.end(); await fs.rm(directory, { recursive: true, force: true }); });
  const { createNetworkServer } = require('../network/server');
  app = await createNetworkServer({ database: db });
  let addr = await app.listen(0, '127.0.0.1'); app.base = `http://127.0.0.1:${addr.port}`;
  const a = await account(app), b = await account(app);
  await befriend(app, a, b);
  const body = { type: 'chat', messageId: 'persisted-message', to: b.clientId, text: 'Survives DB restart' };
  await request(app, '/messages', { method: 'POST', session: a, body });
  await app.close(); app = undefined; await db.end(); db = undefined;
  db = await createTestDatabase(path.join(directory, 'pgdata'));
  app = await createNetworkServer({ database: db });
  addr = await app.listen(0, '127.0.0.1'); app.base = `http://127.0.0.1:${addr.port}`;
  assert.equal((await request(app, '/api/auth/me', { session: a })).status, 200);
  assert.equal((await request(app, '/messages', { session: b })).data.messages[0].text, body.text);
  assert.equal((await request(app, '/messages', { method: 'POST', session: a, body })).data.duplicate, true);
});
