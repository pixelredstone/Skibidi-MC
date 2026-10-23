// Copies text to the clipboard when the button is clicked.
const copyButton = document.getElementById("btn");

// Change this to whatever text you want to copy.
const textToCopy = "play.skibidimc.org";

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

async function updatePlayerCount() {
  try {
    // Free public status API; the address is the same one the copy button uses.
    const res = await fetch(`https://api.mcsrvstat.us/3/${textToCopy}`);
    if (!res.ok) throw new Error(`Status API returned ${res.status}`);
    const data = await res.json();
    if (data.online) {
      const players = data.players || {};
      const online = players.online ?? 0;
      const max = players.max != null ? ` / ${players.max}` : "";
      setPlayerCount("online", `${online}${max} players online`);
    } else {
      setPlayerCount("offline", "Server offline");
    }
  } catch (err) {
    console.error(err);
    setPlayerCount("unknown", "Player count unavailable");
  }
}

updatePlayerCount();
setInterval(updatePlayerCount, 60000); // refresh every minute


copyButton.addEventListener("click", async () => {
  const success = await copyText(textToCopy);
  const originalLabel = copyButton.textContent;
  copyButton.textContent = success ? "Copied!" : "Copy failed";
  setTimeout(() => {
    copyButton.textContent = originalLabel;
  }, 1500);
});
