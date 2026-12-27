import assert from "node:assert/strict";
import test from "node:test";
import { DLinkClient } from "../priv/static/src/dlink_client.js";
import { startRecording } from "../priv/static/src/microphone.js";

function setup(t, respond) {
  const calls = [];
  t.mock.method(globalThis, "fetch", (url, options) => {
    calls.push({ path: new URL(url).pathname, ...options });
    return respond(calls.at(-1));
  });
  const client = new DLinkClient({
    host: "https://example.invalid",
    keySelf: "A", keyPartner: "B",
    consoleElement: { textContent: "" },
    audioElement: { async play() {}, pause() {}, load() {}, removeAttribute() {} },
  });
  return { client, calls };
}

test("legacy WAV, native playback retries, and delete only after playback ends", async t => {
  const replies = [
    Response.json(true), new Response("missing", { status: 404 }),
    new Response("RIFF\0\0\0\0WAVEdata", { headers: { "Content-Type": "audio/ogg" } }),
    new Response("error", { status: 500 }), Response.json(false), Response.json(true),
  ];
  const { client, calls } = setup(t, () => replies.shift());
  const revoke = t.mock.method(URL, "revokeObjectURL");
  await client.advance();
  await client.advance();
  await client.advance();
  assert.equal(client.state, "readyToDownload");
  assert.match(client.console.textContent, /HTTP 404 .*retry/);
  await client.advance();
  assert.equal(client.audioBlob.type, "audio/wav");
  client.audio.play = async () => { throw new Error("Playback blocked"); };
  await client.advance();
  assert.equal(client.state, "readyToPlay");
  client.audio.play = async () => {};
  const playing = client.advance();
  await client.advance();
  assert.equal(calls.length, 3);
  client.audio.onended();
  await playing;
  assert.equal(revoke.mock.callCount(), 2);
  await client.advance();
  assert.equal(client.state, "readyToDelete");
  await client.advance();
  assert.equal(client.state, "readyToCheckPartner");
  assert.match(client.console.textContent, /already gone/);
  await client.advance();
  assert.equal(client.state, "readyToPowerDown");
  assert.deepEqual(calls.map(c => `${c.method} ${c.path}`), [
    "GET /v1/A/inbox", "GET /v1/A/inbox/message", "GET /v1/A/inbox/message",
    "DELETE /v1/A/inbox/message", "DELETE /v1/A/inbox/message", "GET /v1/B/inbox",
  ]);
});

test("bad responses, a stalled body, and switching during a request", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const replies = [new Response("not JSON"), Response.json("false"), new Response("x".repeat(4097))];
  const { client, calls } = setup(t, ({ signal }) => replies.shift() ?? new Response(new ReadableStream({
    start(controller) {
      signal.addEventListener("abort", () => controller.error(signal.reason));
    },
  })));
  client.powerOn();
  for (const reason of ["Invalid JSON", "Invalid inbox", "too large"]) {
    await client.advance();
    assert.equal(client.state, "idle");
    assert.match(client.console.textContent, new RegExp(`${reason}.*retry`));
  }
  const waiting = client.advance();
  await Promise.resolve(); // Headers have arrived; the body never completes.
  t.mock.timers.tick(15000);
  await waiting;
  assert.equal(calls.at(-1).signal.aborted, true);
  assert.match(client.console.textContent, /timed out .*retry/);
  const pending = client.advance();
  client.toggleClient();
  await pending;
  assert.equal(calls.at(-1).signal.aborted, true);
  assert.equal(client.own, "B");
  assert.doesNotMatch(client.console.textContent, /Error/);
});

// Stand in for browser devices only. Conversion, WASM and the muxer are real.
function microphone(t) {
  const mic = { stops: 0, closed: 0, requests: 0 };
  mic.stream = { active: true, getTracks: () => [{ stop() { mic.stops++; } }] };
  navigator.mediaDevices = {
    async getUserMedia() {
      mic.requests++;
      if (mic.denied) throw new DOMException("Permission denied", "NotAllowedError");
      return mic.stream;
    },
  };
  globalThis.window = globalThis;
  globalThis.AudioContext = class {
    sampleRate = 16000;
    audioWorklet = { async addModule() {} };
    createMediaStreamSource() {
      if (mic.failConnect) throw new Error("Cannot connect");
      return { connect() {}, disconnect() {} };
    }
    async close() { this.state = "closed"; mic.closed++; }
  };
  globalThis.AudioWorkletNode = class {
    constructor() { this.port = mic.port = { close() {} }; }
    connect() {}
    disconnect() {}
  };
  t.after(() => {
    delete navigator.mediaDevices;
    delete globalThis.window;
    delete globalThis.AudioContext;
    delete globalThis.AudioWorkletNode;
  });
  return mic;
}

test("mic only on record, retry upload with identical Ogg and reversed A/B roles", async t => {
  const mic = microphone(t);
  const { client, calls } = setup(t, ({ body }) => {
    if (!body) return Response.json(false);
    if (calls.length === 3) throw new Error("Offline");
    return Response.json({ to: "A", bytes: calls.length === 4 ? 0 : body.size });
  });
  client.toggleClient();
  await client.advance();
  await client.advance();
  assert.equal(mic.requests, 0);
  assert.equal(client.state, "readyToRecord");
  await client.advance();
  mic.port.onmessage({ data: new Float32Array(320) });
  const encoding = client.advance();
  assert.equal(mic.stops, 1);
  assert.equal(mic.closed, 1);
  await encoding;
  const original = client.audioBlob;
  assert.equal(original.type, "audio/ogg");
  assert.equal(await original.slice(0, 4).text(), "OggS");
  for (const reason of ["Offline", "Upload not confirmed"]) {
    await client.advance();
    assert.equal(client.state, "recorded");
    assert.match(client.console.textContent, new RegExp(`${reason}.*retry`));
  }
  await client.advance();
  assert.equal(client.state, "readyToPowerDown");
  for (const call of calls.slice(2)) {
    assert.equal(call.method, "POST");
    assert.deepEqual(call.headers, { "X-Dlink-Sender": "B" });
    assert.equal(call.path, "/v1/A/inbox/message");
    assert.equal(call.body, original);
  }
});

test("sample and timer cutoffs release the microphone, even with no audio", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const mic = microphone(t);
  const done = Promise.withResolvers();
  const stop = await startRecording(new AbortController().signal, () => done.resolve(stop()));
  mic.port.onmessage({ data: new Float32Array(480100) });
  assert.equal((await done.promise).length, 480000);
  assert.equal(mic.stops, 1);
  const { client } = setup(t);
  client.state = "readyToRecord";
  await client.advance();
  const auto = t.mock.method(client, "advance");
  t.mock.timers.tick(30000);
  assert.equal(auto.mock.callCount(), 1);
  await auto.mock.calls[0].result;
  assert.equal(mic.stops, 2);
  assert.equal(client.state, "readyToRecord");
  assert.match(client.console.textContent, /No audio captured .*retry/);
});

test("setup failure, switch mid-capture and late permission never leave a mic open", async t => {
  const mic = microphone(t);
  const { client } = setup(t);
  client.state = "readyToRecord";
  mic.denied = true;
  await client.advance();
  assert.match(client.console.textContent, /Permission denied .*retry/);
  assert.equal(client.state, "readyToRecord");
  mic.denied = false;
  mic.failConnect = true;
  await client.advance();
  assert.equal(mic.stops, 1);
  assert.equal(client.state, "readyToRecord");
  mic.failConnect = false;
  await client.advance();
  client.toggleClient();
  assert.equal(mic.stops, 2);
  assert.equal(mic.port.onmessage, null);
  const permission = Promise.withResolvers();
  navigator.mediaDevices.getUserMedia = () => permission.promise;
  client.state = "readyToRecord";
  const starting = client.advance();
  await Promise.resolve();
  client.powerDown();
  permission.resolve(mic.stream);
  await starting;
  assert.equal(client.state, "off");
  assert.equal(mic.stops, 3);
  assert.equal(mic.closed, 4);
});
