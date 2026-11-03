// How to join page: server address, version, mod loader, steps and the mod list.
// The address comes from the admin panel's Settings tab; everything else comes from its Join tab.
import { getSettings, getJoin, onSettings, onJoin, copyText } from "./site.js";

const view = document.getElementById("join-view");

let haveSettings = false;
let haveJoin = false;

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text; // textContent => safe from HTML injection
  return node;
}

function section(title) {
  const s = el("section", "join-section");
  s.append(el("h2", null, title));
  return s;
}

function externalLink(className, href, text) {
  const a = el("a", className, text);
  a.href = href;
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  return a;
}

function render() {
  if (!haveSettings || !haveJoin) return;
  const { serverAddress } = getSettings();
  const j = getJoin();
  view.textContent = "";

  // Server info
  const info = section("Server info");
  const facts = el("dl", "join-facts");

  const copyBtn = el("button", "small-btn", "Copy");
  copyBtn.type = "button";
  copyBtn.addEventListener("click", async () => {
    const ok = await copyText(getSettings().serverAddress);
    copyBtn.textContent = ok ? "Copied!" : "Copy failed";
    setTimeout(() => {
      copyBtn.textContent = "Copy";
    }, 1500);
  });
  const address = el("dd");
  address.append(el("code", "join-code", serverAddress), copyBtn);

  facts.append(
    el("dt", null, "Address"),
    address,
    el("dt", null, "Minecraft"),
    el("dd", null, j.version || "Not set yet"),
    el("dt", null, "Mod loader"),
    el("dd", null, j.loader || "Not set yet")
  );
  info.append(facts);
  view.append(info);

  // Steps
  if (j.steps) {
    const steps = section("Steps");
    steps.append(el("p", "join-steps", j.steps));
    view.append(steps);
  }

  // Modpack download + mod list
  const mods = section("Mods");
  if (j.modpackUrl) {
    const dl = externalLink("link-button join-download", j.modpackUrl, "Download modpack");
    mods.append(dl);
  }
  if (j.mods.length) {
    const list = el("ul", "mod-list");
    for (const m of j.mods) {
      const li = el("li", "mod-item");
      li.append(m.url ? externalLink("mod-name", m.url, m.name) : el("span", "mod-name", m.name));
      if (m.optional) li.append(el("span", "mod-tag", "optional"));
      list.append(li);
    }
    mods.append(list);
  } else if (!j.modpackUrl) {
    mods.append(el("p", "join-empty", "No mods are listed."));
  }
  view.append(mods);
}

onSettings(() => {
  haveSettings = true;
  render();
});

onJoin(() => {
  haveJoin = true;
  render();
});
