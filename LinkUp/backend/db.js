const { Pool } = require('pg');
const fs = require('node:fs/promises');
const path = require('node:path');

function loadEnvironment(filename = path.join(__dirname, '../.env')) {
  try { process.loadEnvFile(filename); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}
async function initializeSchema(database) {
  const sql = await fs.readFile(path.join(__dirname, 'schema.sql'), 'utf8');
  await transaction(database, client => client.query(sql));
}
async function openDatabase({ connectionString = process.env.DATABASE_URL, initialize = true, poolOptions = {} } = {}) {
  if (!connectionString && !(process.env.PGHOST && process.env.PGUSER && process.env.PGDATABASE)) {
    throw new Error('PostgreSQL configuration is missing. Copy .env.example to .env and configure PGHOST/PGUSER/PGDATABASE/PGPASSWORD or DATABASE_URL.');
  }
  const pool = new Pool({ connectionString, max: 10, connectionTimeoutMillis: 5000,
    idleTimeoutMillis: 30000, statement_timeout: 10000, ...poolOptions });
  pool.on('error', error => console.error('PostgreSQL pool error:', error.code || 'connection failed'));
  try {
    await pool.query('SELECT 1');
    if (initialize) await initializeSchema(pool);
    return pool;
  } catch (error) {
    await pool.end();
    if (error.code === 'ECONNREFUSED') {
      const target = new (require('pg').Client)(pool.options).connectionParameters;
      const failure = new Error(`PostgreSQL is not accepting connections at ${target.host}:${target.port}. Start PostgreSQL and check PGHOST/PGPORT (or DATABASE_URL).`);
      failure.code = 'DATABASE_UNAVAILABLE';
      throw failure;
    }
    throw error;
  }
}
async function transaction(database, work) {
  const client = await database.connect();
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally { client.release(); }
}
module.exports = { openDatabase, initializeSchema, transaction, loadEnvironment };
