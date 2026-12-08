const http = require('node:http');
const path = require('node:path');
const { createStore } = require('./store');
const { createService } = require('./service');
const { createHttpHandler } = require('./http');
const { setupWebSocket } = require('./websocket');

async function createNetworkServer(options = {}) {
  const store = options.store || await createStore({ file: options.dataFile === undefined
    ? path.join(__dirname, '../data/network-demo.json') : options.dataFile });
  const service = createService(store, options);
  const server = http.createServer(createHttpHandler(service));
  server.requestTimeout = 15000;
  server.headersTimeout = 10000;
  const sockets = setupWebSocket(server, service, options);
  const metricsTimer = setInterval(() => {
    service.sample();
    sockets.broadcast(service.metrics());
  }, options.metricsIntervalMs || 1000);
  return {
    server, service, wss: sockets.wss,
    listen(port = 3000, host = '0.0.0.0') {
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => { server.off('error', reject); resolve(server.address()); });
      });
    },
    async close() {
      clearInterval(metricsTimer);
      for (const socket of sockets.wss.clients) socket.terminate();
      await new Promise(resolve => sockets.wss.close(resolve));
      if (server.listening) {
        await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
      }
      await store.flush();
    },
  };
}
if (require.main === module) {
  (async () => {
    const port = Number(process.env.PORT || 3000);
    if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('PORT must be 0-65535');
    const app = await createNetworkServer();
    const address = await app.listen(port, process.env.HOST || '0.0.0.0');
    console.log(`LinkUp: http://localhost:${address.port}/network-test`);
    console.log(`Metrics: http://localhost:${address.port}/metrics`);
    console.log('Phones: replace localhost with the laptop Wi-Fi IPv4 address.');
    let closing = false;
    const stop = async () => { if (closing) return; closing = true; await app.close(); };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
  })().catch(error => { console.error('Cannot start LinkUp:', error.message); process.exitCode = 1; });
}
module.exports = { createNetworkServer };
