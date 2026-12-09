const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
async function state() {
  const source = await fs.readFile(path.join(__dirname, '../frontend/pages/js/messenger-state.js'), 'utf8');
  return (await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'))).createChatState;
}
const msg = (id, from = 'bob', to = 'alice', text = 'Hello') => ({ id, from, to, text, messageId: 'm' + id, createdAt: new Date().toISOString() });
test('frontend merges live/history records by ID and isolates private threads', async () => {
  const create = await state(); const chat = create('alice');
  chat.addUser({ id: 'bob', username: 'Bob' }); chat.addUser({ id: 'charlie', username: 'Charlie' });
  assert.equal(chat.add(msg(1)), true); assert.equal(chat.add(msg(1)), false);
  chat.add(msg(2, 'alice', 'bob', 'Reply')); chat.add(msg(3, 'charlie'));
  assert.equal(chat.add(msg(4, 'bob', 'charlie', 'Not mine')), false);
  assert.deepEqual(chat.messages('bob').map(m => m.text), ['Hello', 'Reply']);
  assert.equal(chat.messages('charlie').length, 1);
});
test('frontend unread preferences survive hydration without counting sent messages', async () => {
  const create = await state(); const chat = create('alice');
  chat.add(msg(1)); chat.add(msg(2, 'alice', 'bob')); assert.equal(chat.unread('bob'), 1);
  chat.markRead('bob'); assert.equal(chat.unread('bob'), 0);
  const restored = create('alice', chat.preferences()); restored.add(msg(1)); restored.add(msg(3));
  assert.equal(restored.unread('bob'), 1);
});
test('frontend search, archives and latest-message ordering use real user IDs', async () => {
  const create = await state(); const chat = create('alice');
  chat.addUser({ id: 'bob', username: 'Bob' }); chat.addUser({ id: 'charlie', username: 'Charlie' });
  chat.add(msg(1)); chat.add(msg(4, 'charlie'));
  assert.deepEqual(chat.visible('chats').map(u => u.id), ['charlie', 'bob']);
  assert.deepEqual(chat.visible('chats', 'BO').map(u => u.id), ['bob']);
  chat.toggleArchive('bob'); assert.deepEqual(chat.visible('archive').map(u => u.id), ['bob']);
  assert.deepEqual(chat.visible('chats').map(u => u.id), ['charlie']);
  const restored = create('alice', chat.preferences()); restored.addUser({ id: 'bob', username: 'Bob' });
  assert.equal(restored.isArchived('bob'), true);
});
test('frontend history merges in order and later authoritative data refreshes an ACK row', async () => {
  const create = await state(); const chat = create('alice');
  chat.add(msg(10)); chat.add(msg(3)); chat.add(msg(8));
  chat.add({ ...msg(10), createdAt: '2026-01-01T00:00:00Z' });
  assert.deepEqual(chat.messages('bob').map(m => m.id), [3, 8, 10]);
  assert.equal(chat.latest('bob').createdAt, '2026-01-01T00:00:00Z');
});

test('live messages resolve names without exposing internal IDs and friends replace stale contacts', async () => {
  const create = await state(); const chat = create('alice');
  chat.add({ ...msg(1), fromUsername: 'Bob' });
  assert.equal(chat.users.get('bob').username, 'Bob');
  chat.add({ ...msg(2, 'unknown-peer'), fromUsername: undefined });
  assert.equal(chat.users.get('unknown-peer').username, 'Contact');
  chat.replaceUsers([{ id: 'bob', username: 'Bob' }]);
  assert.equal(chat.users.has('unknown-peer'), false);
  assert.deepEqual(chat.visible('chats').map(user => user.username), ['Bob']);
});

const groupMsg = (id, groupId = 'grp', from = 'bob', fromUsername = 'Bob', text = 'Hello group') =>
  ({ type: 'group_chat', id, groupId, groupName: 'Study Group', from, fromUsername, text, kind: 'text', createdAt: new Date().toISOString() });

test('frontend routes group packets, tracks unread/archive and restores group preferences', async () => {
  const create = await state(); const chat = create('alice');
  chat.addGroup({ id: 'grp', name: 'Study Group', memberCount: 3, ownerId: 'bob' });
  assert.equal(chat.add(groupMsg(1)), true);
  assert.equal(chat.add(groupMsg(1)), false);
  chat.add(groupMsg(2, 'grp', 'alice', 'Alice', 'My reply'));
  assert.equal(chat.groupUnread('grp'), 1);
  assert.deepEqual(chat.groupMessages('grp').map(message => message.text), ['Hello group', 'My reply']);
  chat.markGroupRead('grp');
  assert.equal(chat.groupUnread('grp'), 0);
  chat.toggleGroupArchive('grp');
  assert.deepEqual(chat.visible('groups').map(group => group.id), []);
  assert.deepEqual(chat.visible('archive').map(item => item.id), ['grp']);
  const restored = create('alice', chat.preferences());
  restored.addGroup({ id: 'grp', name: 'Study Group', memberCount: 3 });
  assert.equal(restored.isGroupArchived('grp'), true);
});

test('frontend combined unread and search include private chats and groups', async () => {
  const create = await state(); const chat = create('alice');
  chat.addUser({ id: 'bob', username: 'Bob' });
  chat.addGroup({ id: 'grp', name: 'Study Group', memberCount: 2 });
  chat.add(msg(1, 'bob'));
  chat.add(groupMsg(2));
  assert.deepEqual(chat.visible('unread').map(item => item.id).sort(), ['bob', 'grp']);
  assert.deepEqual(chat.visible('groups', 'stu').map(group => group.id), ['grp']);
  assert.deepEqual(chat.visible('chats', 'bo').map(user => user.id), ['bob']);
  assert.equal(chat.unreadTotal(), 2);
});

test('frontend archive unread counter totals archived private and group messages', async () => {
  const create = await state(); const chat = create('alice');
  chat.addUser({ id: 'bob', username: 'Bob' });
  chat.addGroup({ id: 'grp', name: 'Study Group', memberCount: 2 });
  chat.add(msg(1, 'bob')); chat.add(msg(2, 'bob'));
  chat.add(groupMsg(3));
  chat.toggleArchive('bob'); chat.toggleGroupArchive('grp');
  assert.equal(chat.archiveUnreadTotal(), 3);
  chat.markRead('bob');
  assert.equal(chat.archiveUnreadTotal(), 1);
  const restored = create('alice', chat.preferences());
  restored.addUser({ id: 'bob', username: 'Bob' });
  restored.addGroup({ id: 'grp', name: 'Study Group', memberCount: 2 });
  restored.add(groupMsg(3)); restored.add(groupMsg(4));
  assert.equal(restored.archiveUnreadTotal(), 2);
});
