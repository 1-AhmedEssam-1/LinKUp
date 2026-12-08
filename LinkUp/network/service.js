const { EventEmitter } = require('node:events');
const { createConnections } = require('./connections');
const { fail } = require('./packet');
function createService(store, options = {}) {
  const events = new EventEmitter();
  const connections = createConnections(options);
  let accepted = 0, previousAccepted = 0, lastSample = Date.now(), rate = 0;
  return {
    store, events, connections,
    authenticate(token) {
      const session = typeof token === 'string' && store.authenticate(token);
      if (!session) throw fail('Session expired or unknown; create a new session', 401);
      return session;
    },
    async send(session, packet) {
      const result = await store.accept(session.clientId, packet);
      if (!result.duplicate) { accepted++; events.emit('message', result.message); }
      return { type: 'ack', messageId: packet.messageId, status: 'sent',
        id: result.message.id, duplicate: result.duplicate };
    },
    sample() {
      const now = Date.now();
      rate = Number(((accepted - previousAccepted) / Math.max((now - lastSample) / 1000, 0.001)).toFixed(2));
      previousAccepted = accepted;
      lastSample = now;
    },
    metrics() {
      return { type: 'metrics', ...connections.metrics(), acceptedMessages: accepted,
        acceptedMessagesPerSecond: rate, uptimeSeconds: Math.floor(process.uptime()) };
    },
  };
}
module.exports = { createService };
