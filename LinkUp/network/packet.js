const MAX_PAYLOAD_BYTES = 32768;
function fail(message, status = 400) {
  return Object.assign(new Error(message), { status, code: status === 401 ? 'AUTH_ERROR' : 'INVALID_MESSAGE' });
}
function parsePacket(text) {
  let packet;
  try { packet = JSON.parse(text); } catch { throw fail('Message must be valid JSON'); }
  if (!packet || typeof packet !== 'object' || Array.isArray(packet)) throw fail('Message must be a JSON object');
  if (packet.type !== 'chat') throw fail('Unsupported message type');
  for (const field of ['to', 'messageId']) {
    if (typeof packet[field] !== 'string' || !packet[field].trim() || packet[field].length > 128) {
      throw fail(`${field} must contain 1-128 characters`);
    }
  }
  if (typeof packet.text !== 'string' || !packet.text.trim() || packet.text.length > 4000) {
    throw fail('Message text must contain 1-4000 characters');
  }
  return { type: 'chat', messageId: packet.messageId, to: packet.to, text: packet.text };
}
function parseCursor(value = '0') {
  if (typeof value !== 'string' || !/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) {
    throw fail('after must be a nonnegative safe integer');
  }
  return Number(value);
}
module.exports = { parsePacket, parseCursor, fail, MAX_PAYLOAD_BYTES };
