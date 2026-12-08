const test = require('node:test');
const assert = require('node:assert/strict');
const { appFor, account, request, befriend, message, welcomed } = require('./helpers.cjs');

test('friend acceptance is required for HTTP/WS sending and private history', async t => {
  const app = await appFor(t), a = await account(app, 'FriendAlice'), b = await account(app, 'FriendBob');
  assert.deepEqual((await request(app, '/api/users', { session: a })).data.users, []);
  const packet = message(b.clientId, 'Not allowed yet');
  const blocked = await request(app, '/messages', { method: 'POST', session: a, body: packet });
  assert.equal(blocked.status, 403); assert.equal(blocked.data.code, 'FRIENDSHIP_REQUIRED');
  assert.equal((await request(app, `/api/messages?peer=${b.clientId}`, { session: a })).status, 403);
  const socket = await welcomed(app, a);
  socket.send(JSON.stringify(packet)); assert.equal((await socket.next('error')).code, 'FRIENDSHIP_REQUIRED');
  const sent = await request(app, '/api/friends/requests', { method: 'POST', session: a, body: { username: ' friendbob ' } });
  assert.equal(sent.status, 201);
  const id = sent.data.request.id;
  const duplicate = await request(app, '/api/friends/requests', { method: 'POST', session: a, body: { username: 'FriendBob' } });
  assert.equal(duplicate.status, 200); assert.equal(duplicate.data.request.id, id);
  assert.equal((await request(app, '/messages', { method: 'POST', session: a, body: packet })).status, 403);
  const inbox = (await request(app, '/api/friends', { session: b })).data;
  assert.equal(inbox.incoming[0].from.username, 'FriendAlice');
  assert.equal((await request(app, `/api/friends/requests/${id}/accept`, { method: 'POST', session: a })).status, 403);
  assert.equal((await request(app, `/api/friends/requests/${id}/accept`, { method: 'POST', session: b })).status, 200);
  assert.equal((await request(app, '/api/users', { session: a })).data.users[0].username, 'FriendBob');
  const success = await request(app, '/messages', { method: 'POST', session: a, body: packet });
  assert.equal(success.status, 202);
  const delivered = (await request(app, '/messages', { session: b })).data.messages[0];
  assert.equal(delivered.fromUsername, 'FriendAlice'); assert.equal(delivered.toUsername, 'FriendBob');
  assert.equal(delivered.text, packet.text);
});

test('requests cannot be accepted/declined by an unrelated user; cancellation and resending work', async t => {
  const app = await appFor(t), a = await account(app), b = await account(app), c = await account(app);
  const send = () => request(app, '/api/friends/requests', { method: 'POST', session: a, body: { username: b.user.username } });
  const first = await send(), id = first.data.request.id;
  assert.equal((await request(app, `/api/friends/requests/${id}/accept`, { method: 'POST', session: c })).status, 404);
  assert.equal((await request(app, `/api/friends/requests/${id}/decline`, { method: 'POST', session: a })).status, 403);
  assert.equal((await request(app, `/api/friends/requests/${id}/cancel`, { method: 'POST', session: b })).status, 403);
  assert.equal((await request(app, `/api/friends/requests/${id}/decline`, { method: 'POST', session: b })).status, 200);
  assert.equal((await request(app, '/messages', { method: 'POST', session: a, body: message(b.clientId) })).status, 403);
  const resent = await send(); assert.equal(resent.status, 201); assert.notEqual(resent.data.request.id, id);
  assert.equal((await request(app, `/api/friends/requests/${id}/accept`, { method: 'POST', session: b })).status, 404);
  assert.equal((await request(app, `/api/friends/requests/${resent.data.request.id}/cancel`, { method: 'POST', session: a })).status, 200);
  assert.deepEqual((await request(app, '/api/friends', { session: b })).data.incoming, []);
});

test('opposite simultaneous requests never automatically establish friendship', async t => {
  const app = await appFor(t), a = await account(app), b = await account(app);
  const results = await Promise.all([
    request(app, '/api/friends/requests', { method: 'POST', session: a, body: { username: b.user.username } }),
    request(app, '/api/friends/requests', { method: 'POST', session: b, body: { username: a.user.username } }),
  ]);
  assert.deepEqual(results.map(r => r.status).sort(), [201, 409]);
  assert.equal((await app.database.query('SELECT status FROM friendships')).rows[0].status, 'pending');
  assert.equal((await request(app, '/messages', { method: 'POST', session: a, body: message(b.clientId) })).status, 403);
});

test('invalid targets are rejected and an accepted friendship survives session changes', async t => {
  const app = await appFor(t), a = await account(app), b = await account(app);
  assert.equal((await request(app, '/api/friends/requests', { method: 'POST', session: a, body: {} })).status, 400);
  assert.equal((await request(app, '/api/friends/requests', { method: 'POST', session: a, body: { username: a.user.username } })).status, 400);
  assert.equal((await request(app, '/api/friends/requests', { method: 'POST', session: a, body: { username: 'UnknownName' } })).status, 404);
  await befriend(app, a, b);
  assert.equal((await request(app, '/api/friends/requests', { method: 'POST', session: a, body: { username: b.user.username } })).status, 409);
  assert.equal((await request(app, '/api/friends', { session: a })).data.friends[0].username, b.user.username);
  assert.equal((await request(app, '/api/friends', { session: b })).data.friends[0].username, a.user.username);
});

test('existing pre-friendship messages remain stored but do not automatically grant access', async t => {
  const app = await appFor(t), a = await account(app), b = await account(app);
  await app.database.query('INSERT INTO messages(id, sender_id, recipient_id, message_id, body) VALUES (1, $1, $2, $3, $4)', [a.clientId, b.clientId, 'legacy-message', 'Old chat']);
  await app.database.query('UPDATE message_clock SET value = 1');
  assert.deepEqual((await request(app, '/messages', { session: b })).data.messages, []);
  assert.deepEqual((await request(app, '/api/conversations', { session: a })).data.conversations, []);
  assert.equal((await app.database.query('SELECT count(*) AS n FROM messages')).rows[0].n, '1');
  await befriend(app, a, b);
  assert.equal((await request(app, `/api/messages?peer=${b.clientId}`, { session: a })).data.messages[0].text, 'Old chat');
});
