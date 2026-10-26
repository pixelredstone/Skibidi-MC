// Member accounts: sign up, log in, and reset a forgotten password.
//
// - Sign up with a username + password. An email is optional.
//     * With an email: that email is the login (log in with the email) and enables password resets.
//     * Without one: Firebase gets a placeholder address built from the username (no resets possible).
// - Usernames are unique: signing up claims /usernames/<name> in Firestore.
// - "Forgot password?" sends Firebase's built-in reset email to the address on the account.
import {
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  sendPasswordResetEmail,
  updateProfile,
  deleteUser,
  signOut,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  doc,
  getDoc,
  writeBatch,
  serverTimestamp,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { containsBlockedWord } from "./site.js";
import {
  db,
  auth,
  usernameToEmail,
  isAdminUser,
  isMemberUser,
  usernameOf,
  onUserChanged,
  notifyUserChanged,
  USER_EMAIL_DOMAIN,
} from "./firebase.js";

const toggleBtn = document.getElementById("account-toggle");
const form = document.getElementById("account-form");
const title = document.getElementById("account-title");
const usernameInput = document.getElementById("account-username");
const emailInput = document.getElementById("account-email");
const passwordInput = document.getElementById("account-password");
const confirmInput = document.getElementById("account-confirm");
const hintEl = document.getElementById("account-hint");
const submitBtn = document.getElementById("account-submit");
const forgotBtn = document.getElementById("account-forgot");
const switchBtn = document.getElementById("account-switch");
const statusEl = document.getElementById("account-status");
const bar = document.getElementById("account-bar");
const nameEl = document.getElementById("account-name");
const logoutBtn = document.getElementById("account-logout");

const USERNAME_RE = /^[A-Za-z0-9_]{3,20}$/;
let mode = "login"; // "login" | "signup" | "reset"
let signupInProgress = false;

function setMode(next) {
  mode = next;
  const login = mode === "login";
  const signup = mode === "signup";
  const reset = mode === "reset";

  title.textContent = login ? "Log in" : signup ? "Create account" : "Reset password";
  submitBtn.textContent = login ? "Log in" : signup ? "Sign up" : "Send reset link";

  usernameInput.hidden = reset;
  usernameInput.required = !reset;
  usernameInput.placeholder = login ? "Username or email" : "Username";

  emailInput.hidden = login;
  emailInput.required = reset;
  emailInput.placeholder = signup ? "Email (optional, for password resets)" : "Email";

  passwordInput.hidden = reset;
  passwordInput.required = !reset;
  passwordInput.autocomplete = signup ? "new-password" : "current-password";

  confirmInput.hidden = !signup;
  confirmInput.required = signup;
  confirmInput.value = "";

  forgotBtn.hidden = !login;
  switchBtn.textContent = login ? "Need an account? Sign up" : signup ? "Already have an account? Log in" : "Back to log in";

  hintEl.hidden = login;
  hintEl.textContent = signup
    ? "Add an email to be able to reset your password. If you add one, log in with your email instead of your username."
    : reset
      ? "Enter the email you signed up with. We'll send you a link to choose a new password."
      : "";
  statusEl.textContent = "";
}

function friendlyError(err, usedEmail) {
  switch (err.code) {
    case "username-taken":
      return "That username is already taken.";
    case "auth/email-already-in-use":
      return usedEmail ? "That email is already used by another account." : "That username is already taken.";
    case "auth/invalid-credential":
    case "auth/user-not-found":
    case "auth/wrong-password":
      return "Wrong username/email or password.";
    case "auth/invalid-email":
      return "Enter a valid email address.";
    case "auth/weak-password":
      return "Password must be at least 6 characters.";
    case "auth/too-many-requests":
      return "Too many attempts. Try again in a few minutes.";
    default:
      return "Something went wrong. Try again.";
  }
}

// Saves the username so nobody else can take it. Both docs are written together or not at all.
async function claimUsername(user, username) {
  const batch = writeBatch(db);
  batch.set(doc(db, "usernames", username), { uid: user.uid, createdAt: serverTimestamp() });
  batch.set(doc(db, "users", user.uid), { username, createdAt: serverTimestamp() });
  await batch.commit();
}

async function signUp(username, email, password) {
  const name = username.toLowerCase();
  const cred = await createUserWithEmailAndPassword(auth, email || usernameToEmail(name), password);
  try {
    await updateProfile(cred.user, { displayName: name });
    await claimUsername(cred.user, name);
  } catch (err) {
    // The name was already claimed (or couldn't be saved): undo the half-made account.
    console.error(err);
    await deleteUser(cred.user).catch(() => {});
    throw Object.assign(new Error("username-taken"), { code: "username-taken" });
  }
  notifyUserChanged();
}

toggleBtn.addEventListener("click", () => {
  form.hidden = !form.hidden;
  if (!form.hidden) (mode === "reset" ? emailInput : usernameInput).focus();
});

switchBtn.addEventListener("click", () => setMode(mode === "login" ? "signup" : "login"));
forgotBtn.addEventListener("click", () => setMode("reset"));

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  statusEl.textContent = "";
  const username = usernameInput.value.trim();
  const email = emailInput.value.trim();
  const password = passwordInput.value;

  if (mode === "reset") {
    submitBtn.disabled = true;
    try {
      await sendPasswordResetEmail(auth, email);
      statusEl.textContent = "If an account uses that email, a reset link is on its way. Check your spam folder too.";
    } catch (err) {
      console.error(err);
      statusEl.textContent = friendlyError(err, true);
    } finally {
      submitBtn.disabled = false;
    }
    return;
  }

  if (mode === "signup") {
    if (!USERNAME_RE.test(username)) {
      statusEl.textContent = "Username: 3-20 characters, letters, numbers, and underscores only.";
      return;
    }
    if (containsBlockedWord(username, { inside: true })) {
      statusEl.textContent = "That username isn't allowed. Please choose another.";
      return;
    }
    if (password.length < 6) {
      statusEl.textContent = "Password must be at least 6 characters.";
      return;
    }
    if (password !== confirmInput.value) {
      statusEl.textContent = "Passwords don't match.";
      confirmInput.focus();
      return;
    }
  }

  submitBtn.disabled = true;
  try {
    if (mode === "signup") {
      signupInProgress = true;
      await signUp(username, email, password);
    } else {
      // Log in with an email (has an "@") or a username.
      const loginEmail = username.includes("@")
        ? username
        : USERNAME_RE.test(username)
          ? usernameToEmail(username)
          : null;
      if (!loginEmail) throw Object.assign(new Error("bad login"), { code: "auth/invalid-credential" });
      await signInWithEmailAndPassword(auth, loginEmail, password);
    }
    passwordInput.value = "";
    confirmInput.value = "";
    usernameInput.value = "";
    emailInput.value = "";
  } catch (err) {
    console.error(err);
    statusEl.textContent = friendlyError(err, !!email);
  } finally {
    signupInProgress = false;
    submitBtn.disabled = false;
  }
});

logoutBtn.addEventListener("click", () => signOut(auth));

// Accounts made before usernames were claimed get their name claimed the next time they log in.
async function ensureClaim(user) {
  const [local, domain] = (user.email || "").split("@");
  if (domain !== USER_EMAIL_DOMAIN) return;
  try {
    const existing = await getDoc(doc(db, "users", user.uid));
    if (!existing.exists()) await claimUsername(user, local);
  } catch (err) {
    console.error(err); // e.g. the name was claimed by someone else; nothing more to do here
  }
}

onUserChanged((user) => {
  // Everyone who is signed in (members and the admin) sees the same "Signed in as / Log out" bar.
  const signedIn = !!user;
  bar.hidden = !signedIn;
  toggleBtn.hidden = signedIn;
  form.hidden = true;
  if (signedIn) {
    nameEl.textContent = isAdminUser(user) ? "Admin" : usernameOf(user);
    if (isMemberUser(user) && !signupInProgress) ensureClaim(user);
  }
});

setMode("login");
