# LinkUp measured performance

Started: 2026-12-10T15:39:54.401Z
Completed: 2026-12-10T15:40:44.148Z

Database: Isolated native PostgreSQL cluster; real pg TCP pool (max 10); temporary data removed after run
Engine: PostgreSQL 19.0 on x86_64-windows, compiled by msvc-19.44.35230, 64-bit

Node v26.13.1; win32/x64; Intel(R) Core(TM) i7-14700HX.
HTTP/1.1 and WebSocket over TCP loopback; clients and server in the same Node process; no TLS

Payload: 256 UTF-8 text bytes (JSON metadata and transport overhead additional). HTTP short polling interval: 400 ms.

## Private chat: latency and throughput

ACK RTT runs from immediately before send until matching server-stored ACK. Sequential throughput counts acknowledged unique messages; it is not maximum saturated capacity. Connection setup, account setup and five warmup sends are excluded. Recipient polling remains active.

| Run | Protocol | RTT samples | Avg ACK RTT ms | p95 ms | ACKed msg/s | ACKed JSON bytes/s | Failures |
|---|---|---:|---:|---:|---:|---:|---:|
| 1 | http | 30 | 2.17 | 2.57 | 597.77 | 224761.64 | 0 |
| 1 | websocket | 30 | 1.57 | 2.08 | 788.49 | 296472.86 | 0 |
| 2 | websocket | 30 | 2.22 | 5.21 | 814.48 | 306244.71 | 0 |
| 2 | http | 30 | 1.52 | 1.80 | 670.57 | 252135.10 | 0 |
| 3 | http | 30 | 1.67 | 2.04 | 521.13 | 195944.06 | 0 |
| 3 | websocket | 30 | 1.72 | 3.56 | 813.73 | 305963.54 | 0 |

## Scalability

One concurrent sequential worker per sending account, plus one receiving account. Each worker sends the same number of messages. This measures behavior at tested concurrency, not a maximum supported user count.

| Run | Protocol | Senders | ACKed / attempted | Avg ACK RTT ms | p95 ms | Aggregate msg/s | Failures |
|---|---|---:|---:|---:|---:|---:|---:|
| 1 | http | 1 | 20/20 | 1.79 | 2.77 | 552.92 | 0 |
| 1 | http | 4 | 80/80 | 4.88 | 5.62 | 802.71 | 0 |
| 1 | http | 8 | 160/160 | 12.23 | 22.37 | 621.62 | 0 |
| 1 | websocket | 1 | 20/20 | 2.86 | 4.68 | 349.20 | 0 |
| 1 | websocket | 4 | 80/80 | 4.39 | 5.41 | 892.44 | 0 |
| 1 | websocket | 8 | 160/160 | 9.29 | 11.81 | 840.89 | 0 |
| 2 | websocket | 1 | 20/20 | 2.00 | 3.53 | 498.63 | 0 |
| 2 | websocket | 4 | 80/80 | 5.29 | 12.34 | 743.84 | 0 |
| 2 | websocket | 8 | 160/160 | 8.73 | 9.99 | 893.62 | 0 |
| 2 | http | 1 | 20/20 | 1.44 | 2.27 | 693.66 | 0 |
| 2 | http | 4 | 80/80 | 4.67 | 4.98 | 834.26 | 0 |
| 2 | http | 8 | 160/160 | 11.13 | 17.17 | 704.85 | 0 |
| 3 | http | 1 | 20/20 | 1.94 | 2.93 | 514.22 | 0 |
| 3 | http | 4 | 80/80 | 6.75 | 11.73 | 577.66 | 0 |
| 3 | http | 8 | 160/160 | 11.25 | 14.96 | 687.77 | 0 |
| 3 | websocket | 1 | 20/20 | 1.56 | 3.37 | 640.33 | 0 |
| 3 | websocket | 4 | 80/80 | 4.90 | 6.22 | 800.60 | 0 |
| 3 | websocket | 8 | 160/160 | 10.34 | 16.01 | 756.78 | 0 |

## Additional functionality: group chat comparison

Identical four-member group, one sender and three measured recipients. All participants use the protocol shown. Delivery time starts before sender send and ends at the recipient transport callback; it includes storage and polling delay, but excludes DOM rendering. All-recipient time ends when the final recipient callback arrives. Missing deliveries time out after 5 seconds.

| Run | Protocol | Delivered / expected | Avg ACK ms | Avg recipient ms | p95 recipient ms | Avg all-recipient ms | Complete group msg/s | Failed / missing / duplicates |
|---|---|---:|---:|---:|---:|---:|---:|---|
| 1 | http | 60/60 | 3.68 | 390.91 | 408.99 | 406.14 | 2.46 | 0/0/0 |
| 1 | websocket | 60/60 | 1.41 | 1.39 | 2.15 | 1.39 | 707.81 | 0/0/0 |
| 2 | websocket | 60/60 | 1.38 | 1.36 | 1.67 | 1.37 | 723.09 | 0/0/0 |
| 2 | http | 60/60 | 5.24 | 386.33 | 416.52 | 409.91 | 2.44 | 0/0/0 |
| 3 | http | 60/60 | 4.37 | 374.17 | 416.83 | 409.32 | 2.44 | 0/0/0 |
| 3 | websocket | 60/60 | 1.38 | 1.36 | 1.69 | 1.37 | 721.35 | 0/0/0 |

## Interpretation and limits

Compare ACK RTT separately from group recipient delivery. A fast HTTP send ACK does not remove the receiver polling delay. WebSocket pushes can reach recipients without waiting for the next poll.

These are loopback measurements on this machine, not Wi-Fi/phone/internet results. Clients and server share an event loop and CPU; database engine, locks, replay backlog and host load affect results. Repetitions alternate protocol order, but the database grows during the run. No artificial packet loss or disconnections were injected. Successful runs do not prove unlimited scalability or universal no-loss guarantees.

Total failed attempts/missing deliveries/duplicate callbacks: 0. Raw configuration, environment, counts and full precision results are in results.json.
