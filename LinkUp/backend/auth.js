const { randomBytes, scrypt, timingSafeEqual } = require('node:crypto');
const { promisify } = require('node:util');
const { createUsers, publicUser } = require('./users');
const { createSessions } = require('./sessions');
const { createFriends } = require('./friends');
const deriveKey = promisify(scrypt);
const SCRYPT = Object.freeze({ N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 });
function registrationError(message, status = 400, code = 'INVALID_REGISTRATION') {
  return Object.assign(new Error(message), { status, code });
}
function validateRegistration(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw registrationError('Registration must be a JSON object');
  if (typeof input.username !== 'string') throw registrationError('Username is required');
  const username = input.username.trim().normalize('NFKC');
  if (username.length < 3 || username.length > 30 || !/^[\p{L}\p{N}_.-]+$/u.test(username)) {
    throw registrationError('Username must be 3-30 characters: letters, numbers, underscore, dot or hyphen');
  }
  if (typeof input.password !== 'string' || input.password.length > 256 ||
      Array.from(input.password).length < 15 || Array.from(input.password).length > 128 || input.password.includes('\0')) {
    throw registrationError('Password must contain 15-128 characters without null characters');
  }
  return { username, password: input.password };
}
async function hashPassword(password) {
  const salt = randomBytes(16);
  const key = await deriveKey(password, salt, 64, SCRYPT);
  return ['scrypt', 'v1', SCRYPT.N, SCRYPT.r, SCRYPT.p, salt.toString('hex'), key.toString('hex')].join('$');
}
async function verifyPassword(password, stored) {
  const parts = String(stored).split('$');
  if (parts.length !== 7 || parts[0] !== 'scrypt' || parts[1] !== 'v1' ||
      +parts[2] !== SCRYPT.N || +parts[3] !== SCRYPT.r || +parts[4] !== SCRYPT.p ||
      !/^[a-f0-9]{32}$/.test(parts[5]) || !/^[a-f0-9]{128}$/.test(parts[6])) return false;
  const key = await deriveKey(password, Buffer.from(parts[5], 'hex'), 64, SCRYPT);
  return timingSafeEqual(key, Buffer.from(parts[6], 'hex'));
}
let dummyHash;
function createAuth(db, options = {}) {
  const { maxConcurrentHashes = 2 } = options;
  const users = createUsers(db);
  const sessions = createSessions(db, options);
  let active = 0;
  const waiters = [];
  async function work(operation) {
    if (active >= maxConcurrentHashes) throw registrationError('Authentication is busy; try again shortly', 503, 'SERVER_BUSY');
    active++;
    try { return await operation(); }
    finally { active--; if (!active) for (const resolve of waiters.splice(0)) resolve(); }
  }
  return {
    sessions, users, friends: createFriends(db),
    async register(input) {
      const { username, password } = validateRegistration(input);
      return work(async () => {
        const usernameKey = username.toLowerCase();
        if (await users.findByKey(usernameKey)) throw registrationError('Username is already taken', 409, 'USERNAME_TAKEN');
        const passwordHash = await hashPassword(password);
        return await users.create({ username, usernameKey, passwordHash });
      });
    },
    async login(input) {
      if (!input || typeof input.username !== 'string' || typeof input.password !== 'string' ||
          !input.username.trim() || input.username.length > 256 || !input.password || input.password.length > 256) {
        throw registrationError('Username and password are required', 400, 'INVALID_LOGIN');
      }
      return work(async () => {
        const row = await users.findByKey(input.username.trim().normalize('NFKC').toLowerCase());
        // Unknown users still perform a password derivation; public errors are identical.
        if (!dummyHash) dummyHash = hashPassword('dummy account hash, never a real password');
        const valid = await verifyPassword(input.password, row?.password_hash || await dummyHash);
        if (!row || !valid) throw registrationError('Invalid username or password', 401, 'INVALID_CREDENTIALS');
        return await sessions.create(publicUser(row));
      });
    },
    idle() { return active ? new Promise(resolve => waiters.push(resolve)) : Promise.resolve(); },
  };
}
module.exports = { validateRegistration, hashPassword, verifyPassword, createAuth, SCRYPT };
