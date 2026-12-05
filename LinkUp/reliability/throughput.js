// reliability/throughput.js
// Measures acknowledged send rate: how many messages (and JSON bytes)
// the server confirms as stored per second, sending one at a time.
// Node.js module (uses Buffer). Uses the injected send() adapter only.

// Sends one message and reports whether a matching "stored" ACK came back.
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

  try {
    const ack = await Promise.race([
      send(message, { signal: controller.signal }),
      timeout,
    ]);
    if (
      !ack ||
      typeof ack !== "object" ||
      ack.messageId !== message.messageId ||
      ack.status !== "sent"
    ) {
      return { ok: false };
    }
    return { ok: true };
  } catch {
    return { ok: false }; // rejected or timed out: counted as failure
  } finally {
    clearTimeout(timer);
  }
}

export async function measureThroughput({
  send,
  createMessage,
  durationMs = 10000,
  timeoutMs = 5000,
} = {}) {
  if (typeof send !== "function") {
    throw new TypeError("send must be a function");
  }
  if (typeof createMessage !== "function") {
    throw new TypeError("createMessage must be a function");
  }
  if (!Number.isFinite(durationMs) || durationMs <= 0) {
    throw new TypeError("durationMs must be a positive finite number");
  }
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new TypeError("timeoutMs must be a positive finite number");
  }

  let attempted = 0;
  let acknowledged = 0;
  let failed = 0;
  let bytes = 0;

  const start = performance.now();
  const deadline = start + durationMs;

  // Stop STARTING new sends at the deadline; the last one is awaited
  // (or times out), so elapsedMs includes it.
  while (performance.now() < deadline) {
    const message = createMessage(attempted); // fresh message, unique ID
    if (!message || typeof message.messageId !== "string") {
      throw new TypeError("createMessage must return a message with messageId");
    }
    attempted++;

    const result = await timedSend(send, message, timeoutMs);
    if (result.ok) {
      acknowledged++;
      // UTF-8 size of the application JSON (includes encoded audio),
      // counted only after a stored ACK. No TCP/TLS/HTTP/WebSocket overhead.
      bytes += Buffer.byteLength(JSON.stringify(message), "utf8");
    } else {
      failed++; // no retry of failed benchmark samples
      // Yield to the event loop so instant failures don't spin the CPU.
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  }

  const elapsedMs = performance.now() - start;

  return {
    elapsedMs,
    attempted,
    acknowledged,
    failed,
    bytes,
    messagesPerSecond: acknowledged > 0 ? (acknowledged * 1000) / elapsedMs : 0,
    bytesPerSecond: acknowledged > 0 ? (bytes * 1000) / elapsedMs : 0,
  };
}
