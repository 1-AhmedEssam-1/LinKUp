const { WebSocketServer, WebSocket } = require('ws');
const { parsePacket, parseCursor, fail, MAX_PAYLOAD_BYTES } = require('./packet');
const { parseGroupPacket } = require('../backend/groups');
const { getToken, sameOrigin } = require('../backend/http-session');
function setupWebSocket(server, service, { heartbeatMs = 4000 } = {}) {
  const wss = new WebSocketServer({ server, path: '/ws', maxPayload: MAX_PAYLOAD_BYTES });
  // ws forwards HTTP listen errors; the server factory handles and cleans them up.
  wss.on('error', () => {});
  function send(socket, packet) {
    if (socket.readyState !== WebSocket.OPEN) return;
    if (socket.bufferedAmount > 1024 * 1024) return socket.terminate();
    socket.send(JSON.stringify(packet), error => { if (error) socket.terminate(); });
  }
  function deliverChat(socket, message) {
    if (message.id <= socket.cursor) return;
    send(socket, message); socket.cursor = message.id;
  }
  const deliverTo = (clientId, message) => {
    for (const socket of service.connections.forClient(clientId)) {
      if (Date.now() >= socket.expiresAt) { socket.close(1008, 'Session expired'); continue; }
      if (socket.syncing) {
        if (socket.backlog.length >= 2000) { socket.terminate(); continue; }
        socket.backlog.push(message);
      } else deliverChat(socket, message);
    }
  };
  const deliver = message => deliverTo(message.to, message);
  const deliverGroup = ({ message, recipients }) => {
    for (const clientId of recipients) deliverTo(clientId, message);
  };
  service.events.on('message', deliver);
  service.events.on('group_message', deliverGroup);
  const notifyFriends = participants => {
    for (const userId of participants) for (const socket of service.connections.forClient(userId)) {
      if (Date.now() < socket.expiresAt) send(socket, { type: 'friends_changed' });
    }
  };
  service.events.on('friends', notifyFriends);
  const notifyGroups = participants => {
    for (const userId of participants) for (const socket of service.connections.forClient(userId)) {
      if (Date.now() < socket.expiresAt) send(socket, { type: 'groups_changed' });
    }
  };
  service.events.on('groups', notifyGroups);
  wss.on('connection', (socket, request) => {
    if (!sameOrigin(request)) { socket.close(1008, 'Cross-origin connection rejected'); return; }
    socket.isAlive = true; socket.cursor = 0; socket.backlog = []; socket.syncing = true;
    let session, token = getToken(request), processing = Promise.resolve(), queued = 0;
    const handshakeTimer = setTimeout(() => socket.close(1008, 'Sign in required'), 5000);
    socket.on('pong', () => { socket.isAlive = true; });
    socket.on('error', () => socket.terminate());
    socket.on('close', () => { clearTimeout(handshakeTimer); service.connections.remove(socket); });
    socket.refreshAuth = async () => {
      if (!session) return;
      try { session = await service.authenticate(token); }
      catch (error) { socket.close(error.status === 401 ? 1008 : 1011, error.status === 401 ? 'Session expired' : 'Database unavailable'); }
    };
    socket.on('message', (data, isBinary) => {
      if (++queued > 32) { socket.close(1008, 'Too many queued packets'); return; }
      processing = processing.then(async () => {
        let incoming;
        try {
          if (isBinary) throw fail('Only text messages are supported');
          try { incoming = JSON.parse(data.toString('utf8')); } catch { throw fail('Message must be valid JSON'); }
          if (!session) {
            if (!incoming || incoming.type !== 'resume') throw fail('First packet must be resume');
            token ||= incoming.token;
            session = await service.authenticate(token);
            socket.cursor = parseCursor(String(incoming.after ?? 0));
            clearTimeout(handshakeTimer);
            if (socket.readyState !== WebSocket.OPEN) return;
            socket.sessionId = session.sessionId;
            socket.expiresAt = Date.parse(session.expiresAt);
            service.connections.add(session.clientId, socket);
            send(socket, { type: 'welcome', ...session, connectionId: session.clientId });
            let page;
            do {
              page = await service.store.inbox(session.clientId, socket.cursor);
              if (socket.readyState !== WebSocket.OPEN) return;
              for (const message of page) deliverChat(socket, message);
            } while (page.length === 200);
            for (const message of socket.backlog.sort((a, b) => a.id - b.id)) deliverChat(socket, message);
            socket.backlog = []; socket.syncing = false;
            return;
          }
          session = await service.authenticate(token);
          if (incoming && incoming.type === 'group_chat') {
            send(socket, await service.sendGroup(session, parseGroupPacket(data.toString('utf8'))));
          } else {
            send(socket, await service.send(session, parsePacket(data.toString('utf8'))));
          }
        } catch (error) {
          send(socket, { type: 'error', messageId: incoming?.messageId,
            message: error.status ? error.message : 'Server could not complete request',
            code: error.status === 401 ? 'AUTH_ERROR' : error.code || (error.status ? 'INVALID_MESSAGE' : 'SERVER_ERROR') });
          if (error.status === 401) socket.close(1008, 'Sign in required');
        } finally { queued--; }
      }).catch(() => socket.terminate());
    });
  });
  let checking = false;
  const heartbeat = setInterval(async () => {
    if (checking) return;
    checking = true;
    try {
      await Promise.all([...wss.clients].map(async socket => {
        if (!socket.isAlive) { socket.terminate(); return; }
        socket.isAlive = false;
        if (socket.readyState === WebSocket.OPEN) socket.ping(undefined, undefined, error => { if (error) socket.terminate(); });
        await socket.refreshAuth?.();
      }));
    } finally { checking = false; }
  }, heartbeatMs);
  wss.on('close', () => { clearInterval(heartbeat); service.events.off('message', deliver);
    service.events.off('group_message', deliverGroup); service.events.off('friends', notifyFriends);
    service.events.off('groups', notifyGroups); });
  return { wss, broadcast(packet) {
    for (const socket of wss.clients) {
      if (socket.sessionId && Date.now() < socket.expiresAt) send(socket, packet);
    }
  } };
}
module.exports = { setupWebSocket };
