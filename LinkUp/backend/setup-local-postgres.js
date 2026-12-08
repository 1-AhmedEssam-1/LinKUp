// Reuse the existing portable PostgreSQL server without changing Credit Lens.
// Administrator credentials are read locally and never printed or copied.
const fs = require('node:fs/promises');
const path = require('node:path');
const { parseEnv } = require('node:util');
const { randomBytes } = require('node:crypto');
const { Client } = require('pg');
async function main() {
  const sourceRoot = process.argv[2];
  if (!sourceRoot) throw new Error('Supply the existing project root as the first argument');
  const destination = path.resolve(__dirname, '../.env');
  try { await fs.access(destination); throw new Error('LinkUp .env already exists; refusing to overwrite it'); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const admin = parseEnv(await fs.readFile(path.join(sourceRoot, 'backend/storage/admin.env'), 'utf8'));
  if (!admin.PGPASSWORD) throw new Error('Administrator password is not configured in the source project');
  const client = new Client({ host: '127.0.0.1', port: 5433, database: 'postgres', user: 'postgres',
    password: admin.PGPASSWORD, connectionTimeoutMillis: 5000 });
  const password = randomBytes(32).toString('hex');
  try {
    await client.connect();
    const database = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', ['linkup']);
    const role = await client.query('SELECT 1 FROM pg_roles WHERE rolname = $1', ['linkup_app']);
    if (database.rows.length || role.rows.length) throw new Error('linkup database or linkup_app role already exists; refusing to overwrite');
    const quoted = (await client.query('SELECT quote_literal($1) AS password', [password])).rows[0].password;
    await client.query(`CREATE ROLE linkup_app LOGIN PASSWORD ${quoted}`);
    await client.query('CREATE DATABASE linkup OWNER linkup_app');
    const contents = [
      '# LinkUp uses the existing portable PostgreSQL server on port 5433.',
      '# Do not commit this file. Credit Lens credentials are not reused.',
      'PGHOST=127.0.0.1', 'PGPORT=5433', 'PGDATABASE=linkup', 'PGUSER=linkup_app',
      `PGPASSWORD=${password}`, 'HOST=0.0.0.0', 'PORT=3000', 'COOKIE_SECURE=false', '',
    ].join('\n');
    await fs.writeFile(destination, contents, { flag: 'wx', mode: 0o600 });
    console.log('Created separate linkup database and linkup_app login. LinkUp .env saved; credentials not printed.');
  } finally { await client.end().catch(() => {}); }
}
main().catch(error => { console.error('Setup failed:', error.code || error.message); process.exitCode = 1; });
