// Home page: copy button, player count, Discord link and welcome text.
// The server address, Discord link and welcome text come from the admin panel (Firestore).
import { onSettings, DEFAULT_SETTINGS } from "./site.js";

const copyButton = document.getElementById("btn");
const greeting = document.getElementById("greeting");
const discordBtn = document.getElementById("discord-btn");

let serverAddress = DEFAULT_SETTINGS.serverAddress;

async function copyText(text) {
  try {
    // Modern way (needs HTTPS or localhost)
    await navigator.clipboard.writeText(text);
    return true;
  } catch (err) {
    // Fallback for older browsers / non-secure contexts
    const temp = document.createElement("textarea");
    temp.value = text;
    temp.style.position = "fixed";
    temp.style.opacity = "0";
    document.body.appendChild(temp);
    temp.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(temp);
    return ok;
  }
}

// ---------- Online player count ----------
const playerCountEl = document.getElementById("player-count");
const playerCountText = document.getElementById("player-count-text");

function setPlayerCount(state, text) {
  playerCountEl.dataset.state = state;
  playerCountText.textContent = text;
}

// Both APIs return { online, players: { online, max } }.
// mcstatus.io caches for ~1 minute; mcsrvstat.us (5 minutes) is only a backup.
function statusApis(address) {
  return [
    `https://api.mcstatus.io/v2/status/java/${address}`,
    `https://api.mcsrvstat.us/3/${address}`,
  ];
}

async function fetchStatus(address) {
  let lastError;
  for (const url of statusApis(address)) {
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`Status API returned ${res.status}`);
      return await res.json();
    } catch (err) {
      lastError = err;
      console.error(err);
    }
  }
  throw lastError;
}

let requestId = 0; // ignore answers for an address that has since been changed

async function updatePlayerCount() {
  const id = ++requestId;
  try {
    const data = await fetchStatus(serverAddress);
    if (id !== requestId) return;
    if (data.online) {
      const players = data.players || {};
      const online = players.online ?? 0;
      const max = players.max != null ? ` / ${players.max}` : "";
      setPlayerCount("online", `${online}${max} players online`);
    } else {
      setPlayerCount("offline", "Server offline");
    }
  } catch (err) {
    if (id !== requestId) return;
    setPlayerCount("unknown", "Player count unavailable");
  }
}

setInterval(updatePlayerCount, 60 * 1000); // refresh every minute

// ---------- Live settings ----------
let firstLoad = true;
onSettings((s) => {
  const addressChanged = s.serverAddress !== serverAddress;
  serverAddress = s.serverAddress;

  greeting.textContent = s.welcomeText;
  if (/^https?:\/\//i.test(s.discordUrl)) discordBtn.href = s.discordUrl;

  if (firstLoad || addressChanged) {
    firstLoad = false;
    setPlayerCount("loading", "Checking server…");
    updatePlayerCount();
  }
});

copyButton.addEventListener("click", async () => {
  const success = await copyText(serverAddress);
  const originalLabel = copyButton.textContent;
  copyButton.textContent = success ? "Copied!" : "Copy failed";
  setTimeout(() => {
    copyButton.textContent = originalLabel;
  }, 1500);
});
