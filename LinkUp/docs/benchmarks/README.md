# Reproducing LinkUp's performance evaluation

Run commands from `LinkUp` after `npm install` (including development dependencies). No running LinkUp server or existing account is required. Each command starts an isolated server on an unused loopback port, creates disposable accounts/friendships/a four-member group, measures real network requests, and shuts it down. It never connects to the database named in your `.env`.

## Portable run (no PostgreSQL installation required)

```powershell
npm run benchmark
```

Equivalent if npm is unavailable:

```powershell
node --experimental-vm-modules reliability/run-benchmark.cjs
```

This uses PostgreSQL's PGlite WASM engine through the real `pg` interface, with a single database connection. Client HTTP/WebSocket traffic still crosses real loopback TCP sockets. Reports go to `docs/benchmarks/wasm/results.json` and `RESULTS.md`. These numbers must be labelled WASM results; they do not measure native PostgreSQL TCP/database concurrency. Under the full 1/4/8-client load the WASM path can time out, so the committed `docs/benchmarks/native/` run is the official full result and the WASM run is the portable wiring/smoke check.

## Native PostgreSQL run

Pass the `bin` folder of an installed PostgreSQL distribution (containing `initdb` and `pg_ctl`). On a standard PostgreSQL 19 installation:

```powershell
node --experimental-vm-modules reliability/run-benchmark.cjs --pg-bin "C:\Program Files\PostgreSQL\19\bin"
```

The npm equivalent:

```powershell
npm run benchmark -- --pg-bin "C:\Program Files\PostgreSQL\19\bin"
```

The runner initializes a **new temporary cluster** under ignored `.benchmark-runtime/`, starts it on an unused loopback port with a dedicated test superuser, and uses a real TCP `pg` pool (up to 10 connections). Local trust authentication applies only to this disposable cluster while it runs. It does not start, stop, reconfigure or read the existing LinkUp/Credit Lens cluster. Normal cleanup stops its own temporary instance and removes its generated data directory. An interrupted/killed process may require manual cleanup of that benchmark instance. Reports go to `docs/benchmarks/native/`.

Run as a normal OS user where possible (`initdb` on Unix refuses root). In a restricted sandbox, starting a native PostgreSQL subprocess may need approval. TLS settings in the shell/project environment must be unset because the benchmark intentionally uses HTTP loopback.

## What is measured

- **Latency:** 30 sequential unique private messages per protocol per repetition; average, min, max and nearest-rank p95 server-stored ACK RTT. Five warmup sends and connection/account setup are excluded.
- **Throughput:** a two-second sequential send window per protocol per repetition; acknowledged unique messages/second and acknowledged application JSON bytes/second. The receiving client stays connected/polling. This is achieved sequential throughput, not maximum saturation capacity or wire bandwidth.
- **Scalability:** 1, 4 and 8 simultaneous sending accounts, each sending 20 messages, plus one active receiving account. All workers begin after all clients connect. Aggregate achieved throughput, average/p95 ACK RTT and failures are recorded.
- **Additional-functionality comparison:** the same four-member group over HTTP short polling versus WebSocket. One sender sends 20 unique 256-byte text messages, waiting for callbacks at all three other members before the next sample. Reports include ACK RTT, per-recipient average/p95 delivery, average time to all recipients, completed group messages/second, and delivered/expected counts.

The existing browser transport implementations are used in isolated browser API contexts. Benchmarks use raw sends without the UI's retry wrapper, so failed samples remain failures. Message IDs are globally unique; replay packets outside the measured ID set are ignored. HTTP polls every 400 ms, matching the messenger. Group delivery stops at the transport callback, not DOM rendering or audio playback. The sender's own group echo is excluded.

There are three repetitions. Protocol order alternates to reduce ordering bias. Raw per-repetition results and machine/runtime/database metadata are retained in JSON; Markdown tables are generated from those exact values. This is a local comparison, not a physical-phone, Wi-Fi, internet, maximum-capacity or fault-injection test. Native and WASM results must not be merged.

## Quick verification and tests

```powershell
npm run benchmark:smoke
node --experimental-vm-modules --test tests/reliability.test.js
```

Smoke mode uses fewer samples and writes `docs/benchmarks/smoke/`; it verifies wiring, not statistically useful performance. The runner exits nonzero if any measured attempt fails, a group delivery is missing, or a duplicate callback is observed. Re-running overwrites the result pair for that mode; archive a result directory first if you want to preserve another machine's run. No session cookies, passwords or connection strings are written to reports.
