const fs = require('node:fs/promises');
const path = require('node:path');
const { parsePacket, parseCursor, fail, MAX_PAYLOAD_BYTES, UUID } = require('./packet');
const { createSignupLimiter } = require('../backend/signup-limit');
const { readVoiceUpload, serveAudio } = require('../backend/voice');
const { parseGroupPacket, readGroupVoiceUpload } = require('../backend/groups');
const { getToken, setSessionCookie, sameOrigin } = require('../backend/http-session');
const FRONTEND_ROOT = path.resolve(__dirname, '../frontend');
const files = new Map([
  ['/network-test', ['test.html', 'text/html']], ['/metrics', ['metrics.html', 'text/html']],
  ['/client-connection.js', ['client-connection.js', 'text/javascript']],
  ['/http-client-connection.js', ['http-client-connection.js', 'text/javascript']],
  ['/browser-common.js', ['browser-common.js', 'text/javascript']],
  ['/test-page.js', ['test-page.js', 'text/javascript']],
  ['/reliability/retry.js', ['../reliability/retry.js', 'text/javascript']],
]);
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png',
  '.jpeg': 'image/jpeg', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml' };
function json(response, status, value) {
  if (response.destroyed || response.writableEnded) return;
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(value));
}
async function readBody(request) {
  if (request.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    request.resume(); throw fail('Content-Type must be application/json', 415);
  }
  const chunks = []; let size = 0;
  for await (const chunk of request) { size += chunk.length; if (size <= MAX_PAYLOAD_BYTES) chunks.push(chunk); }
  if (size > MAX_PAYLOAD_BYTES) throw fail('Request body is too large', 413);
  return Buffer.concat(chunks).toString('utf8');
}
async function readJson(request) {
  const body = await readBody(request);
  try { return JSON.parse(body); } catch { throw fail('Request must be valid JSON'); }
}
function createHttpHandler(service, { auth, signupLimit, loginLimit, secureCookies = false } = {}) {
  const allowSignup = createSignupLimiter(signupLimit);
  const allowLogin = createSignupLimiter({ limit: 20, ...loginLimit });
  let voiceUploads = 0;
  return async function handleRequest(request, response) {
    response.setHeader('X-Content-Type-Options', 'nosniff');
    try {
      if (!sameOrigin(request)) throw fail('Cross-origin request is not allowed', 403);
      const url = new URL(request.url, 'http://localhost');
      const pathname = url.pathname;
      if (request.method === 'GET' && ['/', '/signup', '/signin'].includes(pathname)) {
        response.writeHead(302, { Location: `/frontend/pages/homepage.html?tab=${pathname === '/signup' ? 'register' : 'login'}` });
        return response.end();
      }
      if (request.method === 'GET' && (files.has(pathname) || pathname.startsWith('/frontend/'))) {
        let filename, type;
        if (files.has(pathname)) {
          const entry = files.get(pathname); filename = path.join(__dirname, entry[0]); type = entry[1];
        } else {
          let relative;
          try { relative = decodeURIComponent(pathname.slice('/frontend/'.length)); } catch { throw fail('Invalid path'); }
          filename = path.resolve(FRONTEND_ROOT, relative);
          if (!filename.toLowerCase().startsWith((FRONTEND_ROOT + path.sep).toLowerCase())) throw fail('Not found', 404);
          type = types[path.extname(filename).toLowerCase()];
          if (!type) throw fail('Not found', 404);
        }
        let contents;
        try { contents = await fs.readFile(filename); } catch (error) { if (error.code === 'ENOENT') throw fail('Not found', 404); throw error; }
        response.writeHead(200, { 'Content-Type': `${type}; charset=utf-8`, 'Cache-Control': 'no-store' });
        return response.end(contents);
      }
      if (request.method === 'GET' && pathname === '/health') return json(response, 200, { status: 'ok', database: 'postgresql' });
      if (request.method === 'POST' && ['/api/auth/register', '/api/auth/login'].includes(pathname)) {
        const register = pathname.endsWith('/register');
        if (!(register ? allowSignup : allowLogin)(request.socket.remoteAddress)) {
          request.resume(); return json(response, 429, { error: 'Too many attempts; try again later', code: 'RATE_LIMITED' });
        }
        const input = await readJson(request);
        if (register) return json(response, 201, { user: await auth.register(input) });
        const session = await auth.login(input);
        setSessionCookie(response, session.token, { secure: secureCookies,
          maxAge: Math.max(1, Math.floor((Date.parse(session.expiresAt) - Date.now()) / 1000)) });
        const { token, ...safeSession } = session;
        return json(response, 200, safeSession);
      }
      if (request.method === 'POST' && pathname === '/api/auth/logout') {
        request.resume();
        const token = getToken(request);
        let session;
        try { session = await service.authenticate(token); } catch (error) { if (error.status !== 401) throw error; }
        await auth.sessions.revoke(token);
        if (session) service.logout(session);
        setSessionCookie(response, '', { secure: secureCookies, maxAge: 0 });
        return json(response, 200, { status: 'signed_out' });
      }
      const friendAction = pathname.match(/^\/api\/friends\/requests\/([a-f0-9-]{36})\/(accept|decline|cancel)$/i);
      const voiceDownload = pathname.match(/^\/api\/messages\/(\d+)\/audio$/);
      const groupMessages = pathname.match(/^\/api\/groups\/([a-f0-9-]{36})\/messages$/i);
      const groupDetail = pathname.match(/^\/api\/groups\/([a-f0-9-]{36})$/i);
      const groupAudio = pathname.match(/^\/api\/groups\/messages\/(\d+)\/audio$/);
      const protectedPaths = ['/api/auth/me', '/session', '/messages', '/clients/current', '/api/users', '/api/messages', '/api/conversations', '/api/metrics', '/api/friends', '/api/friends/requests', '/api/messages/voice',
        '/api/groups', '/api/groups/voice', '/api/groups/member-lookup'];
      if (protectedPaths.includes(pathname) || friendAction || voiceDownload || groupMessages || groupDetail || groupAudio) {
        const session = await service.authenticate(getToken(request));
        if (voiceDownload && ['GET', 'HEAD'].includes(request.method)) {
          const audio = await service.store.audio(session.clientId, parseCursor(voiceDownload[1]));
          return serveAudio(request, response, audio);
        }
        if (request.method === 'POST' && pathname === '/api/messages/voice') {
          if (voiceUploads >= 2) { request.resume(); throw fail('Voice uploads are busy; try again shortly', 503); }
          voiceUploads++;
          try {
            const packet = await readVoiceUpload(request, url);
            return json(response, 202, await service.send(session, packet));
          } finally { voiceUploads--; }
        }
        if (groupAudio && ['GET', 'HEAD'].includes(request.method)) {
          const audio = await service.store.groups.audio(session.clientId, parseCursor(groupAudio[1]));
          return serveAudio(request, response, audio);
        }
        if (request.method === 'POST' && pathname === '/api/groups/voice') {
          if (voiceUploads >= 2) { request.resume(); throw fail('Voice uploads are busy; try again shortly', 503); }
          voiceUploads++;
          try {
            const packet = await readGroupVoiceUpload(request, url);
            return json(response, 202, await service.sendGroup(session, packet));
          } finally { voiceUploads--; }
        }
        if (request.method === 'POST' && pathname === '/api/groups') {
          const result = await service.store.groups.create(session.clientId, await readJson(request));
          if (result.created) service.notifyGroups(result.participants);
          return json(response, result.created ? 201 : 200, { group: result.group, created: result.created });
        }
        if (request.method === 'GET' && pathname === '/api/groups') {
          return json(response, 200, { groups: await service.store.groups.list(session.clientId) });
        }
        if (request.method === 'GET' && pathname === '/api/groups/member-lookup') {
          return json(response, 200, await service.store.groups.lookup(session.clientId, url.searchParams.get('username')));
        }
        if (request.method === 'GET' && groupDetail) {
          return json(response, 200, { group: await service.store.groups.detail(session.clientId, groupDetail[1]) });
        }
        if (request.method === 'GET' && groupMessages) {
          return json(response, 200, { messages: await service.store.groups.history(session.clientId, groupMessages[1],
            parseCursor(url.searchParams.get('before') ?? String(Number.MAX_SAFE_INTEGER))) });
        }
        if (request.method === 'POST' && groupMessages) {
          const input = await readJson(request);
          const packet = parseGroupPacket(JSON.stringify({ ...input, type: 'group_chat', groupId: groupMessages[1] }));
          return json(response, 202, await service.sendGroup(session, packet));
        }
        if (request.method === 'GET' && pathname === '/api/friends') return json(response, 200, await auth.friends.list(session.clientId));
        if (request.method === 'POST' && pathname === '/api/friends/requests') {
          const result = await auth.friends.send(session.clientId, await readJson(request));
          service.notifyFriends(result.participants);
          return json(response, result.created ? 201 : 200, { request: result.request });
        }
        if (request.method === 'POST' && friendAction) {
          if (!UUID.test(friendAction[1])) throw fail('Invalid request ID');
          request.resume();
          const result = await auth.friends.respond(session.clientId, friendAction[1], friendAction[2]);
          service.notifyFriends(result.participants);
          return json(response, 200, { request: result.request });
        }
        if (request.method === 'GET' && ['/api/auth/me', '/session'].includes(pathname)) return json(response, 200, session);
        if (request.method === 'GET' && pathname === '/api/users') return json(response, 200, { users: await auth.users.list(session.clientId) });
        if (request.method === 'GET' && pathname === '/api/conversations') return json(response, 200, { conversations: await service.store.conversations(session.clientId) });
        if (request.method === 'GET' && pathname === '/api/metrics') return json(response, 200, service.metrics());
        if (request.method === 'DELETE' && pathname === '/clients/current') {
          service.connections.disconnectHttp(session.sessionId);
          return json(response, 200, { status: 'disconnected' });
        }
        if (request.method === 'GET' && pathname === '/messages') {
          const after = parseCursor(url.searchParams.get('after') ?? '0');
          service.connections.touch(session.sessionId);
          return json(response, 200, { messages: await service.store.inbox(session.clientId, after), metrics: service.metrics() });
        }
        if (request.method === 'POST' && pathname === '/messages') {
          const packet = parsePacket(await readBody(request));
          service.connections.touch(session.sessionId);
          return json(response, 202, await service.send(session, packet));
        }
        if (request.method === 'GET' && pathname === '/api/messages') {
          const peer = url.searchParams.get('peer');
          if (!UUID.test(peer || '')) throw fail('peer must be a user UUID');
          return json(response, 200, { messages: await service.store.history(session.clientId, peer, parseCursor(url.searchParams.get('before') ?? String(Number.MAX_SAFE_INTEGER))) });
        }
      }
      json(response, 404, { error: 'Not found', code: 'NOT_FOUND' });
    } catch (error) {
      const status = error.status || 500;
      if (status >= 500) console.error('HTTP handler failed:', error.code || 'INTERNAL_ERROR');
      json(response, status, { error: status === 500 ? 'Server could not complete request' : error.message,
        code: error.code || (status >= 500 ? 'SERVER_ERROR' : 'INVALID_MESSAGE'),
        ...(error.members ? { members: error.members } : {}) });
    }
  };
}
module.exports = { createHttpHandler };
