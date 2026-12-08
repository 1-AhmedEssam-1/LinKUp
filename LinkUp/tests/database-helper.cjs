const { PGlite } = require('@electric-sql/pglite');
const { createPgConfig } = require('@electric-sql/pglite/node-postgres');
const { openDatabase } = require('../backend/db');
// Real pg Pool/query/result code against PostgreSQL's WASM engine. The transport
// adapter replaces TCP only. One connection matches PGlite's single backend.
async function createTestDatabase(dataDir) {
  const engine = new PGlite(dataDir);
  await engine.waitReady;
  let database;
  try {
    database = await openDatabase({
      connectionString: 'postgresql://postgres:dummy@localhost:5432/postgres',
      poolOptions: { ...createPgConfig(engine), max: 1 },
    });
  } catch (error) { await engine.close(); throw error; }
  const end = database.end.bind(database);
  let closing;
  database.end = () => closing ||= (async () => { await end(); await engine.close(); })();
  return database;
}
module.exports = { createTestDatabase };
