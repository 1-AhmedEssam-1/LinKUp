const { createMessages } = require('../backend/messages');
const { createGroups } = require('../backend/groups');
const { createSessions } = require('../backend/sessions');
// PostgreSQL adapter shared by HTTP and WebSocket. No anonymous identities or
// JSON files: session identity is the authenticated user's UUID.
function createStore(database, options = {}) {
  const messages = createMessages(database);
  const groups = createGroups(database);
  const sessions = createSessions(database, options);
  return {
    ...messages,
    groups,
    async inbox(userId, after = 0) {
      const [privateMessages, groupMessages] = await Promise.all([
        messages.inbox(userId, after),
        groups.inbox(userId, after),
      ]);
      return [...privateMessages, ...groupMessages].sort((a, b) => a.id - b.id).slice(0, 200);
    },
    authenticate: token => sessions.authenticate(token),
    flush: async () => {},
  };
}
module.exports = { createStore };
