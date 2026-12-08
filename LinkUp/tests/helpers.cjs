const assert = require('node:assert/strict');
const { once } = require('node:events');
const { WebSocket } = require('ws');
const { createNetworkServer } = require('../network/server');
const { createTestDatabase } = require('./database-helper.cjs');
const PASSWORD = 'my long private test passphrase';
async function appFor(t, options = {}) {
  const database = options.database || await createTestDatabase();
  const app = await createNetworkServer({ database, signupLimit: { limit: 100 }, loginLimit: { limit: 100 }, ...options });
  const address = await app.listen(0, '127.0.0.1'); app.base = `http://127.0.0.1:${address.port}`;
  t.after(async () => { await app.close(); if (!options.database) await database.end(); });
  return app;
}
async function request(app, route, { method = 'GET', session, body, raw, headers = {} } = {}) {
  headers = { ...headers };
  if (session) headers.Cookie = session.cookie;
  if (body !== undefined || raw !== undefined) headers['Content-Type'] ||= 'application/json';
  const response = await fetch(app.base + route, { method, headers,
    body: raw !== undefined ? raw : body === undefined ? undefined : JSON.stringify(body) });
  return { status: response.status, data: await response.json(), cookie: response.headers.get('set-cookie') };
}
async function login(app, username, password = PASSWORD) {
  const response = await request(app, '/api/auth/login', { method: 'POST', body: { username, password } });
  assert.equal(response.status, 200, response.data.error);
  const cookie = response.cookie.split(';')[0];
  return { ...response.data, cookie, token: cookie.slice(cookie.indexOf('=') + 1) };
}
async function account(app, username = 'user_' + crypto.randomUUID().slice(0, 12)) {
  const response = await request(app, '/api/auth/register', { method: 'POST', body: { username, password: PASSWORD } });
  assert.equal(response.status, 201, response.data.error);
  return login(app, username);
}
async function befriend(app, a, b) {
  const sent = await request(app, '/api/friends/requests', { method: 'POST', session: a, body: { username: b.user.username } });
  assert.ok([200, 201].includes(sent.status), sent.data.error);
  const accepted = await request(app, `/api/friends/requests/${sent.data.request.id}/accept`, { method: 'POST', session: b });
  assert.equal(accepted.status, 200, accepted.data.error);
  return accepted.data.request;
}
function message(to, text = 'Hello', messageId = crypto.randomUUID()) { return { type: 'chat', messageId, to, text }; }
async function connect(app, session, after = 0, options = {}) {
  const socket = new WebSocket(app.base.replace('http:', 'ws:') + '/ws', { ...options,
    headers: { Cookie: session?.cookie || '', Origin: app.base, ...options.headers } });
  const packets = [], waiting = [];
  socket.on('message', data => {
    const packet = JSON.parse(data.toString());
    const index = waiting.findIndex(w => w.type === packet.type);
    if (index >= 0) waiting.splice(index, 1)[0].resolve(packet); else packets.push(packet);
  });
  socket.on('error', () => {});
  socket.next = type => {
    const index = packets.findIndex(p => p.type === type);
    if (index >= 0) return Promise.resolve(packets.splice(index, 1)[0]);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Timeout waiting for ${type}`)), 5000);
      waiting.push({ type, resolve: packet => { clearTimeout(timer); resolve(packet); } });
    });
  };
  await once(socket, 'open');
  socket.send(JSON.stringify({ type: 'resume', after }));
  return socket;
}
async function welcomed(app, session, after = 0, options) {
  const socket = await connect(app, session, after, options);
  socket.welcome = await socket.next('welcome'); return socket;
}
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(check, timeout = 5000) {
  const deadline = Date.now() + timeout;
  while (!await check()) { if (Date.now() > deadline) throw new Error('State did not settle'); await pause(20); }
}
module.exports = { appFor, request, account, login, befriend, message, connect, welcomed, pause, until, PASSWORD };
