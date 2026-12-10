# Network/backend handoff after PostgreSQL migration

The runtime uses PostgreSQL for users, hashed expiring login sessions, messages, history, cursor allocation and retry deduplication. No anonymous POST /clients session creation remains. The legacy SQLite importer is the only optional SQLite code path; it does not run at startup or delete old data.

## Main changes

- Signup and sign-in forms call real APIs; valid login sets an HttpOnly cookie and opens the real messenger. /network-test remains a debug harness.
- Login validates the stored scrypt record using timingSafeEqual. Invalid username/password failures are generic. Logout revokes one session and disconnects its sockets.
- HTTP and WebSocket require a valid session. Client ID is now the actual account UUID.
- Both transports share asynchronous PostgreSQL acceptance and replay; ACK follows commit.
- Transactional message ID allocation prevents later-committing lower IDs being skipped by polling cursors.
- Reconnect keeps stable account identity; history can be retrieved on a second device.
- Offline replay, retries, metric display, closed-socket isolation and HTTP activity expiry remain.
- EADDRINUSE startup failures now close timers/socket server and report a useful error.

## Files

| Area | Files |
| --- | --- |
| SQL/configuration | backend/db.js, schema.sql; .env.example; compose.yaml |
| Accounts | backend/auth.js, users.js, sessions.js, http-session.js, signup-limit.js |
| Chat storage | backend/messages.js; network/store.js facade |
| HTTP/WS | network/server.js, http.js, websocket.js, connections.js, packet.js, service.js |
| Browser transport | network/browser-common.js, client-connection.js, http-client-connection.js |
| Working chat integration | network/test.html, test-page.js, metrics.html |
| Signup/sign-in UI | frontend/pages/homepage.html and js/registration.js |
| Data import | backend/import-sqlite.js |
| Verification | tests/backend.test.js, network.test.js, network-browser.test.js, migration.test.js, friends.test.js, groups.test.js; database-helper.cjs, helpers.cjs |

## Run and verify

Follow README.md to configure .env and start native, hosted or Docker PostgreSQL. The automated tests do not require a native server: they use the actual pg driver and an embedded PostgreSQL WASM engine. A separate committed benchmark also includes a full native PostgreSQL 19 run. Production service configuration/TCP/TLS and public deployment still need verification in the chosen environment.

The test suite covers signup hashing and duplicates, login success/failure, cookie flags, stored token hashing, logout isolation, session expiry, rate/body limits, same-origin checks, private two-way chat, group creation/validation, group WebSocket fan-out, group HTTP polling/history, group voice upload/playback authorization, simultaneous sends, exact special-character preservation, mixed transports, cursor replay, heartbeat/lease cleanup, persistence across database reopen, legacy migration, browser adapters/forms and startup port conflicts. These are behavioral checks, not measured Wi-Fi performance or rendered-layout review.

## Remaining team work

- Group chat is implemented end to end (creation, list/detail, text, voice, history, membership checks and in-process fan-out), and the messenger now has group navigation, inline-validated creation, sender-labelled threads, member information, group voice and local archive.
- The real messenger now uses authenticated profiles, accepted friends, conversation summaries, paginated history and live chat. Friend requests support send/accept/decline/cancel and are enforced by both transports, not just the UI. Message packets carry usernames so internal IDs do not become display names. Search, mobile navigation, theme, local unread/archive preferences, draft preservation and logout are connected. Live read receipts and cross-device archive/read synchronization are not implemented.
- Existing Student 3 modules are preserved. retry.js is used; the benchmark refers to actual HTTP short polling and reports setup/samples/results/explanations, with the native run committed under `docs/benchmarks/native/`.
- Complete the maximum-three-page design report, the final remaining deliverable. Phone flows, both protocols, offline recovery and messenger layouts are already verified.
- PostgreSQL does not itself make this a public WhatsApp-scale service: add public hosting/HTTPS, operational migrations/backups and cross-process delivery before scaling beyond one Node server.
