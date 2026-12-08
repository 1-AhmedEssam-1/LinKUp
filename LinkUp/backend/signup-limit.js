// Small in-memory per-IP limiter for the local signup endpoint. No proxy headers
// are trusted. Deployments behind a proxy should configure identity explicitly.
function createSignupLimiter({ limit = 10, windowMs = 10 * 60 * 1000, maxEntries = 2048 } = {}) {
  const attempts = new Map();
  return function allow(address) {
    const now = Date.now();
    for (const [ip, entry] of attempts) if (entry.until <= now) attempts.delete(ip);
    let entry = attempts.get(address);
    if (!entry) {
      if (attempts.size >= maxEntries) return false;
      entry = { count: 0, until: now + windowMs };
      attempts.set(address, entry);
    }
    entry.count++;
    return entry.count <= limit;
  };
}
module.exports = { createSignupLimiter };
