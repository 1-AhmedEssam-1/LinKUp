// reliability/scalability.js
// Measures how ACK latency and throughput behave as more clients send
// concurrently. Uses the same createClient adapter factory as benchmark.js.
// It does NOT measure recipient playback, packet loss or the server's
// active-connection count.

// Sends one message and measures the time until a matching "stored" ACK.
// (Small copy kept in each measurement file: the spec allows exactly six files.)
async function timedSend(send, message, timeoutMs) {
  const controller = new AbortController();
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const err = new Error(`No ACK within ${timeoutMs} ms`);
      err.code = "TIMEOUT";
      reject(err);
      controller.abort(); // cancels local waiting only
    }, timeoutMs);
  });

  const start = performance.now();
  try {
    const ack = await Promise.race([
      send(message, { signal: controller.signal }),
      timeout,
    ]);
    const ms = performance.now() - start;
    if (
      !ack ||
      typeof ack !== "object" ||
      ack.messageId !== message.messageId ||
      ack.status !== "sent"
    ) {
      return { ok: false };
    }
    return { ok: true, ms };
  } catch {
    return { ok: false }; // rejected or timed out: counted as failure
  } finally {
    clearTimeout(timer);
  }
}

const round = (value) =>
  typeof value === "number" ? Math.round(value * 100) / 100 : value;

export async function runScalability({
  createClient,
  createMessage,
  protocol = "websocket",
  clientCounts = [1, 2, 3, 4],
  samplesPerClient = 20,
  timeoutMs = 5000,
} = {}) {
  if (typeof createClient !== "function") {
    throw new TypeError("createClient must be a function");
  }
  if (typeof createMessage !== "function") {
    throw new TypeError("createMessage must be a function");
  }
  if (protocol !== "http" && protocol !== "websocket") {
    throw new TypeError('protocol must be "http" or "websocket"');
  }
  if (
    !Array.isArray(clientCounts) ||
    clientCounts.length === 0 ||
    !clientCounts.every((n) => Number.isInteger(n) && n > 0)
  ) {
    throw new TypeError("clientCounts must be a non-empty array of positive integers");
  }
  if (!Number.isInteger(samplesPerClient) || samplesPerClient <= 0) {
    throw new TypeError("samplesPerClient must be a positive integer");
  }
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new TypeError("timeoutMs must be a positive finite number");
  }

  // Per-client sequence kept across ALL scenarios so message IDs from
  // the factory never repeat between runs.
  const sequences = new Map();
  const nextSequence = (clientIndex) => {
    const n = sequences.get(clientIndex) ?? 0;
    sequences.set(clientIndex, n + 1);
    return n;
  };

  const results = [];

  for (const count of clientCounts) {
    const clients = [];
    try {
      // ---- Setup: create, then connect ALL clients before measuring ----
      for (let i = 0; i < count; i++) {
        clients.push(await createClient(protocol, i)); // indices 0..count-1
      }
      await Promise.all(
        clients.map(async (client) => {
          if (!client.isConnected()) await client.connect();
        })
      );

      // ---- Measurement: one concurrent worker per client ----
      const durations = []; // every successful RTT, across all clients
      let acknowledged = 0;
      let failed = 0;
      let programmingError = false; // tells other workers to stop

      const worker = async (client, clientIndex) => {
        // Each worker sends sequentially; workers run concurrently.
        for (let s = 0; s < samplesPerClient && !programmingError; s++) {
          let message;
          try {
            message = createMessage(clientIndex, nextSequence(clientIndex));
            if (!message || typeof message.messageId !== "string") {
              throw new TypeError(
                "createMessage must return a message with messageId"
              );
            }
          } catch (err) {
            programmingError = true;
            throw err; // unexpected programming error: stop and report
          }

          const result = await timedSend(client.send, message, timeoutMs);
          if (result.ok) {
            acknowledged++;
            durations.push(result.ms);
          } else {
            failed++; // no retry; continue with remaining samples
          }
        }
      };

      const phaseStart = performance.now();
      await Promise.all(clients.map((client, i) => worker(client, i)));
      const elapsedMs = performance.now() - phaseStart; // whole concurrent phase

      // Average and p95 over ALL successful samples (not per-client p95s).
      let averageMs = null;
      let p95Ms = null;
      if (durations.length > 0) {
        const sorted = [...durations].sort((a, b) => a - b);
        const n = sorted.length;
        averageMs = sorted.reduce((total, d) => total + d, 0) / n;
        p95Ms = sorted[Math.ceil(0.95 * n) - 1];
      }

      results.push({
        clients: count,
        attempted: count * samplesPerClient,
        acknowledged,
        failed,
        averageMs,
        p95Ms,
        messagesPerSecond: acknowledged > 0 ? (acknowledged * 1000) / elapsedMs : 0,
      });
    } finally {
      // Disconnect everything that was created, even after failures.
      // allSettled: one failing disconnect must not block the others.
      const outcomes = await Promise.allSettled(
        clients.map((client) => client.disconnect())
      );
      outcomes.forEach((outcome) => {
        if (outcome.status === "rejected") {
          console.warn("Failed to disconnect a client:", outcome.reason);
        }
      });
    }
  }

  console.table(
    results.map((r) => ({
      clients: r.clients,
      attempted: r.attempted,
      acknowledged: r.acknowledged,
      failed: r.failed,
      "avg RTT (ms)": round(r.averageMs),
      "p95 RTT (ms)": round(r.p95Ms),
      "acked msgs/sec": round(r.messagesPerSecond),
    }))
  );

  return results;
}
