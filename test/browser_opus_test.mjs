import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { toPcm16 } from "../priv/static/src/microphone.js";
import { encodeOpus } from "../priv/static/src/opus.js";
import { getPacketInfo } from "../priv/static/src/vendor/libopus-wasm-0.5.2/dist/index.js";

function tone(length) {
  return Int16Array.from({ length }, (_, i) => 12000 * Math.sin(2 * Math.PI * 440 * i / 16000));
}

const crcTable = Uint32Array.from({ length: 256 }, (_, i) => {
  let value = i << 24;
  for (let k = 0; k < 8; k++) {
    value = (value << 1) ^ ((value >>> 31) * 0x04c11db7);
  }
  return value;
});

// Parse the emitted file independently of the muxer, including page boundaries.
function parse(bytes) {
  const pages = [];
  const serial = bytes.readUInt32LE(14);
  while (bytes.length) {
    assert.equal(bytes.toString("ascii", 0, 5), "OggS\0");
    assert.equal(bytes.readUInt32LE(14), serial);
    assert.equal(bytes.readUInt32LE(18), pages.length);
    const laces = [...bytes.subarray(27, 27 + bytes[26])];
    const start = 27 + laces.length;
    const end = start + laces.reduce((sum, n) => sum + n, 0);
    assert.ok(end <= bytes.length);
    let crc = 0;
    for (let i = 0; i < end; i++) {
      const byte = i >= 22 && i < 26 ? 0 : bytes[i];
      crc = (crc << 8) ^ crcTable[(crc >>> 24) ^ byte];
    }
    assert.equal(crc >>> 0, bytes.readUInt32LE(22));
    pages.push({ flags: bytes[5], gp: Number(bytes.readBigUInt64LE(6)), laces, data: bytes.subarray(start, end) });
    bytes = bytes.subarray(end);
  }
  return pages;
}

test("PCM clips signed endpoints and rejects missing or oversized input", async () => {
  const pcm = await toPcm16(Float32Array.of(-2, -1, -0.5, 0, 0.5, 1, 2), 16000);
  assert.deepEqual(pcm, Int16Array.of(-32768, -32768, -16384, 0, 16384, 32767, 32767));
  await assert.rejects(toPcm16(new Float32Array(0), 48000));
  for (const bad of [new Float32Array(320), new Int16Array(0), new Int16Array(480001)]) {
    await assert.rejects(encodeOpus(bad));
  }
});

test("real CBR Opus at frame, lookahead and page boundaries, through 30 s", async () => {
  for (const length of [1, 216, 217, 320, 15896, 15897, 16000, 480000]) {
    const blob = await encodeOpus(tone(length));
    assert.equal(blob.type, "audio/ogg");
    assert.ok(blob.size <= 49152);
    const [head, tags, ...audio] = parse(Buffer.from(await blob.arrayBuffer()));
    assert.equal(head.flags, 2);
    assert.equal(head.gp, 0);
    assert.deepEqual(head.laces, [19]);
    assert.equal(head.data.toString("ascii", 0, 8), "OpusHead");
    assert.equal(head.data[8], 1);
    assert.equal(head.data[9], 1);
    assert.equal(head.data.readUInt16LE(10), 312);
    assert.equal(head.data.readUInt32LE(12), 16000);
    assert.equal(head.data.readInt16LE(16), 0);
    assert.equal(head.data[18], 0);
    assert.deepEqual(tags, {
      flags: 0, gp: 0, laces: [21], data: Buffer.from("OpusTags\x05\0\0\0DLink\0\0\0\0"),
    });
    let packets = 0;
    for (const page of audio) {
      const last = page === audio.at(-1);
      assert.equal(page.flags, last ? 4 : 0);
      assert.ok(page.laces.length > 0 && page.laces.length <= 50);
      assert.ok(page.laces.every(n => n === 30));
      packets += page.laces.length;
      assert.equal(page.gp, last ? 312 + length * 3 : packets * 960);
      for (let i = 0; i < page.data.length; i += 30) {
        const info = await getPacketInfo(page.data.subarray(i, i + 30));
        assert.equal(info.channels, 1);
        assert.equal(info.durationMs, 20);
      }
    }
    assert.equal(packets, Math.ceil((length + 104) / 320));
    if (length === 480000) assert.equal(blob.size, 47464);
  }
});

test("FFmpeg decodes both partial and full-length takes without losing the tail", async t => {
  for (const length of [16073, 480000]) {
    const input = Buffer.from(await (await encodeOpus(tone(length))).arrayBuffer());
    const result = spawnSync("ffmpeg", [
      "-v", "error", "-xerror", "-i", "pipe:0", "-ar", "16000", "-f", "s16le", "pipe:1",
    ], { input, timeout: 15000 });
    if (result.error?.code === "ENOENT") return t.skip("ffmpeg is not installed");
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr.toString());
    assert.equal(result.stdout.length, length * 2);
    assert.ok(result.stdout.subarray(-160).some(value => value !== 0));
  }
});
