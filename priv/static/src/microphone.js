import { MAX_SECONDS, SAMPLE_RATE } from "./opus.js";

// Use the actual graph rate, not a getUserMedia hint. Let Web Audio resample
// the whole take at once so fractional ratios don't drift between callbacks.
export async function toPcm16(samples, rate) {
  const length = Math.min(Math.round(samples.length * SAMPLE_RATE / rate), SAMPLE_RATE * MAX_SECONDS);
  if (!length) throw new Error("No audio captured");
  if (rate !== SAMPLE_RATE) {
    const offline = new OfflineAudioContext(1, length, SAMPLE_RATE);
    const source = offline.createBufferSource();
    source.buffer = offline.createBuffer(1, samples.length, rate);
    source.buffer.copyToChannel(samples, 0);
    source.connect(offline.destination);
    source.start();
    samples = (await offline.startRendering()).getChannelData(0);
  }

  const pcm = new Int16Array(length);
  for (let i = 0; i < length; i++) {
    const sample = Math.max(-1, Math.min(1, samples[i]));
    pcm[i] = Math.round(sample * (sample < 0 ? 32768 : 32767));
  }
  return pcm;
}

export async function startRecording(signal, onStop) {
  if (!navigator.mediaDevices?.getUserMedia || !window.AudioContext || !window.AudioWorkletNode) {
    throw new Error("Microphone unavailable. Use a modern browser on HTTPS or localhost");
  }

  const context = new AudioContext();
  const rate = context.sampleRate;
  let stream, source, node, timer;
  function release() {
    signal.removeEventListener("abort", release);
    clearTimeout(timer);
    for (const track of stream?.getTracks() ?? []) {
      track.onended = null;
      track.stop();
    }
    stream = null;
    if (node) {
      node.onprocessorerror = null;
      node.port.onmessage = null;
      node.port.close();
      node.disconnect();
      node = null;
    }
    source?.disconnect();
    if (context.state !== "closed") context.close().catch(() => {});
  }

  signal.addEventListener("abort", release, { once: true });
  try {
    if (context.state === "suspended") await context.resume();
    signal.throwIfAborted();
    await context.audioWorklet.addModule(new URL("./capture-worklet.js", import.meta.url));
    signal.throwIfAborted();
    stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1 } });
    // Permission may have been granted after a client switch or page exit.
    signal.throwIfAborted();
    if (!stream.active) throw new Error("Microphone is not active");
    for (const track of stream.getTracks()) {
      track.onended = () => onStop(new Error("Microphone disconnected"));
    }

    const samples = new Float32Array(rate * MAX_SECONDS);
    let used = 0;
    node = new AudioWorkletNode(context, "mono-capture", {
      channelCount: 1,
      channelCountMode: "explicit",
    });
    node.onprocessorerror = () => onStop(new Error("Audio capture failed"));
    node.port.onmessage = ({ data }) => {
      const block = data.subarray(0, samples.length - used);
      samples.set(block, used);
      used += block.length;
      if (used === samples.length) onStop();
    };
    source = context.createMediaStreamSource(stream);
    source.connect(node);
    node.connect(context.destination);
    // Also release the mic if callbacks stall or never arrive.
    timer = setTimeout(onStop, MAX_SECONDS * 1000);
    return (error) => {
      release();
      if (error) throw error;
      return toPcm16(samples.subarray(0, used), rate);
    };
  } catch (error) {
    release();
    throw error;
  }
}
