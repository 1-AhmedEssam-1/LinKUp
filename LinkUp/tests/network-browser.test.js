const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs/promises');
const path = require('node:path');
const { webcrypto } = require('node:crypto');
const { WebSocket } = require('ws');
const { appFor, account, befriend, request, PASSWORD, until, pause } = require('./helpers.cjs');
async function browser(base, protocol, session) {
  const packets = [], errors = [];
  let offline = false;
  class BrowserSocket extends WebSocket {
    constructor(url) { super(url, { headers: { Cookie: session.cookie, Origin: base } }); }
  }
  const context = vm.createContext({
    console, URL, WebSocket: BrowserSocket, AbortController, Uint8Array, crypto: webcrypto,
    location: new URL(base), window: { location: { href: base } },
    setTimeout, clearTimeout, setInterval, clearInterval,
    fetch: (url, options = {}) => offline ? Promise.reject(new TypeError('Offline')) : fetch(new URL(url, base),
      { ...options, headers: { Cookie: session.cookie, ...options.headers } }),
  });
  const modules = new Map();
  const allowed = new Map([
    ['/client-connection.js', '../network/client-connection.js'],
    ['/http-client-connection.js', '../network/http-client-connection.js'],
    ['/browser-common.js', '../network/browser-common.js'],
    ['/reliability/retry.js', '../reliability/retry.js'],
  ]);
  async function load(id) {
    if (modules.has(id)) return modules.get(id);
    const filename = allowed.get(id); if (!filename) throw new Error('Unexpected import ' + id);
    const module = new vm.SourceTextModule(await fs.readFile(path.join(__dirname, filename), 'utf8'), { context, identifier: id });
    modules.set(id, module); await module.link(load); return module;
  }
  const module = await load(protocol === 'http' ? '/http-client-connection.js' : '/client-connection.js');
  await module.evaluate();
  const factory = protocol === 'http' ? module.namespace.connectThroughHttp : module.namespace.connectToServer;
  const client = factory({ onPacket: p => packets.push(p), onError: e => errors.push(e) });
  await until(() => packets.some(p => p.type === 'welcome'));
  return { client, packets, errors, id: session.clientId, setOffline(value) { offline = value; } };
}
for (const protocol of ['http', 'websocket']) {
  test(`browser ${protocol}: authenticated send, ACK, reconnect replay, logout`, async t => {
    const app = await appFor(t), sa = await account(app), sb = await account(app);
  await befriend(app, sa, sb);
    let a, b;
    t.after(() => { a?.client.disconnect(); b?.client.disconnect(); });
    a = await browser(app.base, protocol, sa); b = await browser(app.base, protocol, sb);
    const ack = await a.client.sendChat(b.id, 'First message'); assert.equal(ack.status, 'sent');
    await until(() => b.packets.some(p => p.type === 'chat'));
    if (protocol === 'http') {
      b.setOffline(true); await until(() => !b.client.isConnected());
    } else {
      for (const socket of app.service.connections.forClient(b.id)) socket.terminate();
      await until(() => !b.client.isConnected());
    }
    await a.client.sendChat(b.id, 'While B is offline'); b.setOffline(false);
    await until(() => b.packets.filter(p => p.type === 'chat').length === 2);
    await pause(500);
    assert.equal(b.packets.filter(p => p.type === 'chat').length, 2);
    assert.equal(b.packets.find(p => p.type === 'welcome').clientId, sb.user.id);
    await request(app, '/api/auth/logout', { method: 'POST', session: sb });
    await until(() => b.errors.some(e => e.code === 'AUTH_ERROR'));
    assert.equal(b.client.isConnected(), false);
    a.client.disconnect(); b.client.disconnect();
  });
}

test('signup and sign-in forms call real APIs, handle errors and redirect after valid login', async t => {
  const app = await appFor(t);
  const source = await fs.readFile(path.join(__dirname, '../frontend/pages/js/registration.js'), 'utf8');
  const handlers = new Map(), elements = new Map(), redirects = [];
  let cookie;
  for (const id of ['registerForm', 'loginForm', 'registerUsername', 'registerPassword', 'registerFeedback', 'registerSuccess', 'loginUsername', 'loginPassword', 'loginFeedback']) {
    elements.set(id, { value: '', textContent: '', addEventListener: (type, fn) => handlers.set(id + ':' + type, fn),
      querySelector: () => ({ disabled: false, textContent: 'Submit' }) });
  }
  const context = vm.createContext({ URL, AbortController, setTimeout, clearTimeout,
    document: { getElementById: id => elements.get(id), querySelector: () => null },
    window: { location: { href: app.base + '/signup', assign: url => redirects.push(url) } },
    fetch: async (url, options) => {
      const result = await fetch(app.base + url, { ...options, headers: { ...options.headers, ...(cookie ? { Cookie: cookie } : {}) } });
      if (result.headers.get('set-cookie')) cookie = result.headers.get('set-cookie').split(';')[0];
      return result;
    },
  });
  new vm.Script(source).runInContext(context);
  elements.get('registerUsername').value = 'Ahmed'; elements.get('registerPassword').value = PASSWORD;
  const submit = handlers.get('registerForm:submit'); const event = { preventDefault() {} };
  const first = submit(event); await submit(event); await first;
  assert.match(elements.get('registerFeedback').textContent, /Account created/);
  assert.equal(elements.get('registerForm').hidden, true);
  assert.equal(elements.get('registerSuccess').hidden, false);
  assert.equal(elements.get('registerPassword').value, '');
  assert.equal(Number((await app.database.query('SELECT count(*) AS n FROM users')).rows[0].n), 1);
  elements.get('loginPassword').value = 'wrong'; await handlers.get('loginForm:submit')(event);
  assert.match(elements.get('loginFeedback').textContent, /Invalid username or password/); assert.equal(redirects.length, 0);
  elements.get('loginPassword').value = PASSWORD; await handlers.get('loginForm:submit')(event);
  assert.deepEqual(redirects, ['/frontend/pages/messenger.html']); assert.ok(cookie.startsWith('linkup_session='));
  assert.equal((await request(app, '/api/auth/me', { session: { cookie } })).status, 200);
});
