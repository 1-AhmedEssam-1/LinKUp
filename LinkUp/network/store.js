const { createMessages } = require('../backend/messages');
const { createSessions } = require('../backend/sessions');
// PostgreSQL adapter shared by HTTP and WebSocket. No anonymous identities or
// JSON files: session identity is the authenticated user's UUID.
function createStore(database, options = {}) {
  const messages = createMessages(database);
  const sessions = createSessions(database, options);
  return { ...messages, authenticate: token => sessions.authenticate(token), flush: async () => {} };
}
module.exports = { createStore };
