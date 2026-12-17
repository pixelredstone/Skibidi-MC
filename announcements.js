// Announcement banner (visible to everyone).
// The banner has a type (info / warning / event), an optional link button and an optional
// expiry time. The editor lives in the admin panel (admin.js).
import { doc, onSnapshot } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { db } from "./firebase.js";

const announcementRef = doc(db, "site", "announcement");

const banner = document.getElementById("announcement-banner");
const bannerText = document.getElementById("announcement-text");

const linkEl = document.createElement("a");
linkEl.className = "link-button announcement-link";
linkEl.target = "_blank";
linkEl.rel = "noopener noreferrer";
linkEl.hidden = true;
banner.appendChild(linkEl);

// Close button. Dismissals are remembered per announcement, so a new or edited banner shows again.
const closeEl = document.createElement("button");
closeEl.type = "button";
closeEl.className = "announcement-close";
closeEl.setAttribute("aria-label", "Dismiss announcement");
closeEl.textContent = "\u00d7";
banner.appendChild(closeEl);

const DISMISS_KEY = "dismissedAnnouncement";
// updatedAt changes every time the admin publishes, so publishing again always shows the banner again.
const millis = (t) => (t && t.toMillis ? t.toMillis() : "");
const keyOf = (a) => [a.text, a.type, a.linkUrl, a.linkLabel, millis(a.expiresAt), millis(a.updatedAt)].join("|");

function isDismissed(a) {
  try {
    return localStorage.getItem(DISMISS_KEY) === keyOf(a);
  } catch (e) {
    return false;
  }
}

closeEl.addEventListener("click", () => {
  try {
    if (current) localStorage.setItem(DISMISS_KEY, keyOf(current));
  } catch (e) {
    /* storage unavailable: the banner just hides until the next visit */
  }
  banner.hidden = true;
  document.body.classList.remove("has-banner");
});

const TYPES = ["info", "warning", "event"];
const MAX_TIMEOUT = 2 ** 31 - 1;

let current = null;
let timer;

function render() {
  clearTimeout(timer);
  const expires = current && current.expiresAt ? current.expiresAt.toMillis() : null;
  const active = current && current.text && (!expires || expires > Date.now()) && !isDismissed(current);

  if (!active) {
    banner.hidden = true;
    document.body.classList.remove("has-banner");
    return;
  }

  bannerText.textContent = current.text; // textContent => safe from HTML injection
  banner.dataset.type = TYPES.includes(current.type) ? current.type : "info";

  if (current.linkUrl && /^https?:\/\//i.test(current.linkUrl)) {
    linkEl.href = current.linkUrl;
    linkEl.textContent = current.linkLabel || "Join now";
    linkEl.hidden = false;
  } else {
    linkEl.hidden = true;
  }

  banner.hidden = false;
  document.body.classList.add("has-banner");

  // Hide the banner by itself when it expires, even if the page stays open.
  if (expires) timer = setTimeout(render, Math.min(expires - Date.now() + 500, MAX_TIMEOUT));
}

onSnapshot(
  announcementRef,
  (snap) => {
    current = snap.exists() ? snap.data() : null;
    render();
  },
  (err) => console.error(err)
);
