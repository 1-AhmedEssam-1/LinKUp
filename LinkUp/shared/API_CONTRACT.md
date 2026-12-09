# LinkUp PostgreSQL API contract

This replaces the earlier anonymous-client/SQLite/JSON demo contract. All production account/session/message storage is PostgreSQL. SQL identifiers and parameters are separate; users' passwords and raw session tokens are never returned in public JSON.

## Account and session API

| Method/path | Input | Result |
| --- | --- | --- |
| POST /api/auth/register | JSON {username,password} | 201 {user:{id,username,createdAt}} |
| POST /api/auth/login | JSON {username,password} | 200 {clientId,user,sessionId,expiresAt}; Set-Cookie linkup_session |
| GET /api/auth/me or /session | authenticated cookie | current public session |
| POST /api/auth/logout | authenticated cookie when available | revoke session, clear cookie, close its sockets; idempotent |
| GET /api/users | authenticated | {users:[accepted friends]}, at most 200 excluding self |
| GET /api/friends | authenticated | {friends,incoming,outgoing}; usernames included |
| POST /api/friends/requests | JSON {username} | 201 new pending request; 200 same existing outgoing request |
| POST /api/friends/requests/:id/accept | recipient session | accept pending request |
| POST /api/friends/requests/:id/decline | recipient session | decline pending request |
| POST /api/friends/requests/:id/cancel | sender session | cancel own pending request |
| GET /api/conversations | authenticated | {conversations:[{peer:{id,username},lastMessage}]}, latest private message per peer, at most 200 |

Login token: 32 random bytes, stored only as SHA-256 in the database. Browser transport: HttpOnly, SameSite=Strict cookie, Secure under HTTPS configuration. Default expiry seven days. Browser JavaScript never persists a token. Non-browser tools may use the token from the login cookie with Authorization: Bearer or x-session-token; these must remain private. JSON contains no token. Signup does not log in automatically. Old POST /clients anonymous creation no longer exists.

Usernames are trimmed/NFKC-normalized and keyed in lowercase. Display names remain 3-30 code units, letters/numbers/underscore/dot/hyphen. Passwords are preserved exactly (15-128 Unicode code points; no null characters) and stored with versioned salted scrypt. Wrong-password and unknown-user errors share one message. Authentication work is bounded and rate limited per source IP.

## HTTP chat

| Method/path | Body/query | Response |
| --- | --- | --- |
| POST /messages | chat packet below | 202 ACK after PostgreSQL commit |
| GET /messages?after=0 | global safe-integer inbox cursor | {messages:[up to 200],metrics} |
| GET /api/messages?peer=UUID&before=CURSOR | authenticated conversation, before defaults to MAX_SAFE_INTEGER | {messages:[latest up to 200 in ascending ID order]} |
| DELETE /clients/current | none | disconnect HTTP activity lease, keep login/history |
| GET /api/metrics | none, authenticated | current metrics |
| GET /health | none | {status:"ok",database:"postgresql"} |

The server derives sender identity from the session, never from a supplied from field. Both transports require accepted friendship for sending (403 FRIENDSHIP_REQUIRED otherwise). History requires an accepted friend and includes only messages involving the logged-in user. Inbox/summary queries also filter to accepted friends. Offline accepted friends remain valid targets. Inbox reads retain data; clients advance after processing each message. Fetch subsequent inbox pages immediately while a full 200-message page is returned; otherwise poll 400 ms after the previous response. HTTP activity leases expire after 8 seconds without polling/sending.

Friendship rows are unique per unordered pair of users. Only the recipient can accept/decline; only the sender can cancel. Self requests are rejected, opposite pending requests never auto-accept, and repeated same-direction sends are idempotent. A declined/cancelled pair can receive a new request with a fresh request ID. Existing old messages do not automatically create friendship; they remain stored and become accessible again after explicit acceptance. Pending request notifications persist and refresh through friends_changed WS events plus a five-second foreground poll for HTTP clients.

Chat packet:

```json
{"type":"chat","messageId":"unique-id-reused-for-retries","to":"recipient-user-UUID","text":"Hello"}
```

UTF-8 JSON, maximum 32 KiB; text 1-4000 UTF-16 code units with non-whitespace content and no null characters; messageId 1-128 code units without nulls. Binary WebSocket chat is rejected. Text is not trimmed or delimiter-split.

Recipient packet:

```json
{"type":"chat","id":1,"messageId":"...","from":"sender-user-UUID","to":"recipient-user-UUID","fromUsername":"Alice","toUsername":"Bob","text":"Hello","createdAt":"ISO UTC timestamp"}
```

ACK:

```json
{"type":"ack","messageId":"...","status":"sent","id":1,"duplicate":false}
```

Idempotency key: (authenticated sender UUID, messageId). An identical retry returns the same ID/duplicate:true without another insert/live delivery. Changed content/destination for that key is a 409 conflict. Status sent means committed, not read/delivered. The cursor is a global safe integer; allocation uses a transaction-locked row so commits cannot appear out of cursor order. Database acceptance and replay do not establish universal exactly-once UI semantics; application handlers should also deduplicate IDs.

## Group chat

| Method/path | Body/query | Response |
| --- | --- | --- |
| POST /api/groups | JSON {groupId,name,members:[usernames]} | 201 {group,created:true}; 200 {group,created:false} for an identical retry |
| GET /api/groups | none | {groups:[{id,name,ownerId,createdAt,memberCount,lastMessage}]} |
| GET /api/groups/member-lookup?username=NAME | authenticated | {exists:true,user:{id,username}} or {exists:false} |
| GET /api/groups/:id | authenticated member | {group:{id,name,ownerId,ownerUsername,createdAt,memberCount,members}} |
| GET /api/groups/:id/messages?before=CURSOR | member; before defaults to MAX_SAFE_INTEGER | {messages:[oldest-to-newest up to 200]} |
| POST /api/groups/:id/messages | JSON {messageId,text} | 202 ACK after commit |
| POST /api/groups/voice?groupId=UUID&messageId=ID&durationMs=MS | raw audio body with audio Content-Type | 202 ACK after commit |
| GET /api/groups/messages/:id/audio | member | audio bytes; Range supported |

Group rules: the client supplies the group UUID (idempotency key). The creator becomes owner automatically. Any registered username may be added immediately; friendship is not required and there is no invite, leave or post-creation membership editing yet. A group requires the creator plus at least one other member, up to 100 total members; names are trimmed/NFKC-normalized and limited to 1-80 characters without null characters; duplicate names are allowed. Creation is atomic: an unknown, duplicated or self username rejects the whole request with 400 INVALID_GROUP_MEMBERS and a members array of {username,error,code}. Reusing a group UUID with identical name/member set and the same owner returns the existing group with created:false; changed details or another owner return 409 GROUP_ID_CONFLICT. Creation notifies members with a groups_changed WS event.

Group send packet:

```json
{"type":"group_chat","groupId":"group-UUID","messageId":"unique-id-reused-for-retries","text":"Hello"}
```

Broadcast packet (sent to every member socket, including the sender):

```json
{"type":"group_chat","id":12,"messageId":"...","groupId":"...","groupName":"Study Group","from":"sender-user-UUID","fromUsername":"Alice","text":"Hello","kind":"text","createdAt":"ISO UTC timestamp"}
```

A group ACK adds groupId:

```json
{"type":"ack","messageId":"...","status":"sent","id":12,"duplicate":false,"groupId":"..."}
```

Voice packets carry kind:"voice" and audio:{url:"/api/groups/messages/12/audio",mimeType,sizeBytes,durationMs}; uploads use the same 5 MiB and 120-second limits as private voice. Group messages share the single message_clock cursor with private messages, so reconnect replay, inbox pagination, ordering and deduplication use one global ID space. The /messages inbox and WebSocket replay merge private and group packets; group inbox rows exclude the sender's own messages, matching private inbox behavior. Every detail, history, send, voice upload and audio download rechecks current membership: non-members receive 403 GROUP_MEMBERSHIP_REQUIRED, and unknown groups receive 404 GROUP_NOT_FOUND. Live fan-out is in-process, like private delivery.

## WebSocket

Connect to /ws using same-origin ws/wss; the browser automatically supplies the HttpOnly cookie. Within five seconds send:

```json
{"type":"resume","after":0}
```

Non-browser clients can supply Cookie/Authorization headers, or a private token in the resume packet. Unknown/expired/revoked sessions receive AUTH_ERROR and a policy close; no anonymous account is created. Welcome contains public session metadata plus connectionId (compatibility alias for user UUID).

The server first replays inbox pages and queues concurrent live arrivals while synchronizing, preventing old/new message reordering. A cursor suppresses duplicates on reconnection. Live private messages go only to the recipient user's sockets; live group messages fan out to all current member sockets. Every incoming send rechecks authentication. Heartbeat checks run every four seconds and also revalidate sessions; expired sockets cannot receive new pushes. Logging out closes sockets belonging to that session, leaving other devices' sessions valid.

WebSocket errors: {type:"error",messageId?,message,code}. Connection closes use 1008 for authentication/policy failures and 1011 for database unavailability during heartbeat. Oversized frames are rejected by ws. Slow sockets are terminated and recover from persisted inbox on reconnect.

## Metrics

Authenticated /api/metrics and /metrics page; WS broadcasts once per second; HTTP inbox responses include snapshots. Fields: type=metrics, activeConnections, webSocketConnections, httpPollingClients, acceptedMessages, acceptedMessagesPerSecond, uptimeSeconds. Count means WS sockets plus active HTTP sessions, not unique people. Rate counts newly accepted messages across both transports, excluding duplicate retries. Counters reset on app restart; chat history does not.

## Browser interfaces

connectToServer(callbacks) and connectThroughHttp(callbacks) automatically connect using the login cookie. They return connect(), isConnected(), send(packet,{signal}?), sendChat(to,text,messageId?), onMessage(listener) returning unsubscribe, and disconnect(). send returns the server ACK for one attempt; sendChat generates one ID (or uses an optional supplied ID) and reuses Student 3's retry.js. The messenger retains supplied IDs for unchanged manual retries after uncertain acknowledgements. Callbacks: onOpen/onClose/onPacket/onError. AUTH_ERROR stops automatic retries and should send the user to /signin.

A browser profile shares cookies across tabs. Different accounts require different profiles/incognito contexts or devices. No durable outgoing outbox; closing a page can discard unconfirmed text. The main messenger keeps text on failure, loads paginated conversation history, deduplicates replayed IDs and uses these adapters. It preserves drafts per conversation while navigating. Archive/read markers are account-scoped localStorage preferences, not server read receipts. Friend Requests is functional. Group creation, text messaging, voice and the messenger's group UI are implemented: the `+` menu chooses friend requests or group creation, usernames are validated inline, and Groups/unread/archive views combine private chats and groups. The conversation three-dot menu exposes group information plus Archive/Unarchive for private chats and groups; the Archive tab totals unread messages in archived conversations, which are excluded from the Chats/Groups badges. The separate /network-test harness remains available for transport debugging and obeys server-side private friendship checks.

## Persistence modules

backend/db.js exposes openDatabase({connectionString,initialize,poolOptions}), initializeSchema(database), transaction(database,callback), loadEnvironment(). The pg-compatible database exposes query, connect and end. A transaction holds one client through BEGIN/COMMIT/ROLLBACK; release is guaranteed.

backend/users.js exposes asynchronous lookup/create/list. backend/sessions.js creates, authenticates and revokes sessions. backend/messages.js accepts idempotently, reads inbox and reads private history. backend/groups.js creates groups, lists/detail reads, accepts group text/voice, reads group history and serves authorized audio. network/store.js is an asynchronous PostgreSQL facade, not a file store. Tests inject real pg Pool configured with the test-only embedded PostgreSQL transport.

Existing SQLite signup data can be imported explicitly; old anonymous JSON inbox data remains an archive. Group fan-out and hashed-token sessions are single-process course architecture; distributed process-to-process live delivery and production account recovery are separate work.
