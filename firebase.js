// Shared Firebase setup used by announcements.js, forums.js and accounts.js.
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import { getFirestore } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { getAuth, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";

// These values are public by design; Firestore rules are what protect your data.
const firebaseConfig = {
  apiKey: "AIzaSyDmXiYJO6ymuCVtIPd1DQH3skT1qMy1SVk",
  authDomain: "skibidimc-d0087.firebaseapp.com",
  projectId: "skibidimc-d0087",
  storageBucket: "skibidimc-d0087.firebasestorage.app",
  messagingSenderId: "989479932789",
  appId: "1:989479932789:web:9cfafbe9ae7a906793393c",
  measurementId: "G-Q10540DJ34",
};

const app = initializeApp(firebaseConfig);
export const db = getFirestore(app);
export const auth = getAuth(app);

// ---------- Member accounts ----------
// !! Put your admin login email here (lowercase). Only this account sees the admin tools. !!
export const ADMIN_EMAIL = "CHANGE_ME@example.com";

// Members who skip the optional email get a placeholder address built from their username.
export const USER_EMAIL_DOMAIN = "users.skibidimc.invalid";
export const usernameToEmail = (username) => `${username.toLowerCase()}@${USER_EMAIL_DOMAIN}`;

export const isAdminUser = (user) =>
  !!user && !!user.email && user.email.toLowerCase() === ADMIN_EMAIL.toLowerCase();
export const isMemberUser = (user) => !!user && !isAdminUser(user);

// The username lives in the account's displayName (placeholder accounts also encode it in the email).
export function usernameOf(user) {
  if (!user) return "";
  if (user.displayName) return user.displayName;
  const [local, domain] = (user.email || "").split("@");
  return domain === USER_EMAIL_DOMAIN ? local : "";
}

// Like onAuthStateChanged, but also fires when accounts.js calls notifyUserChanged()
// (e.g. right after a new member's username has been saved).
const userListeners = new Set();
export function onUserChanged(callback) {
  userListeners.add(callback);
  return onAuthStateChanged(auth, callback);
}
export function notifyUserChanged() {
  userListeners.forEach((cb) => cb(auth.currentUser));
}
