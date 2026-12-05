// reliability/latency.js
// Measures client-to-server application ACK round-trip time (RTT).
// This is NOT one-way recipient delivery time. Do not divide by two.
// Node.js module. Uses the injected send() adapter, never sendWithRetry.

// Sends one message and measures the time until a matching "stored" ACK.
// (A small copy of this helper lives in each measurement file on purpose:
// the spec allows exactly six files, so there is no shared utility module.)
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

  const start = performance.now(); // immediately before send()
  try {
    const ack = await Promise.race([
      send(message, { signal: controller.signal }),
      timeout,
    ]);
    const ms = performance.now() - start; // immediately after the ACK

    if (
      !ack ||
      typeof ack !== "object" ||
      ack.messageId !== message.messageId ||
      ack.status !== "sent"
    ) {
      const err = new Error("Invalid or mismatched ACK");
      err.code = "INVALID_ACK";
      return { ok: false, error: err };
    }
    return { ok: true, ms };
  } catch (error) {
    return { ok: false, error }; // rejected, timed out: counted as failure
  } finally {
    clearTimeout(timer);
  }
}

export async function measureLatency({
  send,
  createMessage,
  samples = 20,
  timeoutMs = 5000,
} = {}) {
  if (typeof send !== "function") {
    throw new TypeError("send must be a function");
  }
  if (typeof createMessage !== "function") {
    throw new TypeError("createMessage must be a function");
  }
  if (!Number.isInteger(samples) || samples <= 0) {
    throw new TypeError("samples must be a positive integer");
  }
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new TypeError("timeoutMs must be a positive finite number");
  }

  const durations = [];
  let failed = 0;

  // Sequential on purpose: one message in flight at a time.
  for (let i = 0; i < samples; i++) {
    const message = createMessage(i); // fresh message with a unique ID
    if (!message || typeof message.messageId !== "string") {
      throw new TypeError("createMessage must return a message with messageId");
    }
    const result = await timedSend(send, message, timeoutMs);
    if (result.ok) durations.push(result.ms);
    else failed++; // no retry of failed benchmark samples
  }

  if (durations.length === 0) {
    return {
      samples,
      succeeded: 0,
      failed,
      averageMs: null,
      minMs: null,
      maxMs: null,
      p95Ms: null,
    };
  }

  // Statistics come from successful samples only.
  const sorted = [...durations].sort((a, b) => a - b);
  const n = sorted.length;
  const sum = sorted.reduce((total, d) => total + d, 0);

  return {
    samples,
    succeeded: n,
    failed,
    averageMs: sum / n,
    minMs: sorted[0],
    maxMs: sorted[n - 1],
    p95Ms: sorted[Math.ceil(0.95 * n) - 1], // nearest-rank p95
  };
}
