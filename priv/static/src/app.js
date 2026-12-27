import { DLinkClient } from "./dlink_client.js";

async function recipientId(key) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

export function mountClient(host) {
  const client = new DLinkClient({
    host,
    keySelf: localStorage.getItem("keySelf") || "tk-a123",
    keyPartner: localStorage.getItem("keyPartner") || "tk-b456",
    consoleElement: document.getElementById("console"),
    audioElement: document.getElementById("audioPlayback"),
  });
  let recipient = new URLSearchParams(window.location.search).get("recipient");

  function renderClient() {
    const alt = client.ac === "partner";
    document.getElementById("letter").textContent = alt ? "B" : "A";
    document.body.classList.toggle("alt", alt);
    const color = alt ? "rgb(255, 204, 0)" : "rgb(36, 69, 255)";
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", color);
  }

  async function openRecipient() {
    const { signal } = client.session;
    client.show("selecting", "Opening your inbox...");
    if (!window.isSecureContext) {
      return client.show("off", "Open the notification over HTTPS to select your inbox.");
    }
    const ids = await Promise.all([client.keySelf, client.keyPartner].map(recipientId));
    if (signal.aborted) return;
    if (!ids.includes(recipient)) {
      return client.show("needsIds", "Recipient not found on this browser [click to set client IDs]");
    }
    client.ac = ids[0] === recipient ? "self" : "partner";
    recipient = null;
    renderClient();
    return client.powerOn({ fromNotification: true });
  }

  function changeIds() {
    // Don't hold a microphone open behind a blocking prompt or reassign a
    // pending request/recording to a new recipient.
    client.powerDown();
    for (const [key, letter] of [["keySelf", "A"], ["keyPartner", "B"]]) {
      const value = prompt(`Enter new ID for ${letter}:`, client[key])?.trim();
      if (value && value !== client[key]) {
        client[key] = value;
        localStorage.setItem(key, value);
        client.show("off", `ID ${letter} changed to ${value}`);
      }
    }
    return recipient ? openRecipient() : client.powerOn();
  }

  document.getElementById("btn").addEventListener("click", () =>
    client.state === "needsIds" ? changeIds() : client.advance()
  );
  document.getElementById("switchBtn").addEventListener("click", () => {
    recipient = null;
    client.toggleClient();
    renderClient();
  });
  document.getElementById("idsBtn").addEventListener("click", changeIds);

  window.addEventListener("pagehide", () => client.powerDown());
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) return;
    if (client.state === "starting") client.powerDown();
    if (client.state === "recording") client.advance();
  });

  if (recipient) return openRecipient();
}
