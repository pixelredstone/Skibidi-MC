// Shared site data used by script.js, forums.js and admin.js.
//   - site/settings : server address, Discord link, welcome text, read-only mode
//   - site/forums   : the list of forums (order = display order)
//   - site/join     : the "How to join" page (version, mod loader, modpack link, steps, mod list)
//   - banned/<uid>  : members who are muted (can't post)
import {
  doc,
  collection,
  getDoc,
  getDocs,
  deleteDoc,
  onSnapshot,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { db, auth, isAdminUser } from "./firebase.js";

export const DEFAULT_SETTINGS = {
  serverAddress: "play.skibidimc.org",
  discordUrl: "https://discord.gg/SHN9REN8QU",
  welcomeText: "Hello! Welcome to Skibidi MC",
  readOnly: false,
  readOnlyMessage: "",
};

export const DEFAULT_FORUMS = [
  { id: "general", name: "General" },
  { id: "showcases", name: "Showcases" },
  { id: "development", name: "Development" },
  { id: "bug-reports", name: "Bug Reports" },
  { id: "off-topic", name: "Off-topic" },
];

// Shown on the How to join page until the admin saves their own info in the Join tab.
export const DEFAULT_JOIN = {
  version: "",
  loader: "Fabric",
  modpackUrl: "",
  steps:
    "1. Install Minecraft Java Edition at the version shown above.\n" +
    "2. Install the mod loader for that version.\n" +
    "3. Download the mods listed below and put them in your mods folder.\n" +
    "4. Add the server address in Multiplayer and join.",
  mods: [], // each: { name, url, optional }
};

export const settingsRef = doc(db, "site", "settings");
export const forumsRef = doc(db, "site", "forums");
export const joinRef = doc(db, "site", "join");

// ---------- Settings ----------
let settings = { ...DEFAULT_SETTINGS };
let settingsLoaded = false;
const settingsListeners = new Set();

onSnapshot(
  settingsRef,
  (snap) => {
    settings = { ...DEFAULT_SETTINGS, ...(snap.exists() ? snap.data() : {}) };
    settingsLoaded = true;
    settingsListeners.forEach((cb) => cb(settings));
  },
  (err) => {
    console.error(err);
    settingsLoaded = true; // fall back to the defaults
    settingsListeners.forEach((cb) => cb(settings));
  }
);

export const getSettings = () => settings;

// Calls cb(settings) once the settings have loaded, then again on every change.
export function onSettings(cb) {
  settingsListeners.add(cb);
  if (settingsLoaded) cb(settings);
  return () => settingsListeners.delete(cb);
}

// ---------- Forums list ----------
let forums = DEFAULT_FORUMS;
let forumsLoaded = false;
const forumListeners = new Set();

function cleanForums(data) {
  const list = data && Array.isArray(data.list) ? data.list : null;
  if (!list) return DEFAULT_FORUMS;
  const clean = list
    .filter((f) => f && typeof f.id === "string" && f.id && typeof f.name === "string" && f.name)
    .map((f) => ({ id: f.id, name: f.name }));
  return clean.length ? clean : DEFAULT_FORUMS;
}

onSnapshot(
  forumsRef,
  (snap) => {
    forums = snap.exists() ? cleanForums(snap.data()) : DEFAULT_FORUMS;
    forumsLoaded = true;
    forumListeners.forEach((cb) => cb(forums));
  },
  (err) => {
    console.error(err);
    forumsLoaded = true;
    forumListeners.forEach((cb) => cb(forums));
  }
);

export const getForums = () => forums;

export function onForums(cb) {
  forumListeners.add(cb);
  if (forumsLoaded) cb(forums);
  return () => forumListeners.delete(cb);
}

// ---------- How to join info ----------
let join = DEFAULT_JOIN;
let joinLoaded = false;
const joinListeners = new Set();

const isHttp = (u) => typeof u === "string" && /^https?:\/\//i.test(u);

function cleanJoin(data) {
  const d = data || {};
  const text = (v, max) => (typeof v === "string" ? v.trim().slice(0, max) : "");
  const mods = Array.isArray(d.mods)
    ? d.mods
        .filter((m) => m && typeof m.name === "string" && m.name.trim())
        .map((m) => ({
          name: m.name.trim().slice(0, 60),
          url: isHttp(m.url) ? m.url : "",
          optional: !!m.optional,
        }))
    : [];
  return {
    version: text(d.version, 30),
    loader: text(d.loader, 40),
    modpackUrl: isHttp(d.modpackUrl) ? d.modpackUrl : "",
    steps: typeof d.steps === "string" ? d.steps.slice(0, 1500) : DEFAULT_JOIN.steps,
    mods,
  };
}

onSnapshot(
  joinRef,
  (snap) => {
    join = snap.exists() ? cleanJoin(snap.data()) : DEFAULT_JOIN;
    joinLoaded = true;
    joinListeners.forEach((cb) => cb(join));
  },
  (err) => {
    console.error(err);
    joinLoaded = true;
    joinListeners.forEach((cb) => cb(join));
  }
);

export const getJoin = () => join;

// Calls cb(join) once the info has loaded, then again on every change.
export function onJoin(cb) {
  joinListeners.add(cb);
  if (joinLoaded) cb(join);
  return () => joinListeners.delete(cb);
}

// ---------- Muted state of the signed-in member ----------
let muted = false;
let unsubMuted = null;
const mutedListeners = new Set();

function setMuted(value) {
  if (muted === value) return;
  muted = value;
  mutedListeners.forEach((cb) => cb(muted));
}

onAuthStateChanged(auth, (user) => {
  if (unsubMuted) {
    unsubMuted();
    unsubMuted = null;
  }
  setMuted(false);
  if (user && !isAdminUser(user)) {
    unsubMuted = onSnapshot(
      doc(db, "banned", user.uid),
      (snap) => setMuted(snap.exists()),
      () => setMuted(false)
    );
  }
});

export function onMutedChanged(cb) {
  mutedListeners.add(cb);
  return () => mutedListeners.delete(cb);
}

// Returns a message explaining why this user can't post right now, or "" if they can.
// (The Firestore rules enforce the same things; this just gives a friendly message.)
export function postingBlockReason(user) {
  if (!user || isAdminUser(user)) return "";
  if (settings.readOnly) {
    return settings.readOnlyMessage || "Posting is turned off right now. You can still read everything.";
  }
  if (muted) return "Your account has been muted, so you can't post.";
  return "";
}

// ---------- Shared actions ----------
// Deletes a picture document (admin only). Never throws: a missing picture isn't a problem.
export async function deleteImage(id) {
  if (!id) return;
  try {
    await deleteDoc(doc(db, "images", id));
  } catch (err) {
    console.error(err);
  }
}

// Deletes a thread, its replies, and every picture attached to them.
export async function deleteThread(id) {
  const threadSnap = await getDoc(doc(db, "threads", id));
  const replies = await getDocs(collection(db, "threads", id, "replies"));
  const imageIds = replies.docs.map((r) => r.data().imageId);
  if (threadSnap.exists()) imageIds.push(threadSnap.data().imageId);
  await Promise.all(replies.docs.map((r) => deleteDoc(r.ref)));
  await Promise.all(imageIds.map(deleteImage));
  await deleteDoc(doc(db, "threads", id));
}

// Copies text to the clipboard. Returns true on success.
export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text); // needs HTTPS or localhost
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

// ---------- Word filter ----------
// Reads /site/wordfilter { pattern: "word|other word" } (same list the Firestore rules use).
export const wordFilterRef = doc(db, "site", "wordfilter");
let filterPattern = "";

onSnapshot(
  wordFilterRef,
  (snap) => {
    const p = snap.exists() ? snap.data().pattern : "";
    filterPattern = typeof p === "string" ? p : "";
  },
  (err) => console.error(err)
);

// Default: whole-word match (for posts). { inside: true }: also matches inside longer text (for usernames).
export function containsBlockedWord(text, { inside = false } = {}) {
  if (!filterPattern) return false;
  const lower = String(text).toLowerCase();
  try {
    if (inside) {
      return new RegExp(`(${filterPattern})`).test(lower.replace(/[^a-z0-9]+/g, ""));
    }
    return new RegExp(`(?:^| )(${filterPattern})(?: |$)`).test(lower.replace(/[^a-z0-9]+/g, " "));
  } catch (err) {
    console.error(err);
    return false;
  }
}

// Keeps the header's Discord link in step with the admin panel.
onSettings((s) => {
  const link = document.getElementById("discord-btn");
  if (link && /^https?:\/\//i.test(s.discordUrl)) link.href = s.discordUrl;
});
