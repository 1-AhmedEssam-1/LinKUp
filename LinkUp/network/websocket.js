const { WebSocketServer, WebSocket } = require('ws');
const { parsePacket, parseCursor, fail, MAX_PAYLOAD_BYTES } = require('./packet');

function setupWebSocket(server, service, { heartbeatMs = 4000 } = {}) {
  const wss = new WebSocketServer({ server, path: '/ws', maxPayload: MAX_PAYLOAD_BYTES });
  function send(socket, packet) {
    if (socket.readyState !== WebSocket.OPEN) return;
    // A slow client can recover from its cursor instead of growing memory forever.
    if (socket.bufferedAmount > 1024 * 1024) return socket.terminate();
    socket.send(JSON.stringify(packet), error => { if (error) socket.terminate(); });
  }
  const deliver = message => {
    for (const socket of service.connections.forClient(message.to)) send(socket, message);
  };
  service.events.on('message', deliver);
  wss.on('connection', socket => {
    socket.isAlive = true;
    let session;
    let processing = Promise.resolve();
    const handshakeTimer = setTimeout(() => socket.close(1008, 'Session handshake required'), 5000);
    socket.on('pong', () => { socket.isAlive = true; });
    socket.on('error', () => socket.terminate());
    socket.on('close', () => {
      clearTimeout(handshakeTimer);
      service.connections.remove(socket);
    });
    socket.on('message', (data, isBinary) => {
      // Serialize this client's packets so resume always finishes before chat.
      processing = processing.then(async () => {
        let incoming;
        try {
          if (isBinary) throw fail('Only text messages are supported');
          try { incoming = JSON.parse(data.toString('utf8')); } catch { throw fail('Message must be valid JSON'); }
          if (!session) {
            if (!incoming || incoming.type !== 'resume') throw fail('First packet must be resume');
            const after = parseCursor(String(incoming.after ?? 0));
            session = incoming.token ? service.authenticate(incoming.token) : await service.store.createSession();
            clearTimeout(handshakeTimer);
            if (socket.readyState !== WebSocket.OPEN) return;
            service.connections.add(session.clientId, socket);
            send(socket, { type: 'welcome', ...session, connectionId: session.clientId });
            for (const message of service.store.inbox(session.clientId, after)) send(socket, message);
            return;
          }
          const packet = parsePacket(data.toString('utf8'));
          const ack = await service.send(session, packet);
          send(socket, ack);
        } catch (error) {
          send(socket, { type: 'error', messageId: incoming?.messageId,
            message: error.status ? error.message : 'Server could not complete request',
            code: error.code || (error.status >= 500 || !error.status ? 'SERVER_ERROR' : 'INVALID_MESSAGE') });
          if (error.status === 401) socket.close(1008, 'Unknown session');
        }
      }).catch(() => socket.terminate());
    });
  });
  const heartbeat = setInterval(() => {
    for (const socket of wss.clients) {
      if (!socket.isAlive) { socket.terminate(); continue; }
      socket.isAlive = false;
      if (socket.readyState === WebSocket.OPEN) socket.ping(undefined, undefined, error => {
        if (error) socket.terminate();
      });
    }
  }, heartbeatMs);
  wss.on('close', () => {
    clearInterval(heartbeat);
    service.events.off('message', deliver);
  });
  return { wss, broadcast(packet) { for (const socket of wss.clients) send(socket, packet); } };
}
module.exports = { setupWebSocket };
