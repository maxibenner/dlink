import { DLinkClient } from "./dlink_client.js";

export function mountClient(host) {
  const client = new DLinkClient({
    host,
    keySelf: localStorage.getItem("keySelf") || "tk-a123",
    keyPartner: localStorage.getItem("keyPartner") || "tk-b456",
    consoleElement: document.getElementById("console"),
    audioElement: document.getElementById("audioPlayback"),
  });

  document.getElementById("btn").addEventListener("click", () => client.advance());
  document.getElementById("switchBtn").addEventListener("click", () => {
    client.toggleClient();
    const alt = client.ac === "partner";
    document.getElementById("letter").textContent = alt ? "B" : "A";
    document.body.classList.toggle("alt", alt);
    const color = alt ? "rgb(36, 69, 255)" : "rgb(255, 204, 0)";
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", color);
  });

  document.getElementById("idsBtn").addEventListener("click", () => {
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

  window.addEventListener("pagehide", () => client.powerDown());
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) return;
    if (client.state === "starting") client.powerDown();
    if (client.state === "recording") client.advance();
  });
}
