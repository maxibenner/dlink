import { request } from "./inbox.js";
import { startRecording } from "./microphone.js";
import { encodeOpus, MAX_BYTES, MAX_SECONDS } from "./opus.js";

async function play(audio, blob, signal) {
  const url = URL.createObjectURL(blob);
  let cancel;
  try {
    await new Promise((resolve, reject) => {
      cancel = () => reject(signal.reason);
      signal.addEventListener("abort", cancel, { once: true });
      audio.onended = resolve;
      audio.onerror = () => reject(new Error("Cannot play this audio format"));
      audio.onpause = () => {
        if (!audio.ended) reject(new Error("Playback interrupted"));
      };
      audio.src = url;
      audio.play().catch(reject);
    });
  } finally {
    signal.removeEventListener("abort", cancel);
    audio.onended = audio.onerror = audio.onpause = null;
    audio.pause();
    audio.removeAttribute("src");
    audio.load();
    URL.revokeObjectURL(url);
  }
}

export class DLinkClient {
  constructor({ keySelf, keyPartner, host, consoleElement, audioElement, notification }) {
    this.keySelf = keySelf;
    this.keyPartner = keyPartner;
    this.host = host;
    this.notification = notification;
    this.console = consoleElement;
    this.audio = audioElement;
    this.ac = "self";
    this.state = "off";
    this.session = new AbortController();
  }

  get own() {
    return this.ac === "self" ? this.keySelf : this.keyPartner;
  }

  get partner() {
    return this.ac === "self" ? this.keyPartner : this.keySelf;
  }

  inbox(owner) {
    const base = this.notification ? `/v1/notification/${this.notification.recipient}` : "/v1";
    return `${this.host}${base}/${encodeURIComponent(owner)}/inbox`;
  }

  request(url, signal, options = {}) {
    const headers = {};
    if (this.notification) headers.Authorization = `Bearer ${this.notification.access}`;
    else if (options.method === "POST") headers["X-Dlink-Sender"] = this.own;
    return request(url, signal, { ...options, headers });
  }

  show(state, message) {
    this.state = state;
    this.console.textContent += `>> ${new Date().toISOString()}\n${message}\n\n`;
    this.console.scrollTop = this.console.scrollHeight;
  }

  powerOn() {
    return this.promptOrContinue("idle", `Client: ${this.own}`, "check your inbox");
  }

  // Only skip prompts for reads, never playback, deletion or recording.
  promptOrContinue(state, message, action) {
    if (!this.notification) return this.show(state, `${message} [click to ${action}]`);
    this.show(state, message);
    return this.advance();
  }

  powerDown() {
    this.session.abort();
    this.session = new AbortController();
    this.stopRecording = null;
    this.audioBlob = null;
    this.console.textContent = "";
    this.state = "off";
  }

  toggleClient() {
    this.powerDown();
    this.ac = this.ac === "self" ? "partner" : "self";
    this.show("idle", `Switched to client ${this.own} [click to check your inbox]`);
  }

  // Busy states don't accept another click. A failure restores the action
  // that failed, including the original blob for a playback or upload retry.
  async advance(captureError) {
    const { signal } = this.session;
    const previous = this.state;
    try {
      switch (previous) {
        case "off":
          return this.powerOn();
        case "idle":
        case "readyToCheckPartner":
          return await this.checkInbox(previous === "idle", signal);
        case "readyToDownload": {
          this.show("downloading", "Downloading message...");
          const blob = await this.request(`${this.inbox(this.own)}/message`, signal, { download: true });
          signal.throwIfAborted();
          this.audioBlob = blob;
          return this.show("readyToPlay", "Download complete [click to play]");
        }
        case "readyToPlay": {
          this.show("playing", "Playing message...");
          await play(this.audio, this.audioBlob, signal);
          signal.throwIfAborted();
          const action = this.notification ? "delete message and prepare reply" : "delete message from server";
          return this.show("readyToDelete", `Playback ended [click to ${action}]`);
        }
        case "readyToDelete": {
          this.show("deleting", "Deleting message...");
          const deleted = await this.request(`${this.inbox(this.own)}/message`, signal, { method: "DELETE" });
          signal.throwIfAborted();
          if (typeof deleted !== "boolean") throw new Error("Invalid delete response");
          this.audioBlob = null;
          const status = deleted ? "Message deleted" : "Message already gone";
          return this.promptOrContinue("readyToCheckPartner", status, "check your partner's inbox");
        }
        case "readyToRecord": {
          this.show("starting", "Waiting for microphone...");
          const stop = await startRecording(signal, (error) => {
            if (!signal.aborted && this.state === "recording") this.advance(error);
          });
          signal.throwIfAborted();
          this.stopRecording = stop;
          return this.show("recording", `Recording started... [click to stop, ${MAX_SECONDS}s max]`);
        }
        case "recording": {
          this.show("encoding", "Recording stopped. Encoding...");
          const stop = this.stopRecording;
          this.stopRecording = null;
          const pcm = await stop(captureError);
          signal.throwIfAborted();
          const blob = await encodeOpus(pcm);
          signal.throwIfAborted();
          this.audioBlob = blob;
          return this.show("recorded", "Recording ready [click to upload]");
        }
        case "recorded":
          return await this.upload(signal);
        case "readyToPowerDown":
          return this.powerDown();
      }
    } catch (error) {
      if (signal.aborted) return;
      if (this.notification && [401, 409, 410].includes(error.status)) {
        const reason = {
          401: "This link is invalid or expired.",
          409: "No reply address. Set PUSHOVER_PARTNER_ID on the server for this device.",
          410: "Message replaced. Open the latest notification.",
        }[error.status];
        return this.show("readyToPowerDown", `${reason} [click to power down]`);
      }
      const retry = previous === "recording" ? "readyToRecord" : previous;
      this.show(retry, `Error: ${error.message} [click to retry]`);
    }
  }

  async checkInbox(own, signal) {
    this.show("checking", own ? "Checking your inbox..." : "Checking your partner's inbox...");
    const full = await this.request(this.inbox(own ? this.own : this.partner), signal);
    signal.throwIfAborted();
    if (typeof full !== "boolean") throw new Error("Invalid inbox response");
    if (own) {
      if (full) {
        return this.promptOrContinue("readyToDownload", "You have a new message", "download");
      } else {
        this.show("readyToCheckPartner", "Your inbox is empty [click to check your partner's inbox]");
      }
    } else if (full) {
      this.show(
        "readyToPowerDown",
        "Your partner's inbox is full. Please wait for them to download it [click to power down]"
      );
    } else {
      this.show("readyToRecord", "Your partner's inbox is empty [click to record]");
    }
  }

  async upload(signal) {
    const body = this.audioBlob;
    if (!body?.size || body.size > MAX_BYTES || body.type !== "audio/ogg") {
      throw new Error("Invalid recording");
    }
    this.show("uploading", "Uploading message...");
    const result = await this.request(`${this.inbox(this.partner)}/message`, signal, { method: "POST", body });
    signal.throwIfAborted();
    if (result?.to !== this.partner || result.bytes !== body.size) {
      throw new Error("Upload not confirmed");
    }
    this.audioBlob = null;
    this.show("readyToPowerDown", "Upload complete [click to power down]");
  }
}
