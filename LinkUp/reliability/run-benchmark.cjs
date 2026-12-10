const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { randomUUID } = require('node:crypto');
const { createNetworkServer } = require('../network/server');
const { createTestDatabase } = require('../tests/database-helper.cjs');
const { account, befriend, request } = require('../tests/helpers.cjs');
const { moduleLoader, browserClient, summarize } = require('./benchmark-runtime.cjs');

async function run({ quick = false, output = path.resolve(__dirname, '../docs/benchmarks'), databaseFactory = createTestDatabase,
  databaseLabel = 'PGlite PostgreSQL WASM; pg adapter, single database connection (not native TCP PostgreSQL)' } = {}) {
  const config = { repetitions: quick ? 1 : 3, samples: quick ? 5 : 30, durationMs: quick ? 300 : 2000,
    clientCounts: quick ? [1, 2] : [1, 4, 8], samplesPerClient: quick ? 3 : 20,
    groupSamples: quick ? 3 : 20, groupMembers: 4, payloadBytes: 256, pollIntervalMs: 400 };
  const report = { startedAt: new Date().toISOString(), environment: { node: process.version, platform: process.platform,
    arch: process.arch, cpu: os.cpus()[0]?.model, logicalCpus: os.cpus().length, database: databaseLabel,
    network: 'HTTP/1.1 and WebSocket over TCP loopback; clients and server in the same Node process; no TLS' },
    config, repetitions: [] };
  let database, app;
  try {
    database = await databaseFactory();
    report.environment.postgresVersion = (await database.query('SELECT version() AS version')).rows[0].version;
    app = await createNetworkServer({ database, secureCookies: false, tls: undefined,
      signupLimit: { limit: 1000 }, loginLimit: { limit: 1000 } });
    const address = await app.listen(0, '127.0.0.1'); app.base = `http://127.0.0.1:${address.port}`;
    if (app.protocol !== 'http') throw new Error('Unset TLS_CERT_FILE/TLS_KEY_FILE for this loopback benchmark');
    const users = [];
    const maxClients = Math.max(...config.clientCounts, config.groupMembers);
    for (let i = 0; i <= maxClients; i++) users.push(await account(app, `Bench_${i}`));
    const sink = users.at(-1);
    for (const user of users.slice(0, maxClients)) await befriend(app, user, sink);
    const groupId = randomUUID();
    const created = await request(app, '/api/groups', { method: 'POST', session: users[0], body: {
      groupId, name: 'Isolated benchmark group', members: users.slice(1, config.groupMembers).map(u => u.user.username) } });
    if (created.status !== 201) throw new Error(created.data.error);
    const load = moduleLoader();
    const { measureLatency } = await load('reliability/latency.js');
    const { measureThroughput } = await load('reliability/throughput.js');
    const { runScalability } = await load('reliability/scalability.js');
    const text = 'x'.repeat(config.payloadBytes);
    const message = () => ({ type: 'chat', messageId: randomUUID(), to: sink.clientId, text });
    for (let repetition = 0; repetition < config.repetitions; repetition++) {
      // Alternate order to reduce consistently favoring the second/warm protocol.
      const protocols = repetition % 2 ? ['websocket', 'http'] : ['http', 'websocket'];
      const result = { repetition: repetition + 1, protocolOrder: protocols, private: {}, scalability: {}, group: {} };
      for (const protocol of protocols) {
        console.log(`Run ${repetition + 1}/${config.repetitions}: ${protocol} private metrics`);
        const receiver = await browserClient(app.base, protocol, sink);
        const client = await browserClient(app.base, protocol, users[0]);
        try {
          for (let i = 0; i < 5; i++) await client.send(message()); // excluded warmup
          result.private[protocol] = {
            latency: await measureLatency({ send: client.send, createMessage: message, samples: config.samples }),
            throughput: await measureThroughput({ send: client.send, createMessage: message, durationMs: config.durationMs }),
          };
        } finally { await client.disconnect(); await receiver.disconnect(); }
        console.log(`Run ${repetition + 1}: ${protocol} scalability`);
        const target = await browserClient(app.base, protocol, sink);
        try {
          result.scalability[protocol] = await runScalability({ protocol, clientCounts: config.clientCounts,
            samplesPerClient: config.samplesPerClient, createMessage: message,
            createClient: (_protocol, i) => browserClient(app.base, protocol, users[i]) });
        } finally { await target.disconnect(); }
        console.log(`Run ${repetition + 1}: ${protocol} group fan-out`);
        result.group[protocol] = await groupComparison({ app, protocol, users: users.slice(0, config.groupMembers), groupId,
          text, samples: config.groupSamples });
      }
      report.repetitions.push(result);
    }
    report.completedAt = new Date().toISOString();
    report.totalFailures = report.repetitions.reduce((sum, r) => sum + ['http', 'websocket'].reduce((n, p) => n +
      r.private[p].latency.failed + r.private[p].throughput.failed + r.scalability[p].reduce((n, s) => n + s.failed, 0) +
      r.group[p].failedMessages + r.group[p].missingDeliveries + r.group[p].duplicateDeliveries, 0), 0);
    await fs.mkdir(output, { recursive: true });
    await fs.writeFile(path.join(output, 'results.json'), JSON.stringify(report, null, 2) + '\n');
    await fs.writeFile(path.join(output, 'RESULTS.md'), markdown(report));
    console.log(`Results saved to ${output}; failures/anomalies: ${report.totalFailures}`);
    return report;
  } finally { await app?.close(); await database?.end(); }
}

async function groupComparison({ app, protocol, users, groupId, text, samples }) {
  const clients = [], pending = new Map(), delivery = [], allRecipients = [], acks = [];
  let missingDeliveries = 0, failedMessages = 0, duplicateDeliveries = 0;
  // Ignore replay/setup packets. Only currently tracked message IDs are measured.
  function receive(index, packet) {
    if (packet.type !== 'group_chat') return;
    const sample = pending.get(packet.messageId); if (!sample || index === 0) return;
    if (sample.seen.has(index)) { duplicateDeliveries++; return; }
    sample.seen.add(index); sample.times.push(performance.now() - sample.start);
    if (sample.seen.size === users.length - 1) sample.resolve();
  }
  try {
    for (let i = 0; i < users.length; i++) clients.push(await browserClient(app.base, protocol, users[i], packet => receive(i, packet)));
    const phaseStart = performance.now();
    for (let i = 0; i < samples; i++) {
      const messageId = randomUUID();
      let resolve; const complete = new Promise(r => { resolve = r; });
      const sample = { start: performance.now(), times: [], seen: new Set(), resolve }; pending.set(messageId, sample);
      let timer;
      try {
        const ack = await clients[0].sendGroupRaw({ type: 'group_chat', groupId, messageId, text });
        if (ack.messageId !== messageId || ack.status !== 'sent') throw new Error('Invalid group ACK');
        acks.push(performance.now() - sample.start);
        await Promise.race([complete, new Promise(r => { timer = setTimeout(r, 5000); })]);
        if (sample.seen.size === users.length - 1) allRecipients.push(Math.max(...sample.times));
      } catch { failedMessages++; }
      finally {
        clearTimeout(timer); missingDeliveries += users.length - 1 - sample.seen.size;
        delivery.push(...sample.times);
        // Keep IDs until phase end so duplicate callbacks can still be counted.
      }
    }
    const elapsedMs = performance.now() - phaseStart;
    return { samples, members: users.length, expectedDeliveries: samples * (users.length - 1),
      receivedDeliveries: delivery.length, missingDeliveries, duplicateDeliveries, failedMessages,
      ack: summarize(acks), recipientDelivery: summarize(delivery), allRecipients: summarize(allRecipients),
      elapsedMs, completeMessagesPerSecond: allRecipients.length * 1000 / elapsedMs };
  } finally { await Promise.allSettled(clients.map(client => client.disconnect())); }
}
function markdown(report) {
  const f = value => value == null ? 'N/A' : Number(value).toFixed(2);
  const lines = ['# LinkUp measured performance', '', `Started: ${report.startedAt}`, `Completed: ${report.completedAt}`, '',
    `Database: ${report.environment.database}`, `Engine: ${report.environment.postgresVersion}`, '',
    `Node ${report.environment.node}; ${report.environment.platform}/${report.environment.arch}; ${report.environment.cpu}.`,
    report.environment.network, '',
    `Payload: ${report.config.payloadBytes} UTF-8 text bytes (JSON metadata and transport overhead additional). HTTP short polling interval: ${report.config.pollIntervalMs} ms.`, '',
    '## Private chat: latency and throughput', '',
    'ACK RTT runs from immediately before send until matching server-stored ACK. Sequential throughput counts acknowledged unique messages; it is not maximum saturated capacity. Connection setup, account setup and five warmup sends are excluded. Recipient polling remains active.', '',
    '| Run | Protocol | RTT samples | Avg ACK RTT ms | p95 ms | ACKed msg/s | ACKed JSON bytes/s | Failures |',
    '|---|---|---:|---:|---:|---:|---:|---:|'];
  for (const r of report.repetitions) for (const p of r.protocolOrder) {
    const { latency: l, throughput: t } = r.private[p];
    lines.push(`| ${r.repetition} | ${p} | ${l.samples} | ${f(l.averageMs)} | ${f(l.p95Ms)} | ${f(t.messagesPerSecond)} | ${f(t.bytesPerSecond)} | ${l.failed + t.failed} |`);
  }
  lines.push('', '## Scalability', '', 'One concurrent sequential worker per sending account, plus one receiving account. Each worker sends the same number of messages. This measures behavior at tested concurrency, not a maximum supported user count.', '',
    '| Run | Protocol | Senders | ACKed / attempted | Avg ACK RTT ms | p95 ms | Aggregate msg/s | Failures |', '|---|---|---:|---:|---:|---:|---:|---:|');
  for (const r of report.repetitions) for (const p of r.protocolOrder) for (const s of r.scalability[p])
    lines.push(`| ${r.repetition} | ${p} | ${s.clients} | ${s.acknowledged}/${s.attempted} | ${f(s.averageMs)} | ${f(s.p95Ms)} | ${f(s.messagesPerSecond)} | ${s.failed} |`);
  lines.push('', '## Additional functionality: group chat comparison', '',
    'Identical four-member group, one sender and three measured recipients. All participants use the protocol shown. Delivery time starts before sender send and ends at the recipient transport callback; it includes storage and polling delay, but excludes DOM rendering. All-recipient time ends when the final recipient callback arrives. Missing deliveries time out after 5 seconds.', '',
    '| Run | Protocol | Delivered / expected | Avg ACK ms | Avg recipient ms | p95 recipient ms | Avg all-recipient ms | Complete group msg/s | Failed / missing / duplicates |',
    '|---|---|---:|---:|---:|---:|---:|---:|---|');
  for (const r of report.repetitions) for (const p of r.protocolOrder) {
    const g = r.group[p]; lines.push(`| ${r.repetition} | ${p} | ${g.receivedDeliveries}/${g.expectedDeliveries} | ${f(g.ack.averageMs)} | ${f(g.recipientDelivery.averageMs)} | ${f(g.recipientDelivery.p95Ms)} | ${f(g.allRecipients.averageMs)} | ${f(g.completeMessagesPerSecond)} | ${g.failedMessages}/${g.missingDeliveries}/${g.duplicateDeliveries} |`);
  }
  lines.push('', '## Interpretation and limits', '',
    'Compare ACK RTT separately from group recipient delivery. A fast HTTP send ACK does not remove the receiver polling delay. WebSocket pushes can reach recipients without waiting for the next poll.', '',
    'These are loopback measurements on this machine, not Wi-Fi/phone/internet results. Clients and server share an event loop and CPU; database engine, locks, replay backlog and host load affect results. Repetitions alternate protocol order, but the database grows during the run. No artificial packet loss or disconnections were injected. Successful runs do not prove unlimited scalability or universal no-loss guarantees.', '',
    `Total failed attempts/missing deliveries/duplicate callbacks: ${report.totalFailures}. Raw configuration, environment, counts and full precision results are in results.json.`, '');
  return lines.join('\n');
}
if (require.main === module) {
  const quick = process.argv.includes('--quick');
  const nativeIndex = process.argv.indexOf('--pg-bin');
  (async () => {
    const native = nativeIndex >= 0 ? require('./native-benchmark-db.cjs').nativeDatabase(process.argv[nativeIndex + 1]) : null;
    const report = await run({ quick, ...(native || {}), output: path.resolve(__dirname, '../docs/benchmarks', quick ? 'smoke' : native ? 'native' : 'wasm') });
    if (report.totalFailures) process.exitCode = 1;
  })().catch(error => { console.error('Benchmark failed:', error.message); process.exitCode = 1; });
}
module.exports = { run, groupComparison, markdown };
