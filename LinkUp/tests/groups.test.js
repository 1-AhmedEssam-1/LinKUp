const test = require('node:test');
const assert = require('node:assert/strict');
const { appFor, account, request, welcomed, pause } = require('./helpers.cjs');

function groupPacket(groupId, text = 'Hello group', messageId = crypto.randomUUID()) {
  return { type: 'group_chat', groupId, messageId, text };
}
function wavBytes() {
  const bytes = Buffer.alloc(44);
  bytes.write('RIFF', 0, 'ascii');
  bytes.writeUInt32LE(36, 4);
  bytes.write('WAVE', 8, 'ascii');
  bytes.write('fmt ', 12, 'ascii');
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(8000, 24);
  bytes.writeUInt32LE(16000, 28);
  bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write('data', 36, 'ascii');
  bytes.writeUInt32LE(0, 40);
  return bytes;
}
async function createGroup(app, owner, members, { name = 'Study Group', groupId = crypto.randomUUID() } = {}) {
  const response = await request(app, '/api/groups', { method: 'POST', session: owner, body: { groupId, name, members } });
  return { ...response, groupId };
}

test('group creation validates input, rejects bad usernames atomically and is idempotent', async t => {
  const app = await appFor(t), a = await account(app), b = await account(app);
  const groupId = crypto.randomUUID();
  const created = await createGroup(app, a, [b.user.username], { groupId });
  assert.equal(created.status, 201, created.data.error);
  assert.equal(created.data.created, true);
  assert.equal(created.data.group.id, groupId);
  assert.equal(created.data.group.name, 'Study Group');
  assert.equal(created.data.group.ownerId, a.clientId);
  assert.equal(created.data.group.memberCount, 2);
  assert.deepEqual(created.data.group.members.map(m => [m.username, m.role]).sort(),
    [[a.user.username, 'owner'], [b.user.username, 'member']].sort());

  const retry = await createGroup(app, a, [b.user.username], { groupId });
  assert.equal(retry.status, 200);
  assert.equal(retry.data.created, false);
  assert.equal(retry.data.group.id, groupId);

  const conflict = await createGroup(app, a, [b.user.username], { groupId, name: 'Different name' });
  assert.equal(conflict.status, 409);
  assert.equal(conflict.data.code, 'GROUP_ID_CONFLICT');

  const otherOwner = await createGroup(app, b, [a.user.username], { groupId });
  assert.equal(otherOwner.status, 409);
  assert.equal(otherOwner.data.code, 'GROUP_ID_CONFLICT');

  const unknown = await createGroup(app, a, ['NoSuchUser']);
  assert.equal(unknown.status, 400);
  assert.equal(unknown.data.code, 'INVALID_GROUP_MEMBERS');
  assert.equal(unknown.data.members[0].code, 'MEMBER_NOT_FOUND');

  const duplicate = await createGroup(app, a, [b.user.username, b.user.username]);
  assert.equal(duplicate.status, 400);
  assert.equal(duplicate.data.members[0].code, 'DUPLICATE_MEMBER');

  const owner = await createGroup(app, a, [a.user.username]);
  assert.equal(owner.status, 400);
  assert.equal(owner.data.members[0].code, 'MEMBER_IS_OWNER');

  assert.equal((await createGroup(app, a, [])).data.code, 'GROUP_NEEDS_MEMBER');
  assert.equal((await createGroup(app, a, [b.user.username], { name: 'x'.repeat(81) })).data.code, 'INVALID_GROUP_NAME');
  assert.equal((await request(app, '/api/groups', { method: 'POST', session: a, body: { name: 'No id', members: [b.user.username] } })).data.code, 'INVALID_GROUP_ID');

  const lookup = (await request(app, `/api/groups/member-lookup?username=${encodeURIComponent(b.user.username)}`, { session: a })).data;
  assert.equal(lookup.exists, true); assert.equal(lookup.user.id, b.clientId);
  assert.deepEqual((await request(app, '/api/groups/member-lookup?username=NoSuchUser', { session: a })).data, { exists: false });
  assert.equal((await request(app, '/api/groups/member-lookup')).status, 401);
});

test('any registered username can join; members and only members can list and read the group', async t => {
  const app = await appFor(t), a = await account(app), b = await account(app), c = await account(app), outsider = await account(app);
  const created = await createGroup(app, a, [b.user.username, c.user.username]);
  assert.equal(created.status, 201);
  const groupId = created.data.group.id;

  const listForB = (await request(app, '/api/groups', { session: b })).data.groups;
  assert.equal(listForB.length, 1);
  assert.equal(listForB[0].id, groupId);
  assert.equal(listForB[0].memberCount, 3);
  assert.equal(listForB[0].lastMessage, null);
  assert.deepEqual((await request(app, '/api/groups', { session: outsider })).data.groups, []);

  const detail = (await request(app, `/api/groups/${groupId}`, { session: c })).data.group;
  assert.equal(detail.memberCount, 3);
  assert.equal(detail.ownerUsername, a.user.username);
  assert.equal((await request(app, `/api/groups/${groupId}`, { session: outsider })).status, 403);
  assert.equal((await request(app, `/api/groups/${crypto.randomUUID()}`, { session: a })).status, 404);
  assert.equal((await request(app, `/api/groups/${crypto.randomUUID()}`, { session: outsider })).status, 404);
});

test('WebSocket group sends fan out to every member, deduplicate retries and reject outsiders', async t => {
  const app = await appFor(t), a = await account(app), b = await account(app), outsider = await account(app);
  const socketA = await welcomed(app, a), socketB = await welcomed(app, b), socketC = await welcomed(app, outsider);
  const created = await createGroup(app, a, [b.user.username]);
  const groupId = created.data.group.id;
  await socketB.next('groups_changed');

  const first = groupPacket(groupId, 'First broadcast');
  socketA.send(JSON.stringify(first));
  const deliveredB = await socketB.next('group_chat');
  assert.equal(deliveredB.groupId, groupId);
  assert.equal(deliveredB.groupName, 'Study Group');
  assert.equal(deliveredB.text, first.text);
  assert.equal(deliveredB.from, a.clientId);
  assert.equal(deliveredB.fromUsername, a.user.username);
  assert.equal(typeof deliveredB.id, 'number');
  assert.equal((await socketA.next('group_chat')).text, first.text);
  const ack = await socketA.next('ack');
  assert.equal(ack.status, 'sent'); assert.equal(ack.duplicate, false); assert.equal(ack.groupId, groupId);

  const retry = await createGroup(app, a, [b.user.username], { groupId });
  assert.equal(retry.status, 200); assert.equal(retry.data.created, false);

  socketA.send(JSON.stringify(first));
  const duplicateAck = await socketA.next('ack');
  assert.equal(duplicateAck.duplicate, true);
  assert.equal((await app.database.query('SELECT count(*) AS n FROM group_messages WHERE group_id = $1', [groupId])).rows[0].n, '1');

  socketC.send(JSON.stringify(groupPacket(groupId)));
  const error = await socketC.next('error');
  assert.equal(error.code, 'GROUP_MEMBERSHIP_REQUIRED');
  assert.deepEqual(await app.service.store.inbox(outsider.clientId), []);
  assert.deepEqual((await request(app, '/messages', { session: outsider })).data.messages, []);
});

test('HTTP polling sends group text, exposes history and merges group replay with the private inbox', async t => {
  const app = await appFor(t), a = await account(app), b = await account(app), outsider = await account(app);
  const created = await createGroup(app, a, [b.user.username]);
  const groupId = created.data.group.id;

  const sent = await request(app, `/api/groups/${groupId}/messages`, { method: 'POST', session: a,
    body: { messageId: 'http-group-1', text: 'HTTP group text' } });
  assert.equal(sent.status, 202, sent.data.error);
  assert.equal(sent.data.status, 'sent');

  const inbox = (await request(app, '/messages', { session: b })).data.messages;
  assert.equal(inbox.length, 1);
  assert.equal(inbox[0].type, 'group_chat');
  assert.equal(inbox[0].text, 'HTTP group text');
  assert.deepEqual((await request(app, '/messages', { session: a })).data.messages, []);

  const history = (await request(app, `/api/groups/${groupId}/messages`, { session: b })).data.messages;
  assert.equal(history.length, 1);
  assert.equal(history[0].id, sent.data.id);
  assert.equal((await request(app, `/api/groups/${groupId}/messages`, { session: outsider })).status, 403);
  assert.equal((await request(app, `/api/groups/${groupId}/messages`, { method: 'POST', session: outsider,
    body: { messageId: 'nope', text: 'Not a member' } })).status, 403);

  const list = (await request(app, '/api/groups', { session: b })).data.groups;
  assert.equal(list[0].lastMessage.text, 'HTTP group text');

  const resumed = await welcomed(app, b);
  assert.equal((await resumed.next('group_chat')).text, 'HTTP group text');
});

test('group voice uploads over HTTP, broadcasts to members and enforces audio authorization', async t => {
  const app = await appFor(t), a = await account(app), b = await account(app), outsider = await account(app);
  const socketB = await welcomed(app, b);
  const created = await createGroup(app, a, [b.user.username]);
  const groupId = created.data.group.id;
  await socketB.next('groups_changed');

  const bytes = wavBytes();
  const upload = await request(app, `/api/groups/voice?groupId=${groupId}&messageId=voice-1&durationMs=1200`, {
    method: 'POST', session: a, raw: bytes, headers: { 'Content-Type': 'audio/wav' } });
  assert.equal(upload.status, 202, upload.data.error);
  assert.equal(upload.data.message.kind, 'voice');

  const live = await socketB.next('group_chat');
  assert.equal(live.kind, 'voice');
  assert.equal(live.audio.url, `/api/groups/messages/${upload.data.id}/audio`);
  assert.equal(live.audio.mimeType, 'audio/wav');
  assert.equal(live.audio.durationMs, 1200);

  const audio = await fetch(`${app.base}/api/groups/messages/${upload.data.id}/audio`, { headers: { Cookie: b.cookie } });
  assert.equal(audio.status, 200);
  assert.equal(audio.headers.get('content-type'), 'audio/wav');
  assert.deepEqual(Buffer.from(await audio.arrayBuffer()), bytes);

  const forbidden = await fetch(`${app.base}/api/groups/messages/${upload.data.id}/audio`, { headers: { Cookie: outsider.cookie } });
  assert.equal(forbidden.status, 403);
  assert.equal((await request(app, '/api/groups/messages/999999/audio', { session: b })).status, 404);

  const bad = await request(app, `/api/groups/voice?groupId=${groupId}&messageId=voice-2&durationMs=1200`, {
    method: 'POST', session: a, raw: Buffer.from('not audio'), headers: { 'Content-Type': 'audio/wav' } });
  assert.equal(bad.status, 400);
});

test('creating a group notifies every member over WebSocket', async t => {
  const app = await appFor(t), a = await account(app), b = await account(app), c = await account(app);
  const socketB = await welcomed(app, b), socketC = await welcomed(app, c);
  const created = await createGroup(app, a, [b.user.username, c.user.username]);
  assert.equal(created.status, 201);
  assert.equal((await socketB.next('groups_changed')).type, 'groups_changed');
  assert.equal((await socketC.next('groups_changed')).type, 'groups_changed');
  await pause(50);
});
