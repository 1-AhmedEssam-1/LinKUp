const fs = require('node:fs/promises');
const path = require('node:path');
const { parsePacket, parseCursor, fail, MAX_PAYLOAD_BYTES } = require('./packet');

const files = new Map([
  ['/network-test', ['test.html', 'text/html']],
  ['/metrics', ['metrics.html', 'text/html']],
  ['/client-connection.js', ['client-connection.js', 'text/javascript']],
  ['/http-client-connection.js', ['http-client-connection.js', 'text/javascript']],
  ['/browser-common.js', ['browser-common.js', 'text/javascript']],
  ['/test-page.js', ['test-page.js', 'text/javascript']],
  ['/reliability/retry.js', ['../reliability/retry.js', 'text/javascript']],
]);
function json(response, status, value) {
  if (response.destroyed || response.writableEnded) return;
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(value));
}
async function readBody(request) {
  if (request.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    request.resume();
    throw fail('Content-Type must be application/json', 415);
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size <= MAX_PAYLOAD_BYTES) chunks.push(chunk);
    // Keep draining without retaining an oversized body.
  }
  if (size > MAX_PAYLOAD_BYTES) throw fail('Request body is too large', 413);
  return Buffer.concat(chunks).toString('utf8');
}
function createHttpHandler(service) {
  return async function handleRequest(request, response) {
    try {
      const url = new URL(request.url, 'http://localhost');
      const pathname = url.pathname;
      if (request.method === 'GET' && pathname === '/') {
        response.writeHead(302, { Location: '/network-test' });
        return response.end();
      }
      if (request.method === 'GET' && files.has(pathname)) {
        const [name, type] = files.get(pathname);
        const contents = await fs.readFile(path.join(__dirname, name));
        response.writeHead(200, { 'Content-Type': `${type}; charset=utf-8`, 'Cache-Control': 'no-store' });
        return response.end(contents);
      }
      if (request.method === 'GET' && pathname === '/health') return json(response, 200, { status: 'ok' });
      if (request.method === 'GET' && pathname === '/api/metrics') return json(response, 200, service.metrics());
      if (request.method === 'POST' && pathname === '/clients') {
        request.resume();
        return json(response, 201, await service.store.createSession());
      }
      if (['/session', '/messages', '/clients/current'].includes(pathname)) {
        const session = service.authenticate(request.headers['x-session-token']);
        if (request.method === 'GET' && pathname === '/session') return json(response, 200, session);
        if (request.method === 'DELETE' && pathname === '/clients/current') {
          service.connections.disconnectHttp(session.clientId);
          return json(response, 200, { status: 'disconnected' });
        }
        if (request.method === 'GET' && pathname === '/messages') {
          const after = parseCursor(url.searchParams.get('after') ?? '0');
          service.connections.touch(session.clientId);
          return json(response, 200, { messages: service.store.inbox(session.clientId, after), metrics: service.metrics() });
        }
        if (request.method === 'POST' && pathname === '/messages') {
          const packet = parsePacket(await readBody(request));
          service.connections.touch(session.clientId);
          return json(response, 202, await service.send(session, packet));
        }
      }
      json(response, 404, { error: 'Not found', code: 'NOT_FOUND' });
    } catch (error) {
      const status = error.status || 500;
      if (status >= 500) console.error('HTTP handler:', error.message);
      json(response, status, { error: status === 500 ? 'Server could not complete request' : error.message,
        code: error.code || (status >= 500 ? 'SERVER_ERROR' : 'INVALID_MESSAGE') });
    }
  };
}
module.exports = { createHttpHandler };
