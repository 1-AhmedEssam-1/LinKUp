const { randomUUID } = require('node:crypto');
const { transaction } = require('./db');
const { createUsers } = require('./users');
function friendError(message, status = 400) { return Object.assign(new Error(message), { status, code: 'FRIEND_REQUEST_ERROR' }); }
function relation(row, me) {
  const other = row.user_low === me ? row.user_high : row.user_low;
  return { id: row.id, status: row.status, from: { id: row.requester_id, username: row.requester_username },
    to: { id: row.requester_id === row.user_low ? row.user_high : row.user_low, username: row.recipient_username },
    peer: { id: other, username: row.requester_id === me ? row.recipient_username : row.requester_username },
    createdAt: new Date(row.created_at).toISOString() };
}
const namedRelations = `SELECT f.*, sender.username AS requester_username, recipient.username AS recipient_username
  FROM friendships f JOIN users sender ON sender.id = f.requester_id
  JOIN users recipient ON recipient.id = CASE WHEN f.requester_id = f.user_low THEN f.user_high ELSE f.user_low END`;
function createFriends(db) {
  const users = createUsers(db);
  return {
    async list(me) {
      const rows = (await db.query(`${namedRelations} WHERE (f.user_low = $1 OR f.user_high = $1)
        AND f.status IN ('pending', 'accepted') ORDER BY f.updated_at DESC`, [me])).rows;
      const result = { friends: [], incoming: [], outgoing: [] };
      for (const row of rows) {
        const request = relation(row, me);
        if (row.status === 'accepted') result.friends.push(request.peer);
        else result[row.requester_id === me ? 'outgoing' : 'incoming'].push(request);
      }
      return result;
    },
    async send(me, input) {
      if (!input || typeof input.username !== 'string' || !input.username.trim() || input.username.length > 128) {
        throw friendError('Enter the username of the person you want to add');
      }
      const target = await users.findByKey(input.username.trim().normalize('NFKC').toLowerCase());
      if (!target) throw friendError('No account has that username', 404);
      if (target.id === me) throw friendError('You cannot send yourself a friend request');
      return transaction(db, async client => {
        const id = randomUUID();
        const inserted = await client.query(`INSERT INTO friendships(id, user_low, user_high, requester_id, status)
          VALUES ($1, LEAST($2::uuid, $3::uuid), GREATEST($2::uuid, $3::uuid), $2, 'pending')
          ON CONFLICT (user_low, user_high) DO NOTHING RETURNING *`, [id, me, target.id]);
        let created = inserted.rows.length > 0;
        if (!created) {
          const row = (await client.query(`SELECT * FROM friendships WHERE user_low = LEAST($1::uuid, $2::uuid)
            AND user_high = GREATEST($1::uuid, $2::uuid) FOR UPDATE`, [me, target.id])).rows[0];
          if (row.status === 'accepted') throw friendError('You are already friends', 409);
          if (row.status === 'pending' && row.requester_id !== me) throw friendError('This person already sent you a request. Accept it in Friend Requests.', 409);
          if (row.status === 'declined') {
            await client.query(`UPDATE friendships SET id = $1, requester_id = $2, status = 'pending',
              created_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE id = $3`, [id, me, row.id]);
            created = true;
          }
        }
        const rows = await client.query(`${namedRelations} WHERE f.user_low = LEAST($1::uuid, $2::uuid)
          AND f.user_high = GREATEST($1::uuid, $2::uuid)`, [me, target.id]);
        return { request: relation(rows.rows[0], me), participants: [me, target.id], created };
      });
    },
    async respond(me, id, action) {
      if (!['accept', 'decline', 'cancel'].includes(action)) throw friendError('Unknown friend request action');
      return transaction(db, async client => {
        const row = (await client.query('SELECT * FROM friendships WHERE id = $1 FOR UPDATE', [id])).rows[0];
        if (!row || ![row.user_low, row.user_high].includes(me)) throw friendError('Friend request not found', 404);
        if (action === 'cancel' ? row.requester_id !== me : row.requester_id === me) {
          throw friendError(action === 'cancel' ? 'Only the sender can cancel this request' : 'Only the recipient can accept or decline this request', 403);
        }
        const next = action === 'accept' ? 'accepted' : 'declined';
        if (row.status !== 'pending' && row.status !== next) throw friendError('This request is no longer pending', 409);
        await client.query('UPDATE friendships SET status = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2', [next, id]);
        const named = (await client.query(`${namedRelations} WHERE f.id = $1`, [id])).rows[0];
        return { request: relation(named, me), participants: [row.user_low, row.user_high] };
      });
    },
  };
}
async function requireFriend(client, me, peer) {
  const result = await client.query(`SELECT 1 FROM friendships WHERE user_low = LEAST($1::uuid, $2::uuid)
    AND user_high = GREATEST($1::uuid, $2::uuid) AND status = 'accepted'`, [me, peer]);
  if (!result.rows.length) throw Object.assign(new Error('You must be friends before you can chat. Send a friend request first.'), { status: 403, code: 'FRIENDSHIP_REQUIRED' });
}
module.exports = { createFriends, requireFriend };
