import { sendWithRetry } from '/reliability/retry.js';
export function networkError(code, message) { return Object.assign(new Error(message), { code }); }
export function createState(callbacks = {}) {
  let session;
  let after = 0;
  const listeners = new Set();
  function notify(name, value) {
    try { callbacks[name]?.(value); } catch (error) { console.error('Network callback failed:', error); }
  }
  return {
    notify,
    get session() { return session; }, get after() { return after; },
    save(value) { session = value; },
    packet(packet) {
      // Private and group messages share the server's global cursor, so both
      // must advance it or HTTP polling/reconnect replay would repeat them.
      if (packet.type === 'chat' || packet.type === 'group_chat') {
        if (packet.id <= after) return;
        callbacks.onPacket?.(packet);
        for (const listener of listeners) listener(packet);
        after = packet.id;
      } else notify('onPacket', packet);
    },
    onMessage(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    sendChat(send, to, text, messageId) {
      if (!messageId) {
        const bytes = crypto.getRandomValues(new Uint8Array(16));
        messageId = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
      }
      return sendWithRetry({ type: 'chat', messageId, to, text }, { send, maxRetries: 5 });
    },
    sendGroup(send, groupId, text, messageId) {
      if (!messageId) {
        const bytes = crypto.getRandomValues(new Uint8Array(16));
        messageId = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
      }
      return sendWithRetry({ type: 'group_chat', messageId, groupId, text }, { send, maxRetries: 5 });
    },
  };
}
export async function requestJson(url, options = {}, timeoutMs = 5000) {
  const controller = new AbortController();
  const external = options.signal;
  const cancel = () => controller.abort();
  external?.addEventListener('abort', cancel, { once: true });
  if (external?.aborted) controller.abort();
  const timer = setTimeout(cancel, timeoutMs);
  try {
    const response = await fetch(url, { credentials: 'same-origin', ...options, signal: controller.signal });
    const result = await response.json();
    if (!response.ok) {
      const error = networkError(result.code || (response.status >= 500 ? 'SERVER_ERROR' : 'INVALID_MESSAGE'), result.error);
      // Preserve structured server details (e.g. per-member group validation errors).
      error.data = result;
      if (result.members) error.members = result.members;
      throw error;
    }
    return result;
  } catch (error) {
    if (error.code) throw error;
    throw networkError(controller.signal.aborted ? 'TIMEOUT' : 'NETWORK_ERROR', error.message);
  } finally { clearTimeout(timer); external?.removeEventListener('abort', cancel); }
}
