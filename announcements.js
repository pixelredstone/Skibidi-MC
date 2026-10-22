// Announcement banner (visible to everyone) + admin login (only admin can edit it).
import {
  doc,
  onSnapshot,
  setDoc,
  deleteDoc,
  serverTimestamp,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import {
  signInWithEmailAndPassword,
  signOut,
  onAuthStateChanged,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { db, auth } from "./firebase.js";

const announcementRef = doc(db, "site", "announcement");

const banner = document.getElementById("announcement-banner");
const bannerText = document.getElementById("announcement-text");
const bannerClose = document.getElementById("announcement-close");

const adminToggle = document.getElementById("admin-toggle");
const loginForm = document.getElementById("login-form");
const loginEmail = document.getElementById("login-email");
const loginPassword = document.getElementById("login-password");
const adminPanel = document.getElementById("admin-panel");
const adminText = document.getElementById("admin-text");
const publishBtn = document.getElementById("admin-publish");
const clearBtn = document.getElementById("admin-clear");
const logoutBtn = document.getElementById("admin-logout");
const adminStatus = document.getElementById("admin-status");

let currentText = "";

// ---------- Banner (everyone) ----------
function dismissedText() {
  try {
    return localStorage.getItem("dismissedAnnouncement");
  } catch (e) {
    return null;
  }
}

onSnapshot(
  announcementRef,
  (snap) => {
    currentText = snap.exists() ? snap.data().text || "" : "";
    if (currentText && dismissedText() !== currentText) {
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

bannerClose.addEventListener("click", () => {
  banner.hidden = true;
  document.body.classList.remove("has-banner");
  try {
    localStorage.setItem("dismissedAnnouncement", currentText);
  } catch (e) {
    /* ignore */
  }
});

// ---------- Admin login ----------
adminToggle.addEventListener("click", () => {
  loginForm.hidden = !loginForm.hidden;
  if (!loginForm.hidden) loginEmail.focus();
});

loginForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  adminStatus.textContent = "";
  try {
    await signInWithEmailAndPassword(auth, loginEmail.value.trim(), loginPassword.value);
    loginPassword.value = "";
  } catch (err) {
    console.error(err);
    adminStatus.textContent = "Login failed. Check your email and password.";
  }
});

logoutBtn.addEventListener("click", () => signOut(auth));

onAuthStateChanged(auth, (user) => {
  const loggedIn = !!user;
  adminPanel.hidden = !loggedIn;
  loginForm.hidden = true;
  adminToggle.hidden = loggedIn;
  if (loggedIn) adminText.value = currentText;
});

// ---------- Admin actions (Firestore rules enforce admin-only) ----------
publishBtn.addEventListener("click", async () => {
  const text = adminText.value.trim().slice(0, 300);
  if (!text) {
    adminStatus.textContent = "Type an announcement first, or use Clear.";
    return;
  }
  publishBtn.disabled = true;
  try {
    await setDoc(announcementRef, { text, updatedAt: serverTimestamp() });
    adminStatus.textContent = "Published!";
  } catch (err) {
    console.error(err);
    adminStatus.textContent = "Couldn't publish. This account may not be the admin.";
  } finally {
    publishBtn.disabled = false;
  }
});

clearBtn.addEventListener("click", async () => {
  try {
    await deleteDoc(announcementRef);
    adminText.value = "";
    adminStatus.textContent = "Banner removed.";
  } catch (err) {
    console.error(err);
    adminStatus.textContent = "Couldn't remove. This account may not be the admin.";
  }
});
