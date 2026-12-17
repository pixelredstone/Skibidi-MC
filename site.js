// Shared site data used by forums.js and admin.js.
//   - site/settings : Discord link, read-only mode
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
  discordUrl: "https://discord.gg/SHN9REN8QU",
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

export const settingsRef = doc(db, "site", "settings");
export const forumsRef = doc(db, "site", "forums");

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
