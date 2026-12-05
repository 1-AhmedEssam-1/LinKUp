// reliability/reconnect.js
// Re-establishes a lost connection with exponential backoff.
// Browser-compatible: no Node-specific imports, no UI, no server imports.
// The networking adapter (Student 1) owns sockets, sessions and tokens;
// this module only decides WHEN to call the injected connect().

// Only these error codes are worth retrying.
const TRANSIENT_CODES = new Set(["TIMEOUT", "NETWORK_ERROR", "DISCONNECTED"]);

export function createReconnectController({
  connect,
  isConnected,
  onStateChange = () => {},
  initialDelayMs = 1000,
  maxDelayMs = 10000,
} = {}) {
  if (typeof connect !== "function") {
    throw new TypeError("connect must be a function");
  }
  if (typeof isConnected !== "function") {
    throw new TypeError("isConnected must be a function");
  }
  if (!Number.isFinite(initialDelayMs) || initialDelayMs < 0) {
    throw new TypeError("initialDelayMs must be a non-negative number");
  }
  if (!Number.isFinite(maxDelayMs) || maxDelayMs < 0) {
    throw new TypeError("maxDelayMs must be a non-negative number");
  }

  let activeLoop = null; // { token, promise } while a reconnect loop runs
  let currentWait = null; // { timer, resolve } while sleeping between attempts

  // A throwing UI callback must never break the reconnect loop.
  const notify = (state) => {
    try {
      onStateChange(state);
    } catch (err) {
      console.error("onStateChange handler threw:", err);
    }
  };

  // Sleep that stop() can interrupt (clears the timer and wakes the loop).
  const wait = (ms) =>
    new Promise((resolve) => {
      const timer = setTimeout(() => {
        currentWait = null;
        resolve();
      }, ms);
      currentWait = { timer, resolve };
    });

  async function runLoop(token) {
    // Backoff is local to one loop, so it resets automatically
    // for the next disconnection.
    let delay = initialDelayMs;
    notify("reconnecting");

    while (!token.cancelled) {
      await wait(delay);
      if (token.cancelled) return; // stop() was called while waiting

      // Someone else (e.g. the adapter) may have reconnected meanwhile.
      if (isConnected()) {
        notify("connected");
        return;
      }

      try {
        await connect();
      } catch (err) {
        if (token.cancelled) return; // stale callback: ignore
        if (err && err.code === "AUTH_ERROR") {
          // Session expired: retrying cannot help. The UI must ask for login.
          notify("auth_required");
          throw err;
        }
        if (!err || !TRANSIENT_CODES.has(err.code)) {
          notify("disconnected");
          throw err;
        }
        delay = Math.min(delay * 2, maxDelayMs); // 1s, 2s, 4s, 8s, 10s, 10s...
        continue;
      }

      if (token.cancelled) return; // connect() finished after stop(): ignore
      if (isConnected()) {
        notify("connected");
        return;
      }
      // connect() resolved but we are not connected: treat as transient.
      delay = Math.min(delay * 2, maxDelayMs);
    }
  }

  // Called on an unexpected disconnect. Never starts two loops at once.
  function start() {
    if (isConnected()) return Promise.resolve();
    if (activeLoop) return activeLoop.promise;

    const token = { cancelled: false };
    const promise = runLoop(token).finally(() => {
      if (activeLoop && activeLoop.token === token) activeLoop = null;
    });
    activeLoop = { token, promise };
    return promise;
  }

  // Called on intentional disconnect/logout. Cancels future attempts.
  // An in-flight connect() may still finish, but its result is ignored.
  // The pending start() promise resolves quietly (it is not an error).
  function stop() {
    if (activeLoop) {
      activeLoop.token.cancelled = true;
      activeLoop = null;
    }
    if (currentWait) {
      clearTimeout(currentWait.timer);
      currentWait.resolve();
      currentWait = null;
    }
  }

  return { start, stop };
}
