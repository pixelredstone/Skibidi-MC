// Shared comment section backed by Firebase Firestore.
// When the admin is logged in, each comment gets a Delete button.
import {
  collection,
  doc,
  addDoc,
  deleteDoc,
  query,
  orderBy,
  limit,
  onSnapshot,
  serverTimestamp,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { db, auth } from "./firebase.js";

const form = document.getElementById("comment-form");
const nameInput = document.getElementById("comment-name");
const textInput = document.getElementById("comment-text");
const submitBtn = document.getElementById("comment-submit");
const statusEl = document.getElementById("comment-status");
const listEl = document.getElementById("comment-list");

const commentsRef = collection(db, "comments");

let latestSnapshot = null;
let loggedIn = false;

function render() {
  if (!latestSnapshot) return;
  listEl.textContent = "";

  if (latestSnapshot.empty) {
    const li = document.createElement("li");
    li.className = "comment empty";
    li.textContent = "No comments yet. Be the first!";
    listEl.appendChild(li);
    return;
  }

  latestSnapshot.forEach((snapDoc) => {
    const d = snapDoc.data();
    const li = document.createElement("li");
    li.className = "comment";

    const header = document.createElement("div");
    header.className = "comment-header";

    const name = document.createElement("strong");
    name.textContent = d.name; // textContent => safe from HTML injection

    const meta = document.createElement("span");
    meta.className = "comment-meta";

    const time = document.createElement("span");
    time.className = "comment-time";
    time.textContent = d.createdAt ? d.createdAt.toDate().toLocaleString() : "just now";
    meta.appendChild(time);

    if (loggedIn) {
      const del = document.createElement("button");
      del.type = "button";
      del.className = "comment-delete";
      del.textContent = "Delete";
      del.addEventListener("click", async () => {
        if (!confirm("Delete this comment?")) return;
        del.disabled = true;
        try {
          await deleteDoc(doc(db, "comments", snapDoc.id));
          statusEl.textContent = "";
        } catch (err) {
          console.error(err);
          statusEl.textContent = "Couldn't delete. This account may not be the admin.";
          del.disabled = false;
        }
      });
      meta.appendChild(del);
    }

    header.append(name, meta);

    const body = document.createElement("p");
    body.textContent = d.text;

    li.append(header, body);
    listEl.appendChild(li);
  });
}

// Live-updating list of the 100 newest comments.
const q = query(commentsRef, orderBy("createdAt", "desc"), limit(100));
onSnapshot(
  q,
  (snapshot) => {
    latestSnapshot = snapshot;
    render();
  },
  (err) => {
    console.error(err);
    statusEl.textContent = "Couldn't load comments.";
  }
);

// Show/hide delete buttons when the admin logs in or out.
onAuthStateChanged(auth, (user) => {
  loggedIn = !!user;
  render();
});

let lastPost = 0;
form.addEventListener("submit", async (e) => {
  e.preventDefault();
  const name = nameInput.value.trim().slice(0, 24);
  const text = textInput.value.trim().slice(0, 500);
  if (!name || !text) return;

  // Basic client-side rate limit: one comment per 10 seconds.
  if (Date.now() - lastPost < 10000) {
    statusEl.textContent = "Slow down a little before posting again.";
    return;
  }

  submitBtn.disabled = true;
  try {
    await addDoc(commentsRef, { name, text, createdAt: serverTimestamp() });
    lastPost = Date.now();
    textInput.value = "";
    statusEl.textContent = "";
  } catch (err) {
    console.error(err);
    statusEl.textContent = "Couldn't post your comment. Try again.";
  } finally {
    submitBtn.disabled = false;
  }
});
