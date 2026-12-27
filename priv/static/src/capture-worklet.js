// Web Audio mixes the input down to one channel. Never echo it to the output.
class MonoCapture extends AudioWorkletProcessor {
  process([input]) {
    if (input.length) this.port.postMessage(input[0]);
    return true;
  }
}

registerProcessor("mono-capture", MonoCapture);
