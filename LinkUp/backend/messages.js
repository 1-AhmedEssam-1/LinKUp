const { transaction } = require('./db');
const { requireFriend } = require('./friends');
function messageError(message, status = 400, code = 'INVALID_MESSAGE') {
  return Object.assign(new Error(message), { status, code });
}
const namedMessages = `SELECT m.*, sender.username AS sender_username, recipient.username AS recipient_username
  FROM messages m JOIN users sender ON sender.id = m.sender_id JOIN users recipient ON recipient.id = m.recipient_id`;
const allowed = `EXISTS (SELECT 1 FROM friendships f WHERE f.user_low = LEAST(m.sender_id, m.recipient_id)
  AND f.user_high = GREATEST(m.sender_id, m.recipient_id) AND f.status = 'accepted')`;
function packet(row) {
  return { type: 'chat', id: Number(row.id), messageId: row.message_id, from: row.sender_id,
    to: row.recipient_id, fromUsername: row.sender_username, toUsername: row.recipient_username,
    text: row.body, createdAt: new Date(row.created_at).toISOString() };
}
function createMessages(db) {
  return {
    async accept(senderId, incoming) {
      return transaction(db, async client => {
        await client.query('SELECT value FROM message_clock WHERE singleton = 1 FOR UPDATE');
        const recipient = await client.query('SELECT id FROM users WHERE id = $1', [incoming.to]);
        if (!recipient.rows.length) throw messageError('Recipient does not exist', 404);
        // Same authorization path for HTTP and WS; hiding a Send button is not enough.
        await requireFriend(client, senderId, incoming.to);
        const previous = (await client.query(`${namedMessages} WHERE m.sender_id = $1 AND m.message_id = $2`,
          [senderId, incoming.messageId])).rows[0];
        if (previous) {
          if (previous.recipient_id !== incoming.to || previous.body !== incoming.text) throw messageError('messageId already used for different content', 409);
          return { message: packet(previous), duplicate: true };
        }
        const counter = await client.query('UPDATE message_clock SET value = value + 1 WHERE singleton = 1 RETURNING value');
        await client.query(`INSERT INTO messages(id, sender_id, recipient_id, message_id, body)
          VALUES ($1, $2, $3, $4, $5)`, [counter.rows[0].value, senderId, incoming.to, incoming.messageId, incoming.text]);
        const result = await client.query(`${namedMessages} WHERE m.id = $1`, [counter.rows[0].value]);
        return { message: packet(result.rows[0]), duplicate: false };
      });
    },
    async inbox(userId, after = 0) {
      const result = await db.query(`${namedMessages} WHERE m.recipient_id = $1 AND m.id > $2 AND ${allowed} ORDER BY m.id LIMIT 200`, [userId, after]);
      return result.rows.map(packet);
    },
    async history(userId, peerId, before = Number.MAX_SAFE_INTEGER) {
      await requireFriend(db, userId, peerId);
      const result = await db.query(`${namedMessages} WHERE m.id < $3 AND
        ((m.sender_id = $1 AND m.recipient_id = $2) OR (m.sender_id = $2 AND m.recipient_id = $1))
        ORDER BY m.id DESC LIMIT 200`, [userId, peerId, before]);
      return result.rows.reverse().map(packet);
    },
    async conversations(userId) {
      const result = await db.query(`WITH related AS (
        SELECT m.*, CASE WHEN sender_id = $1 THEN recipient_id ELSE sender_id END AS peer_id
        FROM messages m WHERE (sender_id = $1 OR recipient_id = $1) AND ${allowed}
      ) SELECT DISTINCT ON (m.peer_id) m.*, u.username AS peer_username,
        sender.username AS sender_username, recipient.username AS recipient_username
        FROM related m JOIN users u ON u.id = m.peer_id
        JOIN users sender ON sender.id = m.sender_id JOIN users recipient ON recipient.id = m.recipient_id
        ORDER BY m.peer_id, m.id DESC LIMIT 200`, [userId]);
      return result.rows.map(row => ({ peer: { id: row.peer_id, username: row.peer_username }, lastMessage: packet(row) }));
    },
  };
}
module.exports = { createMessages, messageError };
