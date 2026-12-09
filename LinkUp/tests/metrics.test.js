const test = require('node:test');
const assert = require('node:assert/strict');
const { createService } = require('../network/service');
test('metrics distinguish stored messages, retries and failed storage for private and group sends', async () => {
  let result = { message: { id: 1 }, duplicate: false };
  const accept = async () => { if (result instanceof Error) throw result; return result; };
  const service = createService({ accept, groups: { accept } });
  const session = { clientId: 'test' }, packet = { messageId: 'one' };
  assert.equal(service.metrics().averageProcessingMs, null);
  await service.send(session, packet);
  result = { message: { id: 1 }, duplicate: true }; await service.send(session, packet);
  result = new Error('storage offline'); await assert.rejects(service.send(session, packet));
  result = { message: { id: 2 }, recipients: [], duplicate: false }; await service.sendGroup(session, packet);
  service.sample(); const metrics = service.metrics();
  assert.equal(metrics.acceptedMessages, 2); assert.equal(metrics.duplicateRetries, 1);
  assert.equal(metrics.failedSends, 1); assert.equal(metrics.processingSamples, 4);
  assert.ok(metrics.averageProcessingMs >= 0); assert.ok(metrics.memoryRssMiB > 0);
  assert.equal(metrics.uptimeSeconds, 0);
});
