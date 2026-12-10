import { createState, networkError } from '/browser-common.js';

export function connectToServer(callbacks = {}) {
  const state = createState(callbacks);
  const url = new URL('/ws', window.location.href);
  url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const pending = new Map();
  let socket, retryTimer, watchdog, connecting;
  let stopped = false, connected = false, authFailed = false, lastReceived = 0;
  function connect() {
    if (connected) return Promise.resolve();
    if (connecting) return connecting;
    if (stopped || authFailed) return Promise.reject(networkError('AUTH_ERROR', 'Connection stopped'));
    clearTimeout(retryTimer);
    connecting = new Promise((resolve, reject) => {
      socket = new WebSocket(url);
      const current = socket;
      const timeout = setTimeout(() => current.close(), 6000);
      let welcomed = false;
      current.addEventListener('open', () => {
        current.send(JSON.stringify({ type: 'resume', after: state.after }));
      });
      current.addEventListener('message', event => {
        if (current !== socket || stopped) return;
        lastReceived = Date.now();
        try {
          const packet = JSON.parse(event.data);
          if (packet.type === 'welcome') {
            clearTimeout(timeout);
            state.save({ clientId: packet.clientId, user: packet.user });
            connected = welcomed = true;
            state.notify('onOpen');
            resolve();
          }
          if (packet.type === 'ack' || packet.type === 'error') {
            const waiting = pending.get(packet.messageId);
            if (waiting) {
              waiting.finish(packet.type === 'ack' ? null : networkError(packet.code, packet.message), packet);
            }
            if (packet.code === 'AUTH_ERROR') {
              authFailed = true;
              state.notify('onError', networkError('AUTH_ERROR', packet.message));
            }
          }
          state.packet(packet);
        } catch (error) { state.notify('onError', error); current.close(); }
      });
      current.addEventListener('error', () => state.notify('onError', networkError('NETWORK_ERROR', 'WebSocket connection failed')));
      current.addEventListener('close', event => {
        clearTimeout(timeout);
        if (current !== socket) return;
        connected = false;
        if (event.code === 1008) {
          authFailed = true;
          state.notify('onError', networkError('AUTH_ERROR', 'Session ended; sign in again'));
        }
        for (const waiting of [...pending.values()]) waiting.finish(networkError('DISCONNECTED', 'Connection closed before ACK'));
        if (!welcomed) reject(networkError(authFailed ? 'AUTH_ERROR' : 'DISCONNECTED', 'Connection closed'));
        state.notify('onClose');
        if (!stopped && !authFailed) retryTimer = setTimeout(() => connect().catch(() => {}), 1000);
      });
    }).finally(() => { connecting = null; });
    return connecting;
  }
  function send(message, { signal } = {}) {
    if (!connected) return Promise.reject(networkError('DISCONNECTED', 'Not connected'));
    if (!message?.messageId) return Promise.reject(networkError('INVALID_MESSAGE', 'messageId required'));
    if (pending.has(message.messageId)) return Promise.reject(networkError('INVALID_MESSAGE', 'Message already in flight'));
    return new Promise((resolve, reject) => {
      const abort = () => finish(networkError('TIMEOUT', 'Send cancelled'));
      const timer = setTimeout(abort, 4500);
      function finish(error, ack) {
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
        pending.delete(message.messageId);
        if (error) reject(error); else resolve(ack);
      }
      pending.set(message.messageId, { finish });
      signal?.addEventListener('abort', abort, { once: true });
      if (signal?.aborted) { abort(); return; }
      try { socket.send(JSON.stringify(message)); } catch (error) { finish(networkError('NETWORK_ERROR', error.message)); }
    });
  }
  // Incoming metrics provide an application-level watchdog in addition to server ping/pong.
  watchdog = setInterval(() => {
    if (connected && Date.now() - lastReceived > 10000) socket.close();
  }, 2000);
  connect().catch(error => state.notify('onError', error));
  return {
    connect, send, sendGroupRaw: send,
    isConnected: () => connected,
    onMessage: state.onMessage,
    sendChat: (to, text, messageId) => state.sendChat(send, to, text, messageId),
    sendGroup: (groupId, text, messageId) => state.sendGroup(send, groupId, text, messageId),
    disconnect() {
      stopped = true;
      clearTimeout(retryTimer);
      clearInterval(watchdog);
      socket?.close();
    },
  };
}
