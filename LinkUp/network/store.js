const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

// Demo persistence adapter. Replace with the backend database adapter at integration.
async function createStore({ file = null, maxSessions = 1000, maxMessages = 10000 } = {}) {
  let state = { sessions: [], messages: [], sequence: 0 };
  if (file) {
    try {
      state = JSON.parse(await fs.readFile(file, 'utf8'));
      if (!Array.isArray(state.sessions) || !Array.isArray(state.messages) ||
          !Number.isSafeInteger(state.sequence)) throw new Error('Invalid network store');
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  let queue = Promise.resolve();
  function commit(change) {
    const work = queue.then(async () => {
      const next = structuredClone(state);
      const result = change(next);
      if (file) {
        await fs.mkdir(path.dirname(file), { recursive: true });
        const temporary = file + '.tmp';
        await fs.writeFile(temporary, JSON.stringify(next), { mode: 0o600 });
        await fs.rename(temporary, file);
      }
      state = next;
      return result;
    });
    queue = work.catch(() => {});
    return work;
  }
  return {
    authenticate(token) { return state.sessions.find(session => session.token === token); },
    createSession() {
      return commit(next => {
        if (next.sessions.length >= maxSessions) throw Object.assign(new Error('Demo session capacity reached'), { status: 503 });
        const session = { clientId: randomUUID(), token: randomUUID() };
        next.sessions.push(session);
        return session;
      });
    },
    accept(senderId, packet) {
      return commit(next => {
        const existing = next.messages.find(m => m.from === senderId && m.messageId === packet.messageId);
        if (existing) {
          if (existing.to !== packet.to || existing.text !== packet.text) {
            throw Object.assign(new Error('messageId already used for different content'), { status: 409 });
          }
          return { message: existing, duplicate: true };
        }
        if (!next.sessions.some(s => s.clientId === packet.to)) {
          throw Object.assign(new Error('Recipient does not exist'), { status: 404 });
        }
        if (next.messages.length >= maxMessages) throw Object.assign(new Error('Demo message capacity reached'), { status: 503 });
        const message = { type: 'chat', id: ++next.sequence, messageId: packet.messageId,
          from: senderId, to: packet.to, text: packet.text, createdAt: new Date().toISOString() };
        next.messages.push(message);
        return { message, duplicate: false };
      });
    },
    inbox(clientId, after = 0) { return state.messages.filter(m => m.to === clientId && m.id > after); },
    flush() { return queue; },
  };
}
module.exports = { createStore };
