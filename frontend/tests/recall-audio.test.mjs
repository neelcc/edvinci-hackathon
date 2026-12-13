import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const script = readFileSync(
  new URL("../public/recall-capture.js", import.meta.url),
  "utf8",
);
for (const sampleRate of [16000, 44100, 48000, 96000]) {
  test(
    "Recall captures exactly one second of little-endian PCM from " +
      sampleRate +
      " Hz",
    () => {
      const frames = [];
      let capture;
      runInNewContext(script, {
        sampleRate,
        AudioWorkletProcessor: class {
          port = { postMessage: (message) => frames.push(message) };
        },
        registerProcessor(name, Processor) {
          assert.equal(name, "recall-capture");
          capture = new Processor();
        },
      });
      const data = new Float32Array(sampleRate).fill(0.25);
      data.fill(-0.25, sampleRate / 2);
      for (let i = 0; i < data.length; i += 128)
        capture.process([[data.subarray(i, i + 128)]]);
      assert.equal(frames.length, 25);
      for (const { frame, level } of frames) {
        assert.equal(frame.byteLength, 1280);
        assert.ok(level > 0 && level <= 1);
      }
      const pcm = Buffer.concat(frames.map(({ frame }) => Buffer.from(frame)));
      assert.equal(pcm.length, 32000);
      for (let i = 0; i < 16000; i++)
        assert.equal(pcm.readInt16LE(i * 2), i < 8000 ? 8192 : -8192);
    },
  );
}
