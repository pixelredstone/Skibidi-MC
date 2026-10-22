// Shared Firebase setup used by announcements.js, forums.js and accounts.js.
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import { getFirestore } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { getAuth } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";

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
// Members sign up with a username; Firebase Auth gets a placeholder email built from it.
// The admin signs in with a real email, so any signed-in user whose email is NOT on this
// domain is treated as the admin in the UI. (Firestore rules are the real protection.)
export const USER_EMAIL_DOMAIN = "users.skibidimc.invalid";
export const usernameToEmail = (username) => `${username.toLowerCase()}@${USER_EMAIL_DOMAIN}`;
export const isMemberUser = (user) => !!user && !!user.email && user.email.endsWith("@" + USER_EMAIL_DOMAIN);
export const isAdminUser = (user) => !!user && !isMemberUser(user);
export const usernameOf = (user) => user.email.split("@")[0];
