// Announcement banner (visible to everyone).
// The admin logs in through the normal account login (using their email) and then gets
// an editor panel here. The panel can be minimized into a small button.
import {
  doc,
  onSnapshot,
  setDoc,
  deleteDoc,
  serverTimestamp,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { db, auth, isAdminUser } from "./firebase.js";

const announcementRef = doc(db, "site", "announcement");

const banner = document.getElementById("announcement-banner");
const bannerText = document.getElementById("announcement-text");

const adminPanel = document.getElementById("admin-panel");
const adminMinimize = document.getElementById("admin-minimize");
const adminExpand = document.getElementById("admin-minimized");
const adminText = document.getElementById("admin-text");
const publishBtn = document.getElementById("admin-publish");
const clearBtn = document.getElementById("admin-clear");
const adminStatus = document.getElementById("admin-status");

let currentText = "";

// Admin messages disappear on their own after a few seconds.
let statusTimer;
function setStatus(text) {
  adminStatus.textContent = text;
  clearTimeout(statusTimer);
  if (text) statusTimer = setTimeout(() => (adminStatus.textContent = ""), 5000);
}

// ---------- Banner (everyone) ----------
onSnapshot(
  announcementRef,
  (snap) => {
    currentText = snap.exists() ? snap.data().text || "" : "";
    if (currentText) {
      bannerText.textContent = currentText; // textContent => safe from HTML injection
      banner.hidden = false;
      document.body.classList.add("has-banner");
    } else {
      banner.hidden = true;
      document.body.classList.remove("has-banner");
    }
  },
  (err) => console.error(err)
);

// ---------- Editor panel (admin only, minimizable) ----------
function loadMinimized() {
  try {
    return localStorage.getItem("adminPanelMinimized") === "1";
  } catch (e) {
    return false;
  }
}

function saveMinimized(value) {
  try {
    localStorage.setItem("adminPanelMinimized", value ? "1" : "0");
  } catch (e) {
    /* ignore */
  }
}

let isAdmin = false;
let minimized = loadMinimized();

function updatePanel() {
  adminPanel.hidden = !isAdmin || minimized;
  adminExpand.hidden = !isAdmin || !minimized;
}

adminMinimize.addEventListener("click", () => {
  minimized = true;
  saveMinimized(true);
  updatePanel();
});

adminExpand.addEventListener("click", () => {
  minimized = false;
  saveMinimized(false);
  updatePanel();
});

onAuthStateChanged(auth, (user) => {
  const wasAdmin = isAdmin;
  isAdmin = isAdminUser(user);
  if (isAdmin && !wasAdmin) adminText.value = currentText;
  updatePanel();
});

// ---------- Admin actions (Firestore rules enforce admin-only) ----------
publishBtn.addEventListener("click", async () => {
  const text = adminText.value.trim().slice(0, 300);
  if (!text) {
    setStatus("Type an announcement first, or use Remove banner.");
    return;
  }
  publishBtn.disabled = true;
  try {
    await setDoc(announcementRef, { text, updatedAt: serverTimestamp() });
    setStatus("Published!");
  } catch (err) {
    console.error(err);
    setStatus("Couldn't publish. This account may not be the admin.");
  } finally {
    publishBtn.disabled = false;
  }
});

clearBtn.addEventListener("click", async () => {
  try {
    await deleteDoc(announcementRef);
    adminText.value = "";
    setStatus("Banner removed.");
  } catch (err) {
    console.error(err);
    setStatus("Couldn't remove. This account may not be the admin.");
  }
});
