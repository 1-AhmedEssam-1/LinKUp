// reliability/retry.js
// Retries a message send when no valid application ACK arrives.
// The SAME messageId and payload are reused on every attempt so that the
// server (Student 2) can deduplicate. This is NOT an offline outbox, does not
// persist anything, and does not claim exactly-once delivery.
// Browser-compatible: no Node-specific imports.

// Only these error codes are retried; everything else fails immediately.
const TRANSIENT_CODES = new Set(["TIMEOUT", "NETWORK_ERROR", "DISCONNECTED"]);

function createError(code, message, cause) {
  const err = new Error(message);
  err.code = code;
  if (cause !== undefined) err.cause = cause;
  return err;
}

// Make sure whatever was thrown is an Error object.
function toError(value) {
  if (value instanceof Error) return value;
  return createError("UNKNOWN_ERROR", String(value), value);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// One attempt with its own AbortController and timeout.
// The timer is always cleared, and a late outcome from an expired
// attempt is ignored (it cannot settle the promise a second time).
function attemptSend(message, send, timeoutMs) {
  return new Promise((resolve, reject) => {
    const controller = new AbortController();
    let settled = false;

    const settle = (fn) => {
      if (settled) return; // ignore late results from this attempt
      settled = true;
      clearTimeout(timer);
      fn();
    };

    const timer = setTimeout(() => {
      // Reject first, then abort, so the abort-triggered rejection is ignored.
      settle(() =>
        reject(createError("TIMEOUT", `No ACK within ${timeoutMs} ms`))
      );
      controller.abort(); // cancels local waiting only, not a server commit
    }, timeoutMs);

    let sending;
    try {
      sending = Promise.resolve(send(message, { signal: controller.signal }));
    } catch (err) {
      settle(() => reject(toError(err))); // send() threw synchronously
      return;
    }
    sending.then(
      (ack) => settle(() => resolve(ack)),
      (err) => settle(() => reject(toError(err)))
    );
  });
}

export async function sendWithRetry(
  message,
  {
    send,
    timeoutMs = 5000,
    maxRetries = 3,
    retryDelayMs = 1000,
    onStatus = () => {},
  } = {}
) {
  // ---- Validation (programming errors, nothing is sent) ----
  if (
    !message ||
    typeof message.messageId !== "string" ||
    message.messageId.length === 0
  ) {
    throw createError(
      "INVALID_MESSAGE",
      "message.messageId must be a nonempty string"
    );
  }
  if (typeof send !== "function") {
    throw new TypeError("send must be a function");
  }
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new TypeError("timeoutMs must be a positive number");
  }
  if (!Number.isInteger(maxRetries) || maxRetries < 0) {
    throw new TypeError("maxRetries must be a non-negative integer");
  }
  if (!Number.isFinite(retryDelayMs) || retryDelayMs < 0) {
    throw new TypeError("retryDelayMs must be a non-negative number");
  }

  const { messageId } = message;
  const maxAttempts = maxRetries + 1; // 1 original + maxRetries retries

  // A throwing UI callback must never break the send logic.
  const report = (status, attempt, extra = {}) => {
    try {
      onStatus({ messageId, status, attempt, ...extra });
    } catch (err) {
      console.error("onStatus handler threw:", err);
    }
  };

  report("pending", 1);

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (attempt > 1) {
      report("retrying", attempt);
      await sleep(retryDelayMs);
    }

    try {
      const ack = await attemptSend(message, send, timeoutMs);

      // Accept only an ACK for this exact message with status "sent".
      // "sent" means stored by the server, NOT delivered to recipients.
      if (
        !ack ||
        typeof ack !== "object" ||
        ack.messageId !== messageId ||
        ack.status !== "sent"
      ) {
        throw createError(
          "INVALID_ACK",
          `Malformed or mismatched ACK for message ${messageId}`
        );
      }

      report("sent", attempt);
      return ack;
    } catch (rawError) {
      const err = toError(rawError);
      const retryable = TRANSIENT_CODES.has(err.code);

      if (!retryable || attempt === maxAttempts) {
        // Permanent failure or retries exhausted. The caller still owns the
        // original message and may call sendWithRetry again manually.
        report("failed", attempt, { error: err });
        throw err;
      }
      // Otherwise loop: same message, same ID, same payload.
    }
  }
}
