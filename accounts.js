// Member accounts: users pick a username + password to sign up / log in.
// Firebase Auth needs an email, so the username is mapped to a private
// placeholder address (see usernameToEmail in firebase.js). Usernames are saved in lowercase.
import {
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  signOut,
  onAuthStateChanged,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { auth, usernameToEmail, isMemberUser, usernameOf } from "./firebase.js";

const toggleBtn = document.getElementById("account-toggle");
const form = document.getElementById("account-form");
const title = document.getElementById("account-title");
const usernameInput = document.getElementById("account-username");
const passwordInput = document.getElementById("account-password");
const submitBtn = document.getElementById("account-submit");
const switchBtn = document.getElementById("account-switch");
const statusEl = document.getElementById("account-status");
const bar = document.getElementById("account-bar");
const nameEl = document.getElementById("account-name");
const logoutBtn = document.getElementById("account-logout");

const USERNAME_RE = /^[A-Za-z0-9_]{3,20}$/;
let signingUp = false;

function setMode(signUp) {
  signingUp = signUp;
  title.textContent = signUp ? "Create account" : "Log in";
  submitBtn.textContent = signUp ? "Sign up" : "Log in";
  switchBtn.textContent = signUp ? "Already have an account? Log in" : "Need an account? Sign up";
  passwordInput.autocomplete = signUp ? "new-password" : "current-password";
  statusEl.textContent = "";
}

function friendlyError(err) {
  switch (err.code) {
    case "auth/email-already-in-use":
      return "That username is already taken.";
    case "auth/invalid-credential":
    case "auth/user-not-found":
    case "auth/wrong-password":
    case "auth/invalid-email":
      return "Wrong username or password.";
    case "auth/weak-password":
      return "Password must be at least 6 characters.";
    case "auth/too-many-requests":
      return "Too many attempts. Try again in a few minutes.";
    default:
      return "Something went wrong. Try again.";
  }
}

toggleBtn.addEventListener("click", () => {
  form.hidden = !form.hidden;
  if (!form.hidden) usernameInput.focus();
});

switchBtn.addEventListener("click", () => setMode(!signingUp));

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  statusEl.textContent = "";
  const username = usernameInput.value.trim();
  const password = passwordInput.value;

  if (!USERNAME_RE.test(username)) {
    statusEl.textContent = "Username: 3-20 characters, letters, numbers, and underscores only.";
    return;
  }
  if (signingUp && password.length < 6) {
    statusEl.textContent = "Password must be at least 6 characters.";
    return;
  }

  submitBtn.disabled = true;
  try {
    const email = usernameToEmail(username);
    if (signingUp) await createUserWithEmailAndPassword(auth, email, password);
    else await signInWithEmailAndPassword(auth, email, password);
    passwordInput.value = "";
    usernameInput.value = "";
  } catch (err) {
    console.error(err);
    statusEl.textContent = friendlyError(err);
  } finally {
    submitBtn.disabled = false;
  }
});

logoutBtn.addEventListener("click", () => signOut(auth));

onAuthStateChanged(auth, (user) => {
  const member = isMemberUser(user);
  bar.hidden = !member;
  toggleBtn.hidden = member;
  form.hidden = true;
  if (member) nameEl.textContent = usernameOf(user);
});

setMode(false);
