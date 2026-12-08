// Pure state: shared by history loading, live replay and optimistic ACK display.
export function createChatState(me, { read = {}, archived = [] } = {}) {
  const users = new Map();
  const threads = new Map();
  const reads = new Map(Object.entries(read).filter(([, id]) => Number.isSafeInteger(id)));
  const archives = new Set(archived.filter(id => typeof id === 'string'));
  let activePeer = null;
  function thread(peer) {
    if (!threads.has(peer)) threads.set(peer, new Map());
    return threads.get(peer);
  }
  function messages(peer) { return [...thread(peer).values()].sort((a, b) => a.id - b.id); }
  return {
    users,
    get activePeer() { return activePeer; },
    addUser(user) { if (user.id !== me) users.set(user.id, user); },
    replaceUsers(friends) {
      users.clear();
      for (const user of friends) if (user.id !== me) users.set(user.id, user);
      if (!users.has(activePeer)) activePeer = null;
    },
    add(message) {
      if (message.from !== me && message.to !== me) return false;
      const peer = message.from === me ? message.to : message.from;
      const name = message.from === me ? message.toUsername : message.fromUsername;
      if (!users.has(peer)) users.set(peer, { id: peer, username: name || 'Contact' });
      else if (name) users.set(peer, { ...users.get(peer), username: name });
      const target = thread(peer), previous = target.get(message.id);
      target.set(message.id, message);
      return !previous;
    },
    messages,
    latest(peer) { return messages(peer).at(-1); },
    select(peer) { activePeer = peer; },
    markRead(peer) {
      const incoming = messages(peer).filter(message => message.from !== me);
      if (incoming.length) reads.set(peer, Math.max(reads.get(peer) || 0, incoming.at(-1).id));
    },
    unread(peer) { return messages(peer).filter(message => message.from !== me && message.id > (reads.get(peer) || 0)).length; },
    isArchived(peer) { return archives.has(peer); },
    toggleArchive(peer) { if (archives.has(peer)) archives.delete(peer); else archives.add(peer); },
    preferences() { return { read: Object.fromEntries(reads), archived: [...archives] }; },
    visible(filter, query = '') {
      return [...users.values()].filter(user => user.username.toLowerCase().includes(query.toLowerCase()) &&
        (filter === 'archive' ? archives.has(user.id) : !archives.has(user.id)) &&
        (filter !== 'unread' || this.unread(user.id) > 0))
        .sort((a, b) => (this.latest(b.id)?.id || 0) - (this.latest(a.id)?.id || 0) || a.username.localeCompare(b.username));
    },
  };
}
