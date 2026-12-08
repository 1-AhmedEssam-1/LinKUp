const MAX_PAYLOAD_BYTES = 32768;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
function fail(message, status = 400) {
  return Object.assign(new Error(message), { status, code: status === 401 ? 'AUTH_ERROR' : 'INVALID_MESSAGE' });
}
function parsePacket(text) {
  let packet;
  try { packet = JSON.parse(text); } catch { throw fail('Message must be valid JSON'); }
  if (!packet || typeof packet !== 'object' || Array.isArray(packet)) throw fail('Message must be a JSON object');
  if (packet.type !== 'chat') throw fail('Unsupported message type');
  if (typeof packet.to !== 'string' || !UUID.test(packet.to)) throw fail('Recipient must be a user UUID');
  if (typeof packet.messageId !== 'string' || !packet.messageId.trim() || packet.messageId.length > 128 || packet.messageId.includes('\0')) {
    throw fail('messageId must contain 1-128 characters without null characters');
  }
  if (typeof packet.text !== 'string' || !packet.text.trim() || packet.text.length > 4000 || packet.text.includes('\0')) {
    throw fail('Message text must contain 1-4000 characters without null characters');
  }
  return { type: 'chat', messageId: packet.messageId, to: packet.to.toLowerCase(), text: packet.text };
}
function parseCursor(value = '0') {
  if (typeof value !== 'string' || !/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) throw fail('Cursor must be a nonnegative safe integer');
  return Number(value);
}
module.exports = { parsePacket, parseCursor, fail, MAX_PAYLOAD_BYTES, UUID };
