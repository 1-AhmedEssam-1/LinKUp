const vm = require('node:vm');
const fs = require('node:fs/promises');
const path = require('node:path');
const { webcrypto } = require('node:crypto');
const { WebSocket } = require('ws');
const root = path.resolve(__dirname, '..');

// Run the existing browser transports unchanged, with Node providing browser APIs.
function moduleLoader(globals = {}) {
  const context = vm.createContext({ console, Buffer, performance, URL, AbortController,
    Uint8Array, crypto: webcrypto, setTimeout, clearTimeout, setInterval, clearInterval, ...globals });
  const modules = new Map();
  async function load(filename) {
    if (modules.has(filename)) return modules.get(filename);
    if (!filename.startsWith(root + path.sep)) throw new Error('Import outside project');
    const module = new vm.SourceTextModule(await fs.readFile(filename, 'utf8'), { context, identifier: filename });
    modules.set(filename, module);
    await module.link((id, parent) => load(id.startsWith('/')
      ? path.join(root, id.startsWith('/reliability/') ? id.slice(1) : 'network/' + id.slice(1))
      : path.resolve(path.dirname(parent.identifier), id)));
    return module;
  }
  return async relative => { const module = await load(path.join(root, relative)); await module.evaluate(); return module.namespace; };
}
async function browserClient(base, protocol, session, onPacket = () => {}) {
  class BrowserSocket extends WebSocket {
    constructor(url) { super(url, { headers: { Cookie: session.cookie, Origin: base } }); }
  }
  const load = moduleLoader({ WebSocket: BrowserSocket, location: new URL(base), window: { location: { href: base } },
    fetch: (url, options = {}) => fetch(new URL(url, base), { ...options, headers: { Cookie: session.cookie, ...options.headers } }) });
  const module = await load(protocol === 'http' ? 'network/http-client-connection.js' : 'network/client-connection.js');
  let failure;
  const client = (protocol === 'http' ? module.connectThroughHttp : module.connectToServer)({ onPacket,
    onError: error => { failure = error; } });
  try {
    const deadline = Date.now() + 10000;
    while (!client.isConnected()) {
      if (failure || Date.now() > deadline) throw failure || new Error('Client connection timed out');
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    return client;
  } catch (error) { client.disconnect(); throw error; }
}
function summarize(values) {
  if (!values.length) return { samples: 0, averageMs: null, p95Ms: null };
  const sorted = [...values].sort((a, b) => a - b);
  return { samples: values.length, averageMs: sorted.reduce((a, b) => a + b, 0) / sorted.length,
    p95Ms: sorted[Math.ceil(sorted.length * .95) - 1] };
}
module.exports = { moduleLoader, browserClient, summarize };
