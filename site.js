// Shared site data used by script.js, forums.js and admin.js.
//   - site/settings : server address, Discord link, welcome text, read-only mode
//   - site/forums   : the list of forums (order = display order)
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
  { id: "general", icon: "💬", name: "General", desc: "Talk about anything Skibidi MC." },
  { id: "showcases", icon: "🖼️", name: "Showcases", desc: "Show off your builds, screenshots, and creations." },
  { id: "development", icon: "🛠️", name: "Development", desc: "Mods, datapacks, tools, and server development." },
  { id: "bug-reports", icon: "🐞", name: "Bug Reports", desc: "Found something broken? Tell us here." },
  { id: "off-topic", icon: "🎲", name: "Off-topic", desc: "Everything else." },
];

export const settingsRef = doc(db, "site", "settings");
export const forumsRef = doc(db, "site", "forums");
export const wordFilterRef = doc(db, "site", "wordfilter");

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
    .map((f) => ({
      id: f.id,
      icon: typeof f.icon === "string" && f.icon ? f.icon : "💬",
      name: f.name,
      desc: typeof f.desc === "string" ? f.desc : "",
    }));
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

// ---------- Word filter ----------
// The admin edits the list in the admin panel (Filter tab). It is stored as
//   { words: ["word", ...], pattern: "word|other word" }
// The Firestore rules read `pattern` and reject posts containing a listed word, so the
// check can't be skipped. The browser runs the same check first to show a friendly message.
let blockedWords = [];
const wordFilterListeners = new Set();

// Lowercase, keep only a-z and 0-9, everything else becomes a single space.
// (The Firestore rules normalize text the same way.)
export const normalizeText = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

onSnapshot(
  wordFilterRef,
  (snap) => {
    const list = snap.exists() && Array.isArray(snap.data().words) ? snap.data().words : [];
    blockedWords = list.map(normalizeText).filter((w) => w.length >= 2);
    wordFilterListeners.forEach((cb) => cb(blockedWords));
  },
  (err) => console.error(err)
);

export const getBlockedWords = () => blockedWords;

export function onWordFilter(cb) {
  wordFilterListeners.add(cb);
  cb(blockedWords);
  return () => wordFilterListeners.delete(cb);
}

// True if `text` contains a blocked word (whole words only, so "class" is fine if "ass" is blocked).
// With { inside: true } a blocked word also counts inside other words (used for usernames).
export function containsBlockedWord(text, { inside = false } = {}) {
  if (!blockedWords.length) return false;
  const norm = normalizeText(text);
  if (inside) {
    const squashed = norm.replace(/ /g, "");
    return blockedWords.some((w) => squashed.includes(w.replace(/ /g, "")));
  }
  const padded = ` ${norm} `;
  return blockedWords.some((w) => padded.includes(` ${w} `));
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
// Removes a post's picture (stored in the "images" collection). Failures are ignored.
export async function deleteImage(imageId) {
  if (!imageId) return;
  try {
    await deleteDoc(doc(db, "images", imageId));
  } catch (err) {
    console.error(err);
  }
}

export async function deleteThread(id) {
  const threadRef = doc(db, "threads", id);
  const [thread, replies] = await Promise.all([getDoc(threadRef), getDocs(collection(db, "threads", id, "replies"))]);
  const imageIds = [];
  if (thread.exists() && thread.data().imageId) imageIds.push(thread.data().imageId);
  replies.docs.forEach((r) => r.data().imageId && imageIds.push(r.data().imageId));

  await Promise.all(replies.docs.map((r) => deleteDoc(r.ref)));
  await deleteDoc(threadRef);
  await Promise.all(imageIds.map(deleteImage));
}
