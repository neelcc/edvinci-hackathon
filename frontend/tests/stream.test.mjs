import { test } from "node:test";
import assert from "node:assert/strict";
import { readTurn } from "../src/features/learn/stream.ts";
const final = { event: "final", data: { messages: [], replayed: true } };
function bytes(events) {
  const data = new TextEncoder().encode(
    events.map((e) => JSON.stringify(e) + "\n").join(""),
  );
  return new ReadableStream({
    start(controller) {
      for (const byte of data) controller.enqueue(Uint8Array.of(byte));
      controller.close();
    },
  });
}
test("UTF-8 splits preserve tokens, stages and resets until final", async () => {
  const events = [
    { event: "progress", data: { stage: "retrieve" } },
    { event: "token", data: { text: "π 📖" } },
    { event: "reset", data: {} },
    { event: "citations", data: { citations: [] } },
    final,
  ];
  const seen = [];
  assert.deepEqual(
    await readTurn(bytes(events), (e) => seen.push(e)),
    final.data,
  );
  assert.deepEqual(seen, [events[0], events[1], { event: "reset" }]);
});
test("replay can start with final", async () =>
  assert.deepEqual(
    await readTurn(bytes([final]), () => assert.fail()),
    final.data,
  ));
test("EOF before final rejects", () =>
  assert.rejects(
    readTurn(
      bytes([{ event: "citations", data: { citations: [] } }]),
      () => {},
    ),
    /interrupted/,
  ));
test("server retry interval survives errors", () =>
  assert.rejects(
    readTurn(
      bytes([{ event: "error", data: { message: "Busy", retryAfter: "30" } }]),
      () => {},
    ),
    /Busy.*30 seconds/,
  ));
