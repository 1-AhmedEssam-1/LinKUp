const { EventEmitter } = require('node:events');
const { createConnections } = require('./connections');
function createService(store, options = {}) {
  const events = new EventEmitter();
  const connections = createConnections(options);
  let accepted = 0, previousAccepted = 0, lastSample = Date.now(), rate = 0;
  return {
    store, events, connections,
    authenticate(token) { return store.authenticate(token); },
    notifyFriends(participants) { events.emit('friends', participants); },
    notifyGroups(participants) { events.emit('groups', participants); },
    async send(session, packet) {
      const result = await store.accept(session.clientId, packet);
      if (!result.duplicate) { accepted++; events.emit('message', result.message); }
      return { type: 'ack', messageId: packet.messageId, status: 'sent', id: result.message.id, duplicate: result.duplicate,
        ...(result.message.kind === 'voice' ? { message: result.message } : {}) };
    },
    async sendGroup(session, packet) {
      const result = await store.groups.accept(session.clientId, packet);
      if (!result.duplicate) {
        accepted++;
        events.emit('group_message', { message: result.message, recipients: result.recipients });
      }
      return { type: 'ack', messageId: packet.messageId, status: 'sent', id: result.message.id,
        duplicate: result.duplicate, groupId: result.message.groupId,
        ...(result.message.kind === 'voice' ? { message: result.message } : {}) };
    },
    logout(session) {
      for (const socket of connections.forClient(session.clientId)) {
        if (socket.sessionId === session.sessionId) socket.close(1008, 'Signed out');
      }
      connections.disconnectHttp(session.sessionId);
    },
    sample() {
      const now = Date.now();
      rate = Number(((accepted - previousAccepted) / Math.max((now - lastSample) / 1000, 0.001)).toFixed(2));
      previousAccepted = accepted; lastSample = now;
    },
    metrics() {
      return { type: 'metrics', ...connections.metrics(), acceptedMessages: accepted,
        acceptedMessagesPerSecond: rate, uptimeSeconds: Math.floor(process.uptime()) };
    },
  };
}
module.exports = { createService };
