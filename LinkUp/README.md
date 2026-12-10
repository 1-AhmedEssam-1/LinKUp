# LinkUp

A Node.js chat project with PostgreSQL accounts, login sessions, private message history and group chat. WebSocket and HTTP short polling share one backend and can communicate with each other.

## Start locally

Requires Node.js 24, dependencies from package.json, and a running PostgreSQL server. PostgreSQL is NOT bundled into the production app. The test-only PGlite dependency is an embedded PostgreSQL engine for automated verification.

1. From LinkUp, run `npm install` if dependencies are missing.
2. Copy `.env.example` to `.env` and replace `PGPASSWORD` with a strong local password. Keep `.env` private.
3. If Docker Desktop is installed and running, run `docker compose up -d --wait`. This creates PostgreSQL 17 with a persistent named volume. Alternatively install PostgreSQL locally, create a `linkup` database and role, and set the PG* values to match. The supplied Docker port is bound only to localhost.
4. Run `node network/server.js`.
5. Open http://localhost:3000/signup, register, then sign in. Successful login opens the real messenger at http://localhost:3000/frontend/pages/messenger.html.

PowerShell:

```powershell
cd E:\GUC\Guc5\Net\project\LinkUp
Copy-Item .env.example .env
# Edit .env before starting PostgreSQL.
docker compose up -d --wait
node network/server.js
```

If .env already exists, edit it instead of overwriting it. A native PostgreSQL setup is equally valid; Docker is optional. Installation guidance: [Windows PostgreSQL downloads](https://www.postgresql.org/download/windows/). You must configure a database before the production server can start. Startup creates the tables idempotently; it does not create the PostgreSQL database or role. Changing the Docker password after a volume has been initialized does not change the database role's existing password.

For hosted PostgreSQL, use `DATABASE_URL` in .env and retain the provider's certificate verification settings. Do not disable TLS certificate verification. `DATABASE_URL` takes priority over PG* settings.

The default port is 3000. Stop an old server with Ctrl+C or change PORT in .env. Port conflicts now reject cleanly instead of crashing on an unhandled WebSocket error. For phone access, join the same Wi-Fi and use the laptop's IPv4 address from ipconfig. A firewall rule for Node.js on a trusted private network may be needed; some hotspots isolate devices.

## Sign in and chat

- Signup validates names, salts/hashes passwords with scrypt, and inserts a PostgreSQL user.
- Login verifies the hash and sets an expiring HttpOnly, SameSite=Strict cookie. The default lifetime is seven days. Only the token hash is stored in PostgreSQL; browser JavaScript does not store a token.
- Press + or Friend Requests, enter the other person's username and send a request. They must Accept before either person can message. Chats lists accepted friends only; search filters those friends. The page loads the latest 200 messages per conversation and “Load earlier messages” fetches older pages.
- The messenger uses WebSocket by default. Add `?protocol=http` to its URL to test HTTP polling; clients using different transports can chat. The separate `/network-test` harness also retains its protocol selector.
- The same account on another phone sees its history after signing in. User IDs remain stable across reconnects/restarts.
- Sign out revokes the current device session and closes its sockets. Another device's login remains valid.
- /metrics displays live active transports and accepted messages per second, after login.
- Group chat is implemented end to end: create groups with a name and registered usernames (validated inline in the messenger), list/detail groups, and send text or voice over WebSocket, HTTP polling and the existing voice-upload style. The messenger's Groups nav/filter, `+` menu, group creation form, group header/member info and group archive are connected.

Two tabs in one browser profile share cookies and therefore one login. For different users, use separate phones, browser profiles or an incognito context. Switching chat protocols preserves the authenticated account.

The original messenger layout is connected to real profile data, conversation summaries, history, live receiving, server-acknowledged sending and logout. Mock users/messages are removed. Friend requests support send, accept, decline and cancel, with server-side friendship enforcement in both transports. Names travel with message packets and internal IDs are not used as product labels. Mobile back navigation, theme switching, emoji insertion and local archive/unread markers work. The desktop dashboard uses a near-full-width card and a collapsible icon rail toggled by the profile circle; the conversation list and group-creation panel scroll independently. Group chat is fully connected: the `+` menu offers friend requests or group creation, usernames are validated inline before creation, Groups nav/filter and unread badges work, group messages show sender names, and text plus voice are available in both transports. The conversation three-dot menu offers group information (for groups) and Archive/Unarchive for both private chats and groups; archiving the open conversation returns to the list. The Archive tab shows the total unread messages across archived conversations, and archived unreads are excluded from the Chats/Groups nav badges. Archive/read markers are browser-local preferences, not synchronized server read receipts. Drafts and uncertain send IDs remain in memory; failed sends retain text, and unchanged manual retries reuse the message ID to avoid duplicating a committed message.

## PostgreSQL storage

`backend/schema.sql` defines users, sessions, messages, friendships, group chats/members/messages, voice media and a message cursor allocator. Database operations use pg connection pooling, bound parameters and asynchronous queries. Message acceptance is transactional: check authorization, deduplicate sender/messageId, allocate a cursor, insert and commit before ACK. Private messages require an accepted friendship; group messages require current membership. A locked cursor row preserves commit order across private and group messages, preventing polling from skipping an earlier message that commits late. Existing messages are retained but are not exposed in chats/inboxes until the accounts explicitly become friends.

Anonymous POST /clients sessions and JSON-file persistence are retired. No SQLite code is used at runtime except the explicitly invoked legacy importer. Existing SQLite/JSON data files are left intact.

For old SQLite signup accounts, after configuring PostgreSQL:

```powershell
node backend/import-sqlite.js
```

The importer copies users and their existing scrypt hashes from data/linkup.sqlite without modifying the source. Duplicate username keys are skipped, not overwritten. It does not import anonymous JSON chat, because those IDs have no authenticated account mapping. Keep the old files as an archive.

## Tests

```powershell
node --experimental-vm-modules --test tests/backend.test.js tests/network.test.js tests/network-browser.test.js tests/migration.test.js tests/frontend.test.js tests/friends.test.js tests/groups.test.js
```

`npm test` is equivalent when npm is working. If the system npm launcher is missing its files, the installed workspace-local tool can run it with `node .tools/package/bin/npm-cli.js test` (the .tools directory is ignored and not required by the application).

Real messenger tests run in headless Microsoft Edge using Playwright:

```powershell
node node_modules/@playwright/test/cli.js test
```

`npm run test:frontend` is equivalent. The default browser channel is `msedge`; set `PLAYWRIGHT_CHANNEL=chrome` to use installed Chrome. The test contexts and database are isolated from your accounts. These tests exercise actual forms/rendering, two-way private chat, history reload, logout, mobile layout, HTTP offline recovery, unread state, local archive and an uncertain-ACK/manual-retry case. Screenshots are saved under ignored test-results/.

Tests use the real pg pool/query/result code with PostgreSQL 19's WASM engine through PGlite's connection adapter, including file-backed database reopen. This verifies SQL and behavior but does not certify a native PostgreSQL installation, its TCP/TLS/auth configuration, Docker availability, real phone Wi-Fi, or rendered layout. The browser module VM warning is expected.

See [auth guide](docs/SIGNUP.md), [API contract](shared/API_CONTRACT.md), and [network handoff](docs/NETWORK_HANDOFF.md).
For exact phone URLs, friend request steps, and Windows firewall troubleshooting, see [phone testing](docs/PHONE_TEST.md).

## Deployment and remaining project work

Run the isolated performance evaluation with `npm run benchmark`, or use native PostgreSQL with `npm run benchmark -- --pg-bin "C:\Program Files\PostgreSQL\19\bin"`. It records latency, throughput, concurrency scaling and HTTP-versus-WebSocket group delivery. See [benchmark methodology and commands](docs/benchmarks/README.md) and the committed [native results](docs/benchmarks/native/RESULTS.md). Portable WASM and native PostgreSQL results are labelled separately; the native run is the official full result, while the portable WASM run serves as a wiring/smoke check.

The messenger has a Server statistics icon beside the theme button. Its authenticated dialog refreshes once per second while open and visible; closing it stops polling. It displays device/session connections by protocol, unique accepted private/group messages, sampled message rate, duplicate retries avoided, failed storage attempts, average processing time, process RSS memory and server uptime. Counts reset on server restart. Processing time includes storage validation and PostgreSQL work (including failed and duplicate attempts); it is not network RTT or recipient delivery time. The panel does not create a chat connection or generate benchmark messages.

For public deployment, configure HTTPS/WSS and Secure cookies (`COOKIE_SECURE=true`, automatic in NODE_ENV=production), proper secrets, backups, migrations and a shared rate limiter when scaling. Local in-memory authentication throttles are per process and use the direct peer IP, not untrusted proxy headers. A reverse proxy needs an explicit trusted-proxy strategy.

The message cursor lock and in-process WebSocket delivery target the single-server course architecture. Horizontal scaling needs cross-process delivery (for example LISTEN/NOTIFY or a broker) and throughput review; it is not solved just by using PostgreSQL. Clients have no durable offline outgoing outbox. ACK means committed by the server, not read by the recipient. The remaining deliverable is the final design report. Existing reliability modules are preserved; both browser transports use retry.js.
