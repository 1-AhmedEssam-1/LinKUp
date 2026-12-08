// Per-server registry; HTTP activity expires after eight seconds without a poll.
function createConnections({ httpLeaseMs = 8000 } = {}) {
  const sockets = new Map();
  const httpClients = new Map();
  return {
    add(clientId, socket) { sockets.set(socket, clientId); },
    remove(socket) { sockets.delete(socket); },
    touch(clientId) { httpClients.set(clientId, Date.now()); },
    disconnectHttp(clientId) { httpClients.delete(clientId); },
    forClient(clientId) { return [...sockets].filter(([, id]) => id === clientId).map(([socket]) => socket); },
    metrics() {
      const now = Date.now();
      for (const [id, time] of httpClients) if (now - time >= httpLeaseMs) httpClients.delete(id);
      return { activeConnections: sockets.size + httpClients.size,
        webSocketConnections: sockets.size, httpPollingClients: httpClients.size };
    },
  };
}
module.exports = { createConnections };
