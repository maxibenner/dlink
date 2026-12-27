import assert from "node:assert/strict";
import test from "node:test";
import { mountClient } from "../priv/static/src/app.js";

const recipient = "3a4d10dda0abc652ecbd84bf64e07c9d6dbea96b78c2d668cc470bb5a0249cf4";
const host = "https://example.invalid";
const base = `/v1/notification/${recipient}`;

function browser(t, replies) {
  const calls = [];
  t.mock.method(globalThis, "fetch", (url, { method, headers }) => {
    calls.push(`${method} ${new URL(url).pathname}`);
    assert.deepEqual(headers, { Authorization: "Bearer example-token" });
    return replies.shift();
  });
  const audio = { play: t.mock.fn(async () => {}), pause() {}, removeAttribute() {}, load() {} };
  const button = () => ({ addEventListener(event, fn) { this[event] = fn; } });
  const elements = {
    audioPlayback: audio, console: { textContent: "" }, letter: { textContent: "A" },
    btn: button(), switchBtn: button(), idsBtn: button(),
  };
  const globals = {
    window: {
      location: { pathname: "/", search: `?recipient=${recipient}`, hash: "#access=example-token" },
      history: { replaceState: t.mock.fn() }, addEventListener() {},
    },
    document: {
      getElementById: id => elements[id], querySelector: () => null, addEventListener() {},
      body: { classList: { toggle() {} } },
    },
    localStorage: { getItem: assert.fail, setItem: assert.fail },
    prompt: assert.fail,
  };
  for (const [name, value] of Object.entries(globals)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, writable: true, configurable: true });
    t.after(() => old ? Object.defineProperty(globalThis, name, old) : delete globalThis[name]);
  }
  return { calls, audio, ...elements };
}

test("a notification preloads and prepares a reply without stored IDs or prompts", async t => {
  const { calls, audio, switchBtn, idsBtn, btn, console } = browser(t, [
    Response.json(true), new Response("OggSdata"), Response.json(true), Response.json(false),
  ]);
  await mountClient(host);
  assert.deepEqual(window.history.replaceState.mock.calls[0].arguments, [null, "", "/"]);
  assert.ok(switchBtn.hidden && idsBtn.hidden);
  assert.deepEqual(calls, [`GET ${base}/recipient/inbox`, `GET ${base}/recipient/inbox/message`]);
  assert.equal(audio.play.mock.callCount(), 0);
  assert.match(console.textContent, /click to play/);
  const playing = btn.click();
  audio.onended();
  await playing;
  assert.equal(calls.length, 2);
  await btn.click();
  assert.deepEqual(calls.slice(2), [`DELETE ${base}/recipient/inbox/message`, `GET ${base}/partner/inbox`]);
  assert.match(console.textContent, /click to record/);
});

test("an incomplete or expired link never falls back to a saved client", async t => {
  const { calls, console } = browser(t, [new Response(null, { status: 401 })]);
  await mountClient(host);
  assert.match(console.textContent, /invalid or expired/);
  window.location.hash = "";
  await mountClient(host);
  assert.match(console.textContent, /Incomplete link/);
  assert.equal(calls.length, 1);
});

test("normal launches stay off and still offer the manual controls", async t => {
  const { calls, switchBtn, letter, console } = browser(t, []);
  window.location.search = window.location.hash = "";
  localStorage.getItem = key => ({ keySelf: "alice", keyPartner: "bob" })[key];
  await mountClient(host);
  assert.equal(console.textContent, "");
  switchBtn.click();
  assert.equal(letter.textContent, "B");
  assert.match(console.textContent, /bob/);
  assert.deepEqual(calls, []);
});
