// One-time importer for existing SQLite SIGNUP accounts. It never modifies or
// deletes the source SQLite file. Anonymous JSON chat has no account mapping and
// is retained as an archive rather than silently assigned to registered users.
const path = require('node:path');
const { openDatabase, transaction, loadEnvironment } = require('./db');
async function importSqlite(database, filename) {
  const { DatabaseSync } = require('node:sqlite');
  const source = new DatabaseSync(filename, { readOnly: true });
  let rows;
  try { rows = source.prepare('SELECT id, username, username_key, password_hash, created_at FROM users').all(); }
  finally { source.close(); }
  return transaction(database, async client => {
    let imported = 0;
    for (const row of rows) {
      const result = await client.query(`INSERT INTO users(id, username, username_key, password_hash, created_at)
        VALUES ($1, $2, $3, $4, $5) ON CONFLICT (username_key) DO NOTHING RETURNING id`,
      [row.id, row.username, row.username_key, row.password_hash, row.created_at]);
      imported += result.rows.length;
    }
    return { imported, skipped: rows.length - imported };
  });
}
if (require.main === module) {
  (async () => {
    loadEnvironment(); const database = await openDatabase();
    try { console.log(await importSqlite(database, process.argv[2] || path.join(__dirname, '../data/linkup.sqlite'))); }
    finally { await database.end(); }
  })().catch(error => { console.error('Import failed:', error.code || error.message); process.exitCode = 1; });
}
module.exports = { importSqlite };
