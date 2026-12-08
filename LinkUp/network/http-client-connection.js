import { createState, requestJson, networkError } from '/browser-common.js';

export function connectThroughHttp(callbacks = {}) {
  const state = createState(callbacks);
  let timer, connecting;
  let stopped = false, connected = false, authFailed = false;
  const headers = () => ({ 'x-session-token': state.session?.token });
  async function pollOnce() {
    const result = await requestJson(`/messages?after=${state.after}`, { headers: headers() });
    if (stopped) return;
    for (const packet of result.messages) state.packet(packet);
    state.packet(result.metrics);
    if (!connected) { connected = true; state.notify('onOpen'); }
  }
  async function loop() {
    if (stopped || authFailed) return;
    try { await pollOnce(); } catch (error) {
      if (stopped) return;
      if (connected) { connected = false; state.notify('onClose'); }
      if (error.code === 'AUTH_ERROR') authFailed = true;
      state.notify('onError', error);
    } finally {
      if (!stopped && !authFailed) timer = setTimeout(loop, 400);
    }
  }
  function connect() {
    if (connected) return Promise.resolve();
    if (connecting) return connecting;
    if (stopped || authFailed) return Promise.reject(networkError('AUTH_ERROR', 'Connection stopped'));
    connecting = (async () => {
      const session = state.session
        ? await requestJson('/session', { headers: headers() })
        : await requestJson('/clients', { method: 'POST' });
      if (stopped) return;
      state.save(session);
      await pollOnce();
      if (stopped) return;
      state.packet({ type: 'welcome', ...session, connectionId: session.clientId });
      clearTimeout(timer);
      timer = setTimeout(loop, 400);
    })().catch(error => {
      if (!stopped) {
        if (error.code === 'AUTH_ERROR') authFailed = true;
        state.notify('onError', error);
        if (!authFailed) timer = setTimeout(() => connect().catch(() => {}), 1000);
      }
      throw error;
    }).finally(() => { connecting = null; });
    return connecting;
  }
  function send(message, { signal } = {}) {
    if (!connected || stopped) return Promise.reject(networkError('DISCONNECTED', 'Not connected'));
    return requestJson('/messages', {
      method: 'POST', headers: { ...headers(), 'Content-Type': 'application/json' },
      body: JSON.stringify(message), signal,
    }, 4500);
  }
  connect().catch(() => {});
  return {
    connect, send,
    isConnected: () => connected,
    onMessage: state.onMessage,
    sendChat: (to, text) => state.sendChat(send, to, text),
    disconnect() {
      stopped = true;
      connected = false;
      clearTimeout(timer);
      if (state.session) fetch('/clients/current', { method: 'DELETE', headers: headers(), keepalive: true }).catch(() => {});
      state.notify('onClose');
    },
  };
}
