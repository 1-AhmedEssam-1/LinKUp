const test = require('node:test');
const assert = require('node:assert/strict');
const { moduleLoader, summarize, browserClient } = require('../reliability/benchmark-runtime.cjs');
const { groupComparison } = require('../reliability/run-benchmark.cjs');
const { appFor, account, befriend, request } = require('./helpers.cjs');

test('measurement helpers count invalid ACKs and failures instead of inventing latency', async () => {
  const load = moduleLoader();
  const { measureLatency } = await load('reliability/latency.js');
  let n = 0;
  const result = await measureLatency({ samples: 3, createMessage: i => ({ messageId: String(i) }),
    send: async message => { n++; if (n === 2) throw new Error('offline'); return { messageId: n === 3 ? 'wrong' : message.messageId, status: 'sent' }; } });
  assert.equal(result.succeeded, 1); assert.equal(result.failed, 2); assert.ok(result.averageMs >= 0);
  const failed = await measureLatency({ samples: 1, createMessage: () => ({ messageId: 'fail' }), send: async () => { throw new Error('offline'); } });
  assert.equal(failed.averageMs, null); assert.equal(failed.p95Ms, null);
  assert.deepEqual(summarize([1, 2, 3, 100]), { samples: 4, averageMs: 26.5, p95Ms: 100 });
});
test('both real browser transports benchmark private ACKs and group recipient delivery', async t => {
  const app = await appFor(t), users = [];
  for (let i = 0; i < 4; i++) users.push(await account(app));
  await befriend(app, users[0], users[1]);
  const groupId = crypto.randomUUID();
  const group = await request(app, '/api/groups', { method: 'POST', session: users[0], body: {
    groupId, name: 'Benchmark integration', members: users.slice(1).map(u => u.user.username) } });
  assert.equal(group.status, 201);
  for (const protocol of ['http', 'websocket']) {
    const client = await browserClient(app.base, protocol, users[0]);
    try {
      const ack = await client.send({ type: 'chat', to: users[1].clientId, messageId: crypto.randomUUID(), text: 'benchmark' });
      assert.equal(ack.status, 'sent'); assert.equal(ack.duplicate, false);
    } finally { await client.disconnect(); }
    const result = await groupComparison({ app, protocol, users, groupId, text: 'group benchmark', samples: 2 });
    assert.equal(result.receivedDeliveries, 6); assert.equal(result.missingDeliveries, 0);
    assert.equal(result.failedMessages, 0); assert.equal(result.duplicateDeliveries, 0);
    assert.equal(result.allRecipients.samples, 2); assert.ok(result.completeMessagesPerSecond > 0);
  }
});
