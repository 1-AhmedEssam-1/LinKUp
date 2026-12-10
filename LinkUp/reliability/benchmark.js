// reliability/benchmark.js
// Compares HTTP short polling vs WebSocket under identical conditions.
// This file only orchestrates: the protocols live in Student 1's adapters
// (createClient). No network client, server route or credential is defined here.

import { measureLatency } from "./latency.js";
import { measureThroughput } from "./throughput.js";

const PROTOCOLS = ["http", "websocket"];

const round = (value) =>
  typeof value === "number" ? Math.round(value * 100) / 100 : value;

export async function runBenchmark({
  createClient,
  createMessage,
  samples = 20,
  durationMs = 10000,
  timeoutMs = 5000,
} = {}) {
  if (typeof createClient !== "function") {
    throw new TypeError("createClient must be a function");
  }
  if (typeof createMessage !== "function") {
    throw new TypeError("createMessage must be a function");
  }

  const clientIndex = 0; // same account and chat for both protocols
  // One monotonically increasing sequence across both phases and both
  // protocols. The factory must turn it into globally unique message IDs.
  let sequence = 0;
  const nextMessage = () => createMessage(clientIndex, sequence++);

  const results = {};

  for (const protocol of PROTOCOLS) {
    const client = await createClient(protocol, clientIndex);
    try {
      // Connection setup is NOT part of the measured RTT.
      // (If the factory already connected the client, don't connect twice.)
      if (!client.isConnected()) await client.connect();

      // The helpers pass an index we ignore; the sequence above is what counts.
      const latency = await measureLatency({
        send: client.send,
        createMessage: nextMessage,
        samples,
        timeoutMs,
      });
      const throughput = await measureThroughput({
        send: client.send,
        createMessage: nextMessage,
        durationMs,
        timeoutMs,
      });

      results[protocol] = { latency, throughput };
    } finally {
      // Always disconnect; never let a cleanup error hide the real error.
      try {
        await client.disconnect();
      } catch (err) {
        console.warn(`Failed to disconnect ${protocol} client:`, err);
      }
    }
  }

  const { http, websocket } = results;
  const row = ({ latency, throughput }) => ({
    "avg RTT (ms)": round(latency.averageMs),
    "p95 RTT (ms)": round(latency.p95Ms),
    "acked msgs/sec": round(throughput.messagesPerSecond),
    "bytes/sec": round(throughput.bytesPerSecond),
    "latency failures": latency.failed,
    "throughput failures": throughput.failed,
  });
  console.table({ http: row(http), websocket: row(websocket) });

  return { http, websocket }; // raw, unrounded results
}
