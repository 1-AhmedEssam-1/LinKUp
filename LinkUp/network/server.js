const http = require('node:http');
const { createStore } = require('./store');
const os = require('node:os');
const { createService } = require('./service');
const { createHttpHandler } = require('./http');
const { setupWebSocket } = require('./websocket');
const { openDatabase, loadEnvironment } = require('../backend/db');
const { createAuth } = require('../backend/auth');

async function createNetworkServer(options = {}) {
  loadEnvironment();
  const database = options.database || await openDatabase({ connectionString: options.connectionString });
  const auth = createAuth(database, options.authOptions);
  const store = options.store || createStore(database, options.authOptions);
  const service = createService(store, options);
  const secureCookies = options.secureCookies ?? (process.env.COOKIE_SECURE === 'true' || process.env.NODE_ENV === 'production');
  const server = http.createServer(createHttpHandler(service, {
    auth, signupLimit: options.signupLimit, loginLimit: options.loginLimit, secureCookies,
  }));
  server.requestTimeout = 15000;
  server.headersTimeout = 10000;
  const sockets = setupWebSocket(server, service, options);
  const metricsTimer = setInterval(() => { service.sample(); sockets.broadcast(service.metrics()); }, options.metricsIntervalMs || 1000);
  let closing;
  const app = {
    server, service, auth, database, wss: sockets.wss,
    async listen(port = 3000, host = '0.0.0.0') {
      try {
        return await new Promise((resolve, reject) => {
          server.once('error', reject);
          server.listen(port, host, () => { server.off('error', reject); resolve(server.address()); });
        });
      } catch (error) { await app.close(); throw error; }
    },
    close() {
      if (closing) return closing;
      closing = (async () => {
        clearInterval(metricsTimer);
        for (const socket of sockets.wss.clients) socket.terminate();
        await new Promise(resolve => sockets.wss.close(resolve));
        if (server.listening) await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
        await auth.idle();
        await store.flush();
        if (!options.database) await database.end();
      })();
      return closing;
    },
  };
  return app;
}
if (require.main === module) {
  (async () => {
    loadEnvironment();
    const port = Number(process.env.PORT || 3000);
    if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('PORT must be 0-65535');
    const app = await createNetworkServer();
    const address = await app.listen(port, process.env.HOST || '0.0.0.0');
    console.log(`Sign in: http://localhost:${address.port}/signin`);
    console.log(`Signup: http://localhost:${address.port}/signup`);
    console.log(`Chat: http://localhost:${address.port}/frontend/pages/messenger.html`);
    console.log(`Network test: http://localhost:${address.port}/network-test`);
    for (const [name, entries] of Object.entries(os.networkInterfaces())) {
      if (/vmware|vethernet|loopback/i.test(name)) continue;
      for (const ip of entries || []) if (ip.family === 'IPv4' && !ip.internal) {
        console.log(`Phone (${name}): http://${ip.address}:${address.port}/signin`);
      }
    }
    console.log('Phones: replace localhost with the laptop Wi-Fi IPv4 address.');
    const stop = () => app.close().catch(error => { console.error('Shutdown failed:', error.code || error.message); process.exitCode = 1; });
    process.once('SIGINT', stop); process.once('SIGTERM', stop);
  })().catch(error => {
    console.error(error.code === 'EADDRINUSE' ? 'Port already in use. Stop the old server or change PORT in .env.'
      : `Cannot start LinkUp: ${error.code || error.message}`);
    process.exitCode = 1;
  });
}
module.exports = { createNetworkServer };
