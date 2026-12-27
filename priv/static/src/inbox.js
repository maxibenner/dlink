const TIMEOUT_MS = 15000;
const MAX_JSON = 4096;
// Older messages can be uncompressed WAV, even with an audio/ogg header.
const MAX_DOWNLOAD = 8 * 1024 * 1024;

async function readBody(response, limit) {
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Empty response");
  const chunks = [];
  let size = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) throw new Error("Response too large");
    chunks.push(value);
  }
  return new Blob(chunks);
}

async function audioBlob(blob) {
  const header = String.fromCharCode(...new Uint8Array(await blob.slice(0, 12).arrayBuffer()));
  if (header.startsWith("OggS")) return blob.slice(0, blob.size, "audio/ogg");
  if (header.startsWith("RIFF") && header.slice(8) === "WAVE") {
    return blob.slice(0, blob.size, "audio/wav");
  }
  throw new Error("Expected an Ogg or WAV message");
}

export async function request(url, session, { method = "GET", body, headers, download = false } = {}) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  const timer = setTimeout(() => controller.abort(new Error("Request timed out")), TIMEOUT_MS);
  session.addEventListener("abort", abort, { once: true });
  try {
    const response = await fetch(url, {
      method,
      headers,
      body,
      signal: controller.signal,
      cache: "no-store",
      redirect: "error",
    });
    if (!response.ok) throw Object.assign(new Error(`HTTP ${response.status}`), { status: response.status });
    // Keep the deadline active through the entire body, not just the headers.
    const blob = await readBody(response, download ? MAX_DOWNLOAD : MAX_JSON);
    if (download) return await audioBlob(blob);
    return JSON.parse(await blob.text());
  } catch (error) {
    controller.signal.throwIfAborted();
    abort(); // cancel any unread body on HTTP or size errors
    if (error instanceof SyntaxError) throw new Error("Invalid JSON response");
    throw error;
  } finally {
    clearTimeout(timer);
    session.removeEventListener("abort", abort);
  }
}
