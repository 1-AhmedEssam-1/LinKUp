# LinkUp measured performance

Started: 2026-12-10T15:41:14.589Z
Completed: 2026-12-10T15:41:19.411Z

Database: PGlite PostgreSQL WASM; pg adapter, single database connection (not native TCP PostgreSQL)
Engine: PostgreSQL 19.0 (PGlite 0.6.2) on wasm32-unknown-emscripten, compiled by emcc (Emscripten gcc/clang-like replacement + linker emulating GNU ld) 6.0.13 (e13ee988ce3d87a738dd8f3661d02223308c412a), 32-bit

Node v26.13.1; win32/x64; Intel(R) Core(TM) i7-14700HX.
HTTP/1.1 and WebSocket over TCP loopback; clients and server in the same Node process; no TLS

Payload: 256 UTF-8 text bytes (JSON metadata and transport overhead additional). HTTP short polling interval: 400 ms.

## Private chat: latency and throughput

ACK RTT runs from immediately before send until matching server-stored ACK. Sequential throughput counts acknowledged unique messages; it is not maximum saturated capacity. Connection setup, account setup and five warmup sends are excluded. Recipient polling remains active.

| Run | Protocol | RTT samples | Avg ACK RTT ms | p95 ms | ACKed msg/s | ACKed JSON bytes/s | Failures |
|---|---|---:|---:|---:|---:|---:|---:|
| 1 | http | 5 | 2.91 | 4.64 | 495.80 | 186420.55 | 0 |
| 1 | websocket | 5 | 1.82 | 2.53 | 688.77 | 258977.38 | 0 |

## Scalability

One concurrent sequential worker per sending account, plus one receiving account. Each worker sends the same number of messages. This measures behavior at tested concurrency, not a maximum supported user count.

| Run | Protocol | Senders | ACKed / attempted | Avg ACK RTT ms | p95 ms | Aggregate msg/s | Failures |
|---|---|---:|---:|---:|---:|---:|---:|
| 1 | http | 1 | 3/3 | 2.18 | 2.67 | 446.20 | 0 |
| 1 | http | 2 | 6/6 | 3.63 | 4.06 | 507.21 | 0 |
| 1 | websocket | 1 | 3/3 | 1.59 | 1.99 | 622.57 | 0 |
| 1 | websocket | 2 | 6/6 | 3.14 | 3.71 | 625.35 | 0 |

## Additional functionality: group chat comparison

Identical four-member group, one sender and three measured recipients. All participants use the protocol shown. Delivery time starts before sender send and ends at the recipient transport callback; it includes storage and polling delay, but excludes DOM rendering. All-recipient time ends when the final recipient callback arrives. Missing deliveries time out after 5 seconds.

| Run | Protocol | Delivered / expected | Avg ACK ms | Avg recipient ms | p95 recipient ms | Avg all-recipient ms | Complete group msg/s | Failed / missing / duplicates |
|---|---|---:|---:|---:|---:|---:|---:|---|
| 1 | http | 9/9 | 2.51 | 392.81 | 415.49 | 407.53 | 2.45 | 0/0/0 |
| 1 | websocket | 9/9 | 2.04 | 2.04 | 3.13 | 2.06 | 481.60 | 0/0/0 |

## Interpretation and limits

Compare ACK RTT separately from group recipient delivery. A fast HTTP send ACK does not remove the receiver polling delay. WebSocket pushes can reach recipients without waiting for the next poll.

These are loopback measurements on this machine, not Wi-Fi/phone/internet results. Clients and server share an event loop and CPU; database engine, locks, replay backlog and host load affect results. Repetitions alternate protocol order, but the database grows during the run. No artificial packet loss or disconnections were injected. Successful runs do not prove unlimited scalability or universal no-loss guarantees.

Total failed attempts/missing deliveries/duplicate callbacks: 0. Raw configuration, environment, counts and full precision results are in results.json.
