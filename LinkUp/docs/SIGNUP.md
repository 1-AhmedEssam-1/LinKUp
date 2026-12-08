# Signup, sign-in and PostgreSQL guide

## Code flow

Signup: frontend/pages/js/registration.js -> POST /api/auth/register -> backend/auth.js validateRegistration -> scrypt hash -> backend/users.js INSERT -> public user response.

Sign-in: same frontend script -> POST /api/auth/login -> async username lookup -> verifyPassword -> backend/sessions.js -> HttpOnly cookie -> authenticated frontend/pages/messenger.html. The original messenger now fetches the real profile, contacts, summaries and history and uses the network adapters for live messages.

Chat: cookie -> backend/http-session.js -> PostgreSQL sessions/users lookup -> authorized sender identity -> backend/messages.js transaction -> stored message -> ACK and live delivery. WebSocket resumes using the automatically attached cookie; it does not create anonymous users. Every incoming chat is authenticated again; heartbeat also checks session validity. Logout revokes one session and closes its sockets.

## Files to study in order

1. backend/schema.sql: SQL tables and constraints. UUID user/session IDs, TIMESTAMPTZ dates, foreign keys, unique normalized names and sender/message IDs.
2. backend/db.js: pg Pool, environment configuration, async queries and checked-out-client transactions. BEGIN, COMMIT and ROLLBACK must use the same client. Pool connections are released in finally.
3. backend/users.js: $1-style bound parameters, public fields, async lookup and username conflict handling (23505).
4. backend/auth.js: input checks, preserved password text, salted scrypt, timingSafeEqual, await register/login workflows, bounded auth operations and graceful shutdown waiters.
5. backend/sessions.js: random bearer tokens, SHA-256 token hashes, expiration and revocation. Passwords need slow hashing; random high-entropy session tokens can use a fast hash.
6. backend/http-session.js: cookie flags and same-origin checks. No password/token in localStorage or sessionStorage.
7. network/http.js: route dispatch, JSON handling, authentication, rate limiting, safe responses and cookies.
8. frontend/pages/js/registration.js: submit, disable repeated requests, await fetch, show errors and redirect only after valid login.
9. backend/messages.js: commit-before-ACK, cursor ordering, deduplication, private inbox and conversation history.
10. network/websocket.js and browser adapters: stable account identity, reconnect replay, session expiry and logout.

## Registration rules

Username is trimmed and NFKC-normalized; 3-30 UTF-16 code units; Unicode letters/numbers plus underscore/dot/hyphen. A lowercase key enforces ordinary case-insensitive uniqueness (not full visual-confusable detection). Passwords contain 15-128 Unicode code points and are not trimmed/normalized; null characters are rejected. Passwords are never logged, returned or stored in plaintext. Signup is not an automatic login.

Scrypt format: `scrypt$v1$32768$8$3$saltHex$keyHex`. Each account receives a fresh 16-byte salt. Key length is 64 bytes; parameters N=32768,r=8,p=3,maxmem=64 MiB. These parameters follow an option in [OWASP password storage guidance](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html). Unknown users still take a password derivation path and receive the same public login failure as a wrong password.

## Sessions

Login creates a 32-byte random token, stores only its SHA-256 digest, and sets `linkup_session` with HttpOnly, SameSite=Strict, Path=/ and a seven-day lifetime. Secure is enabled by configuration/production mode; use false only for the local HTTP demo. Existing sessions persist in PostgreSQL across normal app/database restarts. Logging out revokes that session rather than all devices. Both transports reject expired/revoked sessions.

The browser does not receive the token in the JSON body. Non-browser clients can capture the login cookie or use its token with Authorization: Bearer (or the compatibility x-session-token header). These are credentials; do not print them or put them in URLs. Cross-origin requests are rejected; no cross-origin frontend is configured.

## API

| Method/path | Result |
| --- | --- |
| POST /api/auth/register | 201 public user, no session |
| POST /api/auth/login | 200 public user/session metadata + HttpOnly cookie |
| GET /api/auth/me | current authenticated user/session |
| POST /api/auth/logout | revoke current session, clear cookie, close sockets |
| GET /api/users | up to 200 accepted friends; no hashes |

Friend requests are implemented in backend/friends.js and the friendships table: send by username, then the recipient accepts or declines. Both HTTP and WS chat acceptance enforce this relationship in the database. See API_CONTRACT.md and PHONE_TEST.md for routes and user steps.

Errors: 400 invalid input, 401 invalid credentials/expired session, 409 username taken, 413 body too large, 415 wrong content type, 429 rate limit, 503 authentication concurrency limit, 500 database/internal failure with a generic public message. Default per-IP limits: 10 signup attempts and 20 login attempts per ten minutes. At most two concurrent authentication operations; passwords are hashed asynchronously. Limiters are local-process demo controls, not distributed production controls.

## Setup and migration

See README.md for .env and Docker/native PostgreSQL setup. Native server installation is still required unless Docker or a hosted service is used. The application does not silently fall back to SQLite or a test database when configuration is missing. Existing SQLite accounts can be imported with `node backend/import-sqlite.js`; this preserves password hashes and leaves source data intact. Anonymous old chat cannot be mapped to accounts automatically.

Tests are described in README.md. PostgreSQL migrations, TCP/TLS connectivity to the installed service, actual phones and final UI still need deployment verification. Groups, password reset, email verification and end-to-end encryption are outside this authentication change.
