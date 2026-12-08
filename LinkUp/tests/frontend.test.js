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
