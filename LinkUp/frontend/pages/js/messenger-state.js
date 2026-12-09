// Pure state: shared by history loading, live replay and optimistic ACK display.
export function createChatState(me, { read = {}, archived = [], groupRead = {}, groupArchived = [] } = {}) {
  const users = new Map();
  const threads = new Map();
  const groups = new Map();
  const groupThreads = new Map();
  const reads = new Map(Object.entries(read).filter(([, id]) => Number.isSafeInteger(id)));
  const archives = new Set(archived.filter(id => typeof id === 'string'));
  const groupReads = new Map(Object.entries(groupRead).filter(([, id]) => Number.isSafeInteger(id)));
  const groupArchives = new Set(groupArchived.filter(id => typeof id === 'string'));
  let activePeer = null, activeGroup = null;

  function thread(peer) {
    if (!threads.has(peer)) threads.set(peer, new Map());
    return threads.get(peer);
  }
  function messages(peer) { return [...thread(peer).values()].sort((a, b) => a.id - b.id); }
  function groupThread(id) {
    if (!groupThreads.has(id)) groupThreads.set(id, new Map());
    return groupThreads.get(id);
  }
  function groupMessages(id) { return [...groupThread(id).values()].sort((a, b) => a.id - b.id); }

  function isGroupMessage(message) {
    return Boolean(message) && (message.type === 'group_chat' ||
      (typeof message.groupId === 'string' && message.to === undefined));
  }
  function activity(item) {
    if (!item) return 0;
    return item.isGroup ? (groupMessages(item.id).at(-1)?.id || 0) : (messages(item.id).at(-1)?.id || 0);
  }
  function matches(name, query) {
    return String(name || '').toLowerCase().includes(query.toLowerCase());
  }

  function addGroup(raw) {
    if (!raw || typeof raw.id !== 'string') return;
    const previous = groups.get(raw.id) || {};
    groups.set(raw.id, {
      ...previous, ...raw,
      // Children of the group are tracked separately from conversation metadata.
      lastMessage: raw.lastMessage === undefined ? previous.lastMessage : raw.lastMessage,
      isGroup: true,
    });
  }

  return {
    users,
    groups,
    get activePeer() { return activePeer; },
    get activeGroup() { return activeGroup; },
    get activeKind() { return activeGroup ? 'group' : activePeer ? 'private' : null; },
    get activeId() { return activeGroup || activePeer; },
    addUser(user) { if (user.id !== me) users.set(user.id, user); },
    replaceUsers(friends) {
      users.clear();
      for (const user of friends) if (user.id !== me) users.set(user.id, user);
      if (!users.has(activePeer)) activePeer = null;
    },
    addGroup,
    replaceGroups(list) {
      const keep = new Set();
      for (const group of list || []) { addGroup(group); keep.add(group.id); }
      for (const id of [...groups.keys()]) if (!keep.has(id)) groups.delete(id);
      if (activeGroup && !groups.has(activeGroup)) activeGroup = null;
    },
    group(id) { return groups.get(id); },
    groupMessages,
    latestGroup(id) { return groupMessages(id).at(-1); },
    add(message) {
      if (isGroupMessage(message)) {
        if (typeof message.groupId !== 'string') return false;
        const metadata = groups.get(message.groupId) || { id: message.groupId, name: message.groupName || 'Group' };
        addGroup(message.groupName ? { ...metadata, name: message.groupName } : metadata);
        const target = groupThread(message.groupId), previous = target.get(message.id);
        target.set(message.id, message);
        return !previous;
      }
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
    select(peer) { activePeer = peer; activeGroup = null; },
    selectGroup(id) { activeGroup = id; activePeer = null; },
    markRead(peer) {
      const incoming = messages(peer).filter(message => message.from !== me);
      if (incoming.length) reads.set(peer, Math.max(reads.get(peer) || 0, incoming.at(-1).id));
    },
    markGroupRead(id) {
      const incoming = groupMessages(id).filter(message => message.from !== me);
      if (incoming.length) groupReads.set(id, Math.max(groupReads.get(id) || 0, incoming.at(-1).id));
    },
    unread(peer) { return messages(peer).filter(message => message.from !== me && message.id > (reads.get(peer) || 0)).length; },
    groupUnread(id) {
      return groupMessages(id).filter(message => message.from !== me && message.id > (groupReads.get(id) || 0)).length;
    },
    unreadTotal() {
      let total = 0;
      for (const id of users.keys()) total += this.unread(id);
      for (const id of groups.keys()) total += this.groupUnread(id);
      return total;
    },
    archiveUnreadTotal() {
      let total = 0;
      for (const id of archives) total += this.unread(id);
      for (const id of groupArchives) total += this.groupUnread(id);
      return total;
    },
    isArchived(peer) { return archives.has(peer); },
    toggleArchive(peer) { if (archives.has(peer)) archives.delete(peer); else archives.add(peer); },
    isGroupArchived(id) { return groupArchives.has(id); },
    toggleGroupArchive(id) { if (groupArchives.has(id)) groupArchives.delete(id); else groupArchives.add(id); },
    preferences() {
      return { read: Object.fromEntries(reads), archived: [...archives],
        groupRead: Object.fromEntries(groupReads), groupArchived: [...groupArchives] };
    },
    visible(filter, query = '') {
      const usersVisible = [...users.values()].filter(user => matches(user.username, query) &&
        (filter === 'archive' ? archives.has(user.id) : !archives.has(user.id)));
      const groupsVisible = [...groups.values()].filter(group => matches(group.name, query) &&
        (filter === 'archive' ? groupArchives.has(group.id) : !groupArchives.has(group.id)));
      const sorted = list => list.sort((a, b) => activity(b) - activity(a) ||
        String(a.isGroup ? a.name : a.username).localeCompare(String(b.isGroup ? b.name : b.username)));
      if (filter === 'groups') return sorted(groupsVisible);
      if (filter === 'unread') {
        return sorted([...usersVisible.filter(user => this.unread(user.id) > 0),
          ...groupsVisible.filter(group => this.groupUnread(group.id) > 0)]);
      }
      if (filter === 'archive') return sorted([...usersVisible, ...groupsVisible]);
      return sorted(usersVisible);
    },
  };
}
