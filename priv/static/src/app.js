import { DLinkClient } from "./dlink_client.js";

export function mountClient(host) {
  const recipient = new URLSearchParams(window.location.search).get("recipient");
  const access = new URLSearchParams(window.location.hash.slice(1)).get("access");
  const consoleElement = document.getElementById("console");
  const switchBtn = document.getElementById("switchBtn");
  const idsBtn = document.getElementById("idsBtn");
  if (recipient !== null || access !== null) {
    // Never persist the grant or fall back to another inbox on a broken link.
    window.history.replaceState(null, "", window.location.pathname);
    switchBtn.hidden = idsBtn.hidden = true;
    if (!/^[a-f0-9]{64}$/.test(recipient) || !access) {
      consoleElement.textContent = "Incomplete link. Open the latest Pushover notification.";
      return;
    }
  }

  const client = new DLinkClient({
    host,
    notification: access ? { recipient, access } : null,
    keySelf: access ? "recipient" : localStorage.getItem("keySelf") || "tk-a123",
    keyPartner: access ? "partner" : localStorage.getItem("keyPartner") || "tk-b456",
    consoleElement,
    audioElement: document.getElementById("audioPlayback"),
  });

  document.getElementById("btn").addEventListener("click", () => client.advance());
  window.addEventListener("pagehide", () => client.powerDown());
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) return;
    if (client.state === "starting") client.powerDown();
    if (client.state === "recording") client.advance();
  });

  if (access) return client.powerOn();

  switchBtn.addEventListener("click", () => {
    client.toggleClient();
    const alt = client.ac === "partner";
    document.getElementById("letter").textContent = alt ? "B" : "A";
    document.body.classList.toggle("alt", alt);
    const color = alt ? "rgb(255, 204, 0)" : "rgb(36, 69, 255)";
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", color);
  });

  idsBtn.addEventListener("click", () => {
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
    client.powerOn();
  });
}
