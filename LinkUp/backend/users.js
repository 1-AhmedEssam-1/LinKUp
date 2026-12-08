const { randomUUID } = require('node:crypto');
function publicUser(row) {
  return { id: row.id, username: row.username, createdAt: new Date(row.created_at).toISOString() };
}
function createUsers(db) {
  return {
    async findByKey(usernameKey) {
      return (await db.query('SELECT * FROM users WHERE username_key = $1', [usernameKey])).rows[0];
    },
    async create({ username, usernameKey, passwordHash }) {
      try {
        const result = await db.query(
          'INSERT INTO users(id, username, username_key, password_hash) VALUES ($1, $2, $3, $4) RETURNING id, username, created_at',
          [randomUUID(), username, usernameKey, passwordHash]);
        return publicUser(result.rows[0]);
      } catch (error) {
        if (error.code === '23505' && error.constraint === 'users_username_key_key') {
          throw Object.assign(new Error('Username is already taken'), { status: 409, code: 'USERNAME_TAKEN' });
        }
        throw error;
      }
    },
    async list(excludeId) {
      return (await db.query(`SELECT u.id, u.username, u.created_at FROM users u
        JOIN friendships f ON f.user_low = LEAST($1::uuid, u.id) AND f.user_high = GREATEST($1::uuid, u.id)
        WHERE u.id <> $1 AND f.status = 'accepted' ORDER BY u.username_key LIMIT 200`, [excludeId])).rows.map(publicUser);
    },
  };
}
module.exports = { createUsers, publicUser };
