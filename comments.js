// Shared comment section backed by Firebase Firestore.
// Setup: see the steps Claude gave you. Paste your Firebase web config below.
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {
  getFirestore,
  collection,
  addDoc,
  query,
  orderBy,
  limit,
  onSnapshot,
  serverTimestamp,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

// TODO: replace with your own config from Firebase console > Project settings > Your apps > Web app.
const firebaseConfig = {

  apiKey: "AIzaSyDmXiYJO6ymuCVtIPd1DQH3skT1qMy1SVk",
  authDomain: "skibidimc-d0087.firebaseapp.com",
  projectId: "skibidimc-d0087",
  storageBucket: "skibidimc-d0087.firebasestorage.app",
  messagingSenderId: "989479932789",
  appId: "1:989479932789:web:9cfafbe9ae7a906793393c",
  measurementId: "G-Q10540DJ34"

};


const form = document.getElementById("comment-form");
const nameInput = document.getElementById("comment-name");
const textInput = document.getElementById("comment-text");
const submitBtn = document.getElementById("comment-submit");
const statusEl = document.getElementById("comment-status");
const listEl = document.getElementById("comment-list");

const configured = !firebaseConfig.apiKey.startsWith("YOUR_");

if (!configured) {
  statusEl.textContent = "Comments aren't set up yet (Firebase config missing in comments.js).";
  submitBtn.disabled = true;
} else {
  const db = getFirestore(initializeApp(firebaseConfig));
  const commentsRef = collection(db, "comments");

  // Live-updating list of the 100 newest comments.
  const q = query(commentsRef, orderBy("createdAt", "desc"), limit(100));
  onSnapshot(
    q,
    (snapshot) => {
      listEl.textContent = "";
      if (snapshot.empty) {
        const li = document.createElement("li");
        li.className = "comment empty";
        li.textContent = "No comments yet. Be the first!";
        listEl.appendChild(li);
        return;
      }
      snapshot.forEach((doc) => {
        const d = doc.data();
        const li = document.createElement("li");
        li.className = "comment";

        const header = document.createElement("div");
        header.className = "comment-header";

        const name = document.createElement("strong");
        name.textContent = d.name; // textContent => safe from HTML injection

        const time = document.createElement("span");
        time.className = "comment-time";
        time.textContent = d.createdAt ? d.createdAt.toDate().toLocaleString() : "just now";

        header.append(name, time);

        const body = document.createElement("p");
        body.textContent = d.text;

        li.append(header, body);
        listEl.appendChild(li);
      });
    },
    (err) => {
      console.error(err);
      statusEl.textContent = "Couldn't load comments.";
    }
  );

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
}
