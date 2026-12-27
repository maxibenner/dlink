export const SAMPLE_RATE = 16000;
export const MAX_SECONDS = 30;
export const MAX_BYTES = 49152;
const FRAME_SAMPLES = 320; // 20 ms at 16 kHz
const GRANULE_SCALE = 48000 / SAMPLE_RATE; // Ogg Opus always counts at 48 kHz
const PRE_SKIP = 312;
const PACKETS_PER_PAGE = 50;

function opusHead() {
  const head = new Uint8Array(19);
  const view = new DataView(head.buffer);
  head.set(new TextEncoder().encode("OpusHead"));
  head[8] = 1; // version
  head[9] = 1; // mono
  view.setUint16(10, PRE_SKIP, true);
  view.setUint32(12, SAMPLE_RATE, true);
  return head; // gain and mapping family are zero
}

function opusTags() {
  const tags = new Uint8Array(21);
  const text = new TextEncoder();
  tags.set(text.encode("OpusTags"));
  new DataView(tags.buffer).setUint32(8, 5, true);
  tags.set(text.encode("DLink"), 12);
  return tags; // zero user comments
}

// All packets in this profile fit in one lacing value, never across pages.
function page(serial, sequence, flags, granule, packets) {
  let offset = 27 + packets.length;
  const bytes = new Uint8Array(offset + packets.reduce((n, p) => n + p.length, 0));
  const view = new DataView(bytes.buffer);
  bytes.set([0x4f, 0x67, 0x67, 0x53]); // OggS
  bytes[5] = flags;
  view.setUint32(6, granule, true); // high 32 bits stay zero for <= 30 s
  view.setUint32(14, serial, true);
  view.setUint32(18, sequence, true);
  bytes[26] = packets.length;
  for (const [i, packet] of packets.entries()) {
    bytes[27 + i] = packet.length;
    bytes.set(packet, offset);
    offset += packet.length;
  }

  // Ogg CRC-32: non-reflected, zero initial value and checksum field.
  let crc = 0;
  for (const byte of bytes) {
    crc ^= byte << 24;
    for (let bit = 0; bit < 8; bit++) {
      crc = (crc << 1) ^ (crc < 0 ? 0x04c11db7 : 0);
    }
  }
  view.setUint32(22, crc, true);
  return bytes;
}

export async function encodeOpus(pcm) {
  if (!(pcm instanceof Int16Array) || !pcm.length || pcm.length > SAMPLE_RATE * MAX_SECONDS) {
    throw new Error("Expected 1 to 480000 signed 16-bit samples");
  }

  const { createEncoder, Application } = await import("./vendor/libopus-wasm-0.5.2/dist/index.js");
  const encoder = await createEncoder({
    sampleRate: SAMPLE_RATE,
    channels: 1,
    frameSize: FRAME_SAMPLES,
    application: Application.Voip,
    bitrate: 12000,
    vbr: false,
  });
  try {
    const delay = encoder.getLookahead();
    if (delay * GRANULE_SCALE !== PRE_SKIP) throw new Error("Unexpected Opus lookahead");
    const serial = crypto.getRandomValues(new Uint32Array(1))[0];
    const pages = [page(serial, 0, 2, 0, [opusHead()]), page(serial, 1, 0, 0, [opusTags()])];

    // Flush the encoder delay even for an exact frame boundary. Only the EOS
    // granule trims the extra frame padding; pre-skip trims the leading delay.
    const count = Math.ceil((pcm.length + delay) / FRAME_SAMPLES);
    const frame = new Int16Array(FRAME_SAMPLES);
    const packets = [];
    for (let i = 0; i < count; i++) {
      frame.fill(0);
      const offset = i * FRAME_SAMPLES;
      frame.set(pcm.subarray(offset, offset + FRAME_SAMPLES));
      const packet = encoder.encode(frame);
      if (packet.length !== 30) throw new Error("Unexpected Opus packet size");
      packets.push(packet);
      const last = i + 1 === count;
      if (last || packets.length === PACKETS_PER_PAGE) {
        const granule = last
          ? PRE_SKIP + pcm.length * GRANULE_SCALE
          : (i + 1) * FRAME_SAMPLES * GRANULE_SCALE;
        pages.push(page(serial, pages.length, last ? 4 : 0, granule, packets));
        packets.length = 0;
      }
    }
    const blob = new Blob(pages, { type: "audio/ogg" });
    if (blob.size > MAX_BYTES) throw new Error("Recording exceeds 49152 bytes");
    return blob;
  } finally {
    encoder.free();
  }
}
