// Shared Firebase setup used by comments.js and announcements.js.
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
