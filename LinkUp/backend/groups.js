const { transaction } = require('./db');
const { UUID, fail } = require('../network/packet');
const { validateAudio, MAX_AUDIO_BYTES, MAX_DURATION_MS } = require('./voice');

const MAX_GROUP_MEMBERS = 100;
const MAX_GROUP_NAME = 80;
const MAX_USERNAME_LENGTH = 128;

const namedGroupMessages = `SELECT m.*, g.name AS group_name, sender.username AS sender_username,
  v.mime_type, v.size_bytes, v.duration_ms, v.sha256
  FROM group_messages m JOIN group_chats g ON g.id = m.group_id
  JOIN users sender ON sender.id = m.sender_id
  LEFT JOIN group_voice_media v ON v.message_row_id = m.id`;

function groupError(message, status = 400, code = 'INVALID_GROUP', members) {
  const error = Object.assign(new Error(message), { status, code });
  if (members) error.members = members;
  return error;
}

function normalizeGroupName(value) {
  if (typeof value !== 'string') throw groupError('Enter a group name', 400, 'INVALID_GROUP_NAME');
  const name = value.trim().normalize('NFKC');
  if (!name || Array.from(name).length > MAX_GROUP_NAME || name.includes('\0')) {
    throw groupError(`Group name must contain 1-${MAX_GROUP_NAME} characters without null characters`, 400, 'INVALID_GROUP_NAME');
  }
  return name;
}

function parseGroupId(value) {
  if (typeof value !== 'string' || !UUID.test(value)) throw groupError('Group ID must be a UUID', 400, 'INVALID_GROUP_ID');
  return value.toLowerCase();
}

function parsePacketGroupId(value) {
  if (typeof value !== 'string' || !UUID.test(value)) throw fail('Group must be a UUID');
  return value.toLowerCase();
}

function validateMessageId(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 128 || value.includes('\0')) {
    throw fail('messageId must contain 1-128 characters without null characters');
  }
  return value;
}

function validateText(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 4000 || value.includes('\0')) {
    throw fail('Message text must contain 1-4000 characters without null characters');
  }
  return value;
}

function groupPacket(row) {
  return {
    type: 'group_chat', id: Number(row.id), messageId: row.message_id, groupId: row.group_id,
    groupName: row.group_name, from: row.sender_id, fromUsername: row.sender_username,
    text: row.body, kind: row.kind || 'text', createdAt: new Date(row.created_at).toISOString(),
    ...(row.kind === 'voice' ? {
      audio: { url: `/api/groups/messages/${row.id}/audio`, mimeType: row.mime_type,
        sizeBytes: row.size_bytes, durationMs: row.duration_ms },
    } : {}),
  };
}

function parseGroupPacket(text) {
  let packet;
  try { packet = JSON.parse(text); } catch { throw fail('Message must be valid JSON'); }
  if (!packet || typeof packet !== 'object' || Array.isArray(packet)) throw fail('Message must be a JSON object');
  if (packet.type !== 'group_chat') throw fail('Unsupported message type');
  return { type: 'group_chat', groupId: parsePacketGroupId(packet.groupId),
    messageId: validateMessageId(packet.messageId), text: validateText(packet.text) };
}

async function readGroupVoiceUpload(request, url) {
  const groupId = url.searchParams.get('groupId');
  const messageId = url.searchParams.get('messageId');
  const duration = url.searchParams.get('durationMs') ?? '0';
  if (!UUID.test(groupId || '')) { request.resume(); throw fail('Group must be a UUID'); }
  if (!messageId || !messageId.trim() || messageId.length > 128 || messageId.includes('\0')) {
    request.resume(); throw fail('A valid messageId is required');
  }
  if (!/^\d+$/.test(duration) || Number(duration) > MAX_DURATION_MS) {
    request.resume(); throw fail('Voice recordings may be at most two minutes');
  }
  if (Number(request.headers['content-length']) > MAX_AUDIO_BYTES) {
    request.resume(); throw fail('Voice recordings must be at most 5 MiB', 413);
  }
  let size = 0; const chunks = [];
  for await (const chunk of request) { size += chunk.length; if (size <= MAX_AUDIO_BYTES) chunks.push(chunk); }
  if (size > MAX_AUDIO_BYTES) throw fail('Voice recordings must be at most 5 MiB', 413);
  return { type: 'group_chat', kind: 'voice', groupId: groupId.toLowerCase(), messageId, text: 'Voice message',
    audio: { ...validateAudio(Buffer.concat(chunks), request.headers['content-type']), durationMs: Number(duration) } };
}

async function requireMember(client, groupId, userId) {
  const membership = await client.query('SELECT 1 FROM group_members WHERE group_id = $1 AND user_id = $2',
    [groupId, userId]);
  if (membership.rows.length) return;
  const group = await client.query('SELECT 1 FROM group_chats WHERE id = $1', [groupId]);
  if (!group.rows.length) throw groupError('Group not found', 404, 'GROUP_NOT_FOUND');
  throw groupError('You are not a member of this group', 403, 'GROUP_MEMBERSHIP_REQUIRED');
}

async function memberIds(client, groupId) {
  return (await client.query('SELECT user_id FROM group_members WHERE group_id = $1 ORDER BY user_id', [groupId]))
    .rows.map(row => row.user_id);
}

async function resolveMembers(client, me, rawMembers) {
  if (!Array.isArray(rawMembers)) throw groupError('Members must be a list of usernames', 400, 'INVALID_GROUP_MEMBERS');
  if (rawMembers.length > MAX_GROUP_MEMBERS * 2) {
    throw groupError(`A group can have at most ${MAX_GROUP_MEMBERS} members`, 400, 'GROUP_MEMBER_LIMIT');
  }
  const errors = [], seen = new Set(), ids = [], usernames = [];
  for (const raw of rawMembers) {
    if (raw === null || raw === undefined) continue;
    if (typeof raw !== 'string') {
      errors.push({ username: String(raw), error: 'Each member must be a username', code: 'INVALID_MEMBER_USERNAME' });
      continue;
    }
    const username = raw.trim().normalize('NFKC');
    if (!username) continue;
    if (username.length > MAX_USERNAME_LENGTH || username.includes('\0')) {
      errors.push({ username, error: 'Usernames must be at most 128 characters without null characters',
        code: 'INVALID_MEMBER_USERNAME' });
      continue;
    }
    const key = username.toLowerCase();
    if (seen.has(key)) {
      errors.push({ username, error: 'That username is already in the member list', code: 'DUPLICATE_MEMBER' });
      continue;
    }
    seen.add(key);
    const target = (await client.query('SELECT id, username FROM users WHERE username_key = $1', [key])).rows[0];
    if (!target) {
      errors.push({ username, error: 'No account has that username', code: 'MEMBER_NOT_FOUND' });
      continue;
    }
    if (target.id === me) {
      errors.push({ username: target.username, error: 'You are already the group owner', code: 'MEMBER_IS_OWNER' });
      continue;
    }
    ids.push(target.id);
    usernames.push(target.username);
  }
  if (errors.length) throw groupError('Some members could not be added', 400, 'INVALID_GROUP_MEMBERS', errors);
  if (!ids.length) throw groupError('Add at least one other member', 400, 'GROUP_NEEDS_MEMBER');
  if (ids.length + 1 > MAX_GROUP_MEMBERS) {
    throw groupError(`A group can have at most ${MAX_GROUP_MEMBERS} members`, 400, 'GROUP_MEMBER_LIMIT');
  }
  return { ids, usernames };
}

async function detailWithClient(client, me, groupId) {
  const group = (await client.query(`SELECT g.*, owner.username AS owner_username
    FROM group_chats g JOIN users owner ON owner.id = g.owner_id WHERE g.id = $1`, [groupId])).rows[0];
  if (!group) throw groupError('Group not found', 404, 'GROUP_NOT_FOUND');
  await requireMember(client, groupId, me);
  const members = (await client.query(`SELECT gm.user_id AS id, u.username, gm.role, gm.joined_at
    FROM group_members gm JOIN users u ON u.id = gm.user_id
    WHERE gm.group_id = $1 ORDER BY (gm.role = 'owner') DESC, u.username_key`, [groupId])).rows;
  return { id: group.id, name: group.name, ownerId: group.owner_id, ownerUsername: group.owner_username,
    createdAt: new Date(group.created_at).toISOString(), memberCount: members.length,
    members: members.map(row => ({ id: row.id, username: row.username, role: row.role,
      joinedAt: new Date(row.joined_at).toISOString() })) };
}

async function sameGroupDetails(client, current, me, name, rawMembers) {
  if (current.owner_id !== me) throw groupError('That group ID is already in use', 409, 'GROUP_ID_CONFLICT');
  const resolved = await resolveMembers(client, me, rawMembers);
  const expected = [me, ...resolved.ids].sort();
  const actual = await memberIds(client, current.id);
  if (current.name !== name || expected.length !== actual.length ||
    expected.some((id, index) => id !== actual[index])) {
    throw groupError('That group ID was already used with different details', 409, 'GROUP_ID_CONFLICT');
  }
  return { group: await detailWithClient(client, me, current.id), participants: actual, created: false };
}

function createGroups(db) {
  return {
    async create(me, input) {
      if (!input || typeof input !== 'object' || Array.isArray(input)) {
        throw groupError('Group details must be a JSON object', 400, 'INVALID_GROUP');
      }
      const groupId = parseGroupId(input.groupId);
      const name = normalizeGroupName(input.name);
      const rawMembers = input.members ?? [];
      if (!Array.isArray(rawMembers)) throw groupError('Members must be a list of usernames', 400, 'INVALID_GROUP_MEMBERS');
      if (rawMembers.length > MAX_GROUP_MEMBERS * 2) {
        throw groupError(`A group can have at most ${MAX_GROUP_MEMBERS} members`, 400, 'GROUP_MEMBER_LIMIT');
      }
      return transaction(db, async client => {
        const existing = (await client.query('SELECT * FROM group_chats WHERE id = $1 FOR UPDATE', [groupId])).rows[0];
        if (existing) return sameGroupDetails(client, existing, me, name, rawMembers);
        const resolved = await resolveMembers(client, me, rawMembers);
        const participants = [me, ...resolved.ids];
        if (participants.length > MAX_GROUP_MEMBERS) {
          throw groupError(`A group can have at most ${MAX_GROUP_MEMBERS} members`, 400, 'GROUP_MEMBER_LIMIT');
        }
        const inserted = await client.query(`INSERT INTO group_chats(id, name, owner_id) VALUES ($1, $2, $3)
          ON CONFLICT (id) DO NOTHING RETURNING *`, [groupId, name, me]);
        if (!inserted.rows.length) {
          const current = (await client.query('SELECT * FROM group_chats WHERE id = $1 FOR UPDATE', [groupId])).rows[0];
          if (!current) throw groupError('Group ID conflict; try again', 409, 'GROUP_ID_CONFLICT');
          return sameGroupDetails(client, current, me, name, rawMembers);
        }
        await client.query(`INSERT INTO group_members(group_id, user_id, role)
          SELECT $1::uuid, member_id, CASE WHEN member_id = $2::uuid THEN 'owner' ELSE 'member' END
          FROM UNNEST($3::uuid[]) AS member_id`, [groupId, me, participants]);
        return { group: await detailWithClient(client, me, groupId), participants, created: true };
      });
    },

    async list(me) {
      const memberships = (await db.query(`SELECT g.id, g.name, g.owner_id, g.created_at,
        (SELECT count(*) FROM group_members gm WHERE gm.group_id = g.id) AS member_count
        FROM group_chats g JOIN group_members mine ON mine.group_id = g.id AND mine.user_id = $1
        ORDER BY g.created_at DESC LIMIT 200`, [me])).rows;
      if (!memberships.length) return [];
      const ids = memberships.map(row => row.id);
      const latest = (await db.query(`${namedGroupMessages}
        WHERE m.group_id = ANY($1::uuid[]) AND m.id IN (
          SELECT max(id) FROM group_messages WHERE group_id = ANY($1::uuid[]) GROUP BY group_id
        )`, [ids])).rows;
      const byGroup = new Map(latest.map(row => [row.group_id, groupPacket(row)]));
      return memberships.map(row => ({ id: row.id, name: row.name, ownerId: row.owner_id,
        createdAt: new Date(row.created_at).toISOString(), memberCount: Number(row.member_count),
        lastMessage: byGroup.get(row.id) || null }))
        .sort((a, b) => (b.lastMessage?.id || 0) - (a.lastMessage?.id || 0) || b.createdAt.localeCompare(a.createdAt));
    },

    async detail(me, groupId) {
      return detailWithClient(db, me, parseGroupId(groupId));
    },

    async lookup(me, username) {
      if (typeof username !== 'string') return { exists: false };
      const normalized = username.trim().normalize('NFKC');
      if (!normalized || normalized.length > MAX_USERNAME_LENGTH || normalized.includes('\0')) return { exists: false };
      const row = (await db.query('SELECT id, username FROM users WHERE username_key = $1',
        [normalized.toLowerCase()])).rows[0];
      return row ? { exists: true, user: { id: row.id, username: row.username } } : { exists: false };
    },

    async accept(me, incoming) {
      if (!incoming || typeof incoming !== 'object' || Array.isArray(incoming)) throw fail('Message must be a JSON object');
      const groupId = parsePacketGroupId(incoming.groupId);
      const messageId = validateMessageId(incoming.messageId);
      const kind = incoming.kind === 'voice' ? 'voice' : 'text';
      let text = 'Voice message';
      let storedAudio;
      if (kind === 'text') {
        text = validateText(incoming.text);
      } else {
        if (!incoming.audio || !Buffer.isBuffer(incoming.audio.bytes)) throw fail('The recording is empty');
        const validated = validateAudio(incoming.audio.bytes, incoming.audio.mimeType);
        if (!Number.isInteger(incoming.audio.durationMs) || incoming.audio.durationMs < 0 ||
          incoming.audio.durationMs > MAX_DURATION_MS) throw fail('Voice recordings may be at most two minutes');
        storedAudio = { ...validated, durationMs: incoming.audio.durationMs };
      }
      return transaction(db, async client => {
        await client.query('SELECT value FROM message_clock WHERE singleton = 1 FOR UPDATE');
        await requireMember(client, groupId, me);
        const previous = (await client.query(`${namedGroupMessages} WHERE m.sender_id = $1 AND m.message_id = $2`,
          [me, messageId])).rows[0];
        if (previous) {
          const sameAudio = kind === 'voice' && previous.sha256 === storedAudio.sha256 &&
            previous.mime_type === storedAudio.mimeType && previous.duration_ms === storedAudio.durationMs;
          if (previous.group_id !== groupId || previous.body !== text || previous.kind !== kind ||
            (kind === 'voice' && !sameAudio)) {
            throw groupError('messageId already used for different content', 409, 'MESSAGE_ID_CONFLICT');
          }
          return { message: groupPacket(previous), duplicate: true, recipients: await memberIds(client, groupId) };
        }
        const counter = await client.query('UPDATE message_clock SET value = value + 1 WHERE singleton = 1 RETURNING value');
        await client.query(`INSERT INTO group_messages(id, group_id, sender_id, message_id, body, kind)
          VALUES ($1, $2, $3, $4, $5, $6)`, [counter.rows[0].value, groupId, me, messageId, text, kind]);
        if (kind === 'voice') {
          await client.query(`INSERT INTO group_voice_media(message_row_id, audio_data, mime_type, size_bytes, duration_ms, sha256)
            VALUES ($1, $2, $3, $4, $5, $6)`, [counter.rows[0].value, storedAudio.bytes, storedAudio.mimeType,
            storedAudio.sizeBytes, storedAudio.durationMs, storedAudio.sha256]);
        }
        const result = await client.query(`${namedGroupMessages} WHERE m.id = $1`, [counter.rows[0].value]);
        return { message: groupPacket(result.rows[0]), duplicate: false, recipients: await memberIds(client, groupId) };
      });
    },

    async inbox(me, after = 0) {
      if (!Number.isSafeInteger(after) || after < 0) throw fail('Cursor must be a nonnegative safe integer');
      const result = await db.query(`${namedGroupMessages}
        WHERE m.id > $2 AND m.sender_id <> $1
          AND EXISTS (SELECT 1 FROM group_members gm WHERE gm.group_id = m.group_id AND gm.user_id = $1)
        ORDER BY m.id LIMIT 200`, [me, after]);
      return result.rows.map(groupPacket);
    },

    async history(me, groupId, before = Number.MAX_SAFE_INTEGER) {
      const id = parseGroupId(groupId);
      if (!Number.isSafeInteger(before) || before < 0) throw fail('Cursor must be a nonnegative safe integer');
      await requireMember(db, id, me);
      const result = await db.query(`${namedGroupMessages}
        WHERE m.group_id = $1 AND m.id < $2 ORDER BY m.id DESC LIMIT 200`, [id, before]);
      return result.rows.reverse().map(groupPacket);
    },

    async audio(me, messageId) {
      if (!Number.isSafeInteger(messageId) || messageId < 1) {
        throw fail('Voice message ID must be a positive safe integer');
      }
      const row = (await db.query(`SELECT m.group_id, v.audio_data, v.mime_type
        FROM group_messages m JOIN group_voice_media v ON v.message_row_id = m.id
        WHERE m.id = $1`, [messageId])).rows[0];
      if (!row) throw groupError('Voice message not found', 404, 'GROUP_MESSAGE_NOT_FOUND');
      await requireMember(db, row.group_id, me);
      return { bytes: Buffer.from(row.audio_data), mimeType: row.mime_type };
    },
  };
}

module.exports = { createGroups, parseGroupPacket, readGroupVoiceUpload, groupError, MAX_GROUP_MEMBERS };
