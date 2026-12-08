const { randomBytes, randomUUID, createHash } = require('node:crypto');
const { publicUser } = require('./users');
function authError() {
  return Object.assign(new Error('Sign in required or session expired'), { status: 401, code: 'AUTH_ERROR' });
}
const digest = token => createHash('sha256').update(token).digest('hex');
function createSessions(db, { sessionTtlMs = 7 * 24 * 60 * 60 * 1000 } = {}) {
  if (!Number.isSafeInteger(sessionTtlMs) || sessionTtlMs <= 0) throw new Error('Invalid session lifetime');
  return {
    async create(user) {
      const token = randomBytes(32).toString('hex');
      const sessionId = randomUUID();
      const expiresAt = new Date(Date.now() + sessionTtlMs).toISOString();
      await db.query('INSERT INTO sessions(id, user_id, token_hash, expires_at) VALUES ($1, $2, $3, $4)',
        [sessionId, user.id, digest(token), expiresAt]);
      return { token, clientId: user.id, user, sessionId, expiresAt };
    },
    async authenticate(token) {
      if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) throw authError();
      const result = await db.query(`SELECT u.id, u.username, u.created_at, s.id AS session_id, s.expires_at
        FROM sessions s JOIN users u ON u.id = s.user_id
        WHERE s.token_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > CURRENT_TIMESTAMP`, [digest(token)]);
      const row = result.rows[0];
      if (!row) throw authError();
      return { clientId: row.id, user: publicUser(row), sessionId: row.session_id,
        expiresAt: new Date(row.expires_at).toISOString() };
    },
    async revoke(token) {
      if (typeof token === 'string' && /^[a-f0-9]{64}$/.test(token)) {
        await db.query('UPDATE sessions SET revoked_at = CURRENT_TIMESTAMP WHERE token_hash = $1 AND revoked_at IS NULL', [digest(token)]);
      }
    },
  };
}
module.exports = { createSessions, authError };
