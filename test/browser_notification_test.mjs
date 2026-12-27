import assert from "node:assert/strict";
import test from "node:test";
import { mountClient } from "../priv/static/src/app.js";

// Same ID and query value as the Pushover payload test.
const alice = "alice-test-key_1";
const search = "?recipient=3a4d10dda0abc652ecbd84bf64e07c9d6dbea96b78c2d668cc470bb5a0249cf4";
const host = "https://example.invalid";

function browser(t, keys, replies) {
  const calls = [];
  t.mock.method(globalThis, "fetch", (url, { method }) => {
    calls.push(`${method} ${new URL(url).pathname}`);
    return replies.shift();
  });
  const audio = { play: t.mock.fn(async () => {}), pause() {}, removeAttribute() {}, load() {} };
  const button = () => ({ addEventListener(event, fn) { this[event] = fn; } });
  const elements = {
    audioPlayback: audio, console: { textContent: "" }, letter: { textContent: "A" },
    btn: button(), switchBtn: button(), idsBtn: button(),
  };
  const globals = {
    window: { location: { search }, isSecureContext: true, addEventListener() {} },
    document: {
      getElementById: id => elements[id], querySelector: () => null, addEventListener() {},
      body: { classList: { toggle() {} } },
    },
    localStorage: { getItem: key => keys[key], setItem: (key, value) => { keys[key] = value; } },
    prompt: (_, value) => value,
  };
  for (const [name, value] of Object.entries(globals)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, writable: true, configurable: true });
    t.after(() => old ? Object.defineProperty(globalThis, name, old) : delete globalThis[name]);
  }
  return { calls, audio, ...elements };
}

test("notification for B preloads without playing, then prepares a reply to A after confirmed deletion", async t => {
  const keys = { keySelf: "bob", keyPartner: alice };
  const { calls, audio, letter, btn, console } = browser(t, keys, [
    Response.json(true), new Response("OggSdata"), Response.json(true), Response.json(false),
  ]);
  await mountClient(host);
  assert.equal(letter.textContent, "B");
  assert.deepEqual(keys, { keySelf: "bob", keyPartner: alice });
  assert.deepEqual(calls, [`GET /v1/${alice}/inbox`, `GET /v1/${alice}/inbox/message`]);
  assert.equal(audio.play.mock.callCount(), 0);
  assert.match(console.textContent, /click to play/);
  const playing = btn.click();
  audio.onended();
  await playing;
  assert.equal(calls.length, 2);
  await btn.click();
  assert.deepEqual(calls.slice(2), [`DELETE /v1/${alice}/inbox/message`, "GET /v1/bob/inbox"]);
  assert.match(console.textContent, /click to record/);
});

test("an unconfigured browser waits for matching IDs; an old link handles an empty inbox", async t => {
  const { calls, btn, letter, console } = browser(t, {}, [Response.json(false)]);
  await mountClient(host);
  assert.deepEqual(calls, []);
  assert.match(console.textContent, /set client IDs/);
  const ids = [alice, "bob"];
  globalThis.prompt = () => ids.shift();
  await btn.click();
  assert.equal(letter.textContent, "A");
  assert.deepEqual(calls, [`GET /v1/${alice}/inbox`]);
  assert.match(console.textContent, /Your inbox is empty/);
});

test("normal launches stay off and switching cancels notification startup", async t => {
  const { calls, switchBtn, letter, console } = browser(t, { keySelf: alice, keyPartner: "bob" }, []);
  window.location.search = "";
  await mountClient(host);
  assert.equal(console.textContent, "");
  window.location.search = search;
  const opening = mountClient(host);
  switchBtn.click();
  await opening;
  assert.equal(letter.textContent, "B");
  assert.deepEqual(calls, []);
});
