const fs = require('node:fs/promises');
const path = require('node:path');
const net = require('node:net');
const { spawn } = require('node:child_process');
const { openDatabase } = require('../backend/db');
// pg_ctl can leave inherited pipe handles open in its Windows server child.
// Wait for pg_ctl's exit, not the close of every descendant's pipe handle.
function execute(file, args, options) {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { ...options, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    child.stdout.on('data', chunk => { output += chunk; });
    child.stderr.on('data', chunk => { output += chunk; });
    child.once('error', reject);
    child.once('exit', code => {
      child.stdout.destroy(); child.stderr.destroy();
      if (code === 0) resolve(); else reject(new Error(`${path.basename(file)} failed (${code}): ${output}`));
    });
  });
}
function nativeDatabase(bin) {
  if (!bin) throw new Error('--pg-bin requires the directory containing initdb and pg_ctl');
  const binary = name => path.join(path.resolve(bin), name + (process.platform === 'win32' ? '.exe' : ''));
  return {
    databaseLabel: 'Isolated native PostgreSQL cluster; real pg TCP pool (max 10); temporary data removed after run',
    async databaseFactory() {
      const root = path.resolve(__dirname, '../.benchmark-runtime');
      await fs.mkdir(root, { recursive: true });
      const directory = await fs.mkdtemp(path.join(root, 'run-'));
      const data = path.join(directory, 'data');
      let started = false, pool;
      async function cleanup() {
        await pool?.end();
        if (started) await execute(binary('pg_ctl'), ['stop', '-D', data, '-m', 'fast', '-w'], { windowsHide: true });
        // Only delete the exact generated benchmark directory under this workspace.
        if (path.dirname(directory) !== root || !path.basename(directory).startsWith('run-')) throw new Error('Unsafe benchmark cleanup path');
        await fs.rm(directory, { recursive: true, force: true });
      }
      try {
        await execute(binary('initdb'), ['-D', data, '-U', 'benchmark_admin', '--auth=trust', '--encoding=UTF8', '--locale=C'], { windowsHide: true });
        const port = await new Promise((resolve, reject) => {
          const socket = net.createServer(); socket.on('error', reject);
          socket.listen(0, '127.0.0.1', () => { const p = socket.address().port; socket.close(() => resolve(p)); });
        });
        await execute(binary('pg_ctl'), ['start', '-D', data, '-l', path.join(directory, 'postgres.log'),
          '-o', `-p ${port} -h 127.0.0.1`, '-w'], { windowsHide: true }); started = true;
        pool = await openDatabase({ connectionString: `postgresql://benchmark_admin@127.0.0.1:${port}/postgres` });
        return { query: (...args) => pool.query(...args), connect: (...args) => pool.connect(...args), end: cleanup };
      } catch (error) { await cleanup().catch(() => {}); throw error; }
    },
  };
}
module.exports = { nativeDatabase };
