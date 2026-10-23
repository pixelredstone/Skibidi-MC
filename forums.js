// Forums: categories -> threads -> replies, stored in Firestore.
// Routes (hash based, so it works as a single static page):
//   forums.html            -> list of forums
//   forums.html#/c/<id>    -> threads in one forum
//   forums.html#/t/<id>    -> one thread with its replies
import {
  collection,
  doc,
  addDoc,
  deleteDoc,
  getDocs,
  query,
  where,
  orderBy,
  limit,
  onSnapshot,
  serverTimestamp,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { db, isAdminUser, isMemberUser, usernameOf, onUserChanged } from "./firebase.js";

const CATEGORIES = [
  { id: "general", icon: "💬", name: "General", desc: "Talk about anything Skibidi MC." },
  { id: "showcases", icon: "🖼️", name: "Showcases", desc: "Show off your builds, screenshots, and creations." },
  { id: "development", icon: "🛠️", name: "Development", desc: "Mods, datapacks, tools, and server development." },
  { id: "bug-reports", icon: "🐞", name: "Bug Reports", desc: "Found something broken? Tell us here." },
  { id: "off-topic", icon: "🎲", name: "Off-topic", desc: "Everything else." },
];

const AVATAR_COLORS = ["#1a73e8", "#188038", "#d93025", "#e37400", "#9334e6", "#0b8a9c", "#c2185b", "#5f6368"];

const threadsRef = collection(db, "threads");
const view = document.getElementById("forum-view");
const heading = document.getElementById("forum-heading");
const sidebar = document.getElementById("forum-sidebar");

let loggedIn = false; // true when the ADMIN is signed in (shows Delete buttons)
let currentUser = null; // any signed-in user (admin or member)
const nameFields = new Set(); // functions that sync name inputs with the signed-in member
let redraw = () => {};
let unsubs = [];
let openComposer = null; // set while a forum page is showing: opens its "New thread" card
let composeRequested = false; // "New thread" was clicked from another page
let currentCategoryId = null;

// ---------- helpers ----------
function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text; // textContent => safe from HTML injection
  return node;
}

function formatTime(ts) {
  return ts ? ts.toDate().toLocaleString() : "just now";
}

// Inbox-style time: "3:42 PM" today, "Oct 22" this year, otherwise a full date.
function shortTime(ts) {
  const d = ts ? ts.toDate() : new Date();
  const now = new Date();
  if (d.toDateString() === now.toDateString()) {
    return d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  }
  if (d.getFullYear() === now.getFullYear()) {
    return d.toLocaleDateString([], { month: "short", day: "numeric" });
  }
  return d.toLocaleDateString();
}

function millis(ts) {
  return ts ? ts.toMillis() : Date.now();
}

function getSavedName() {
  try {
    return localStorage.getItem("forumName") || "";
  } catch (e) {
    return "";
  }
}

function saveName(name) {
  try {
    localStorage.setItem("forumName", name);
  } catch (e) {
    /* ignore */
  }
}

// Round letter badge with a color picked from the name.
function avatar(name) {
  const text = String(name || "?");
  let hash = 0;
  for (const ch of text) hash = (hash * 31 + ch.codePointAt(0)) >>> 0;
  const badge = el("span", "avatar", [...text][0].toUpperCase());
  badge.style.background = AVATAR_COLORS[hash % AVATAR_COLORS.length];
  badge.setAttribute("aria-hidden", "true");
  return badge;
}

// Left panel: "New thread" button + one link per forum. `active` is "home" or a category id.
function renderSidebar(active) {
  sidebar.textContent = "";

  const compose = el("button", "compose-btn");
  compose.type = "button";
  compose.append(el("span", "compose-icon", "✎"), el("span", null, "New thread"));
  compose.addEventListener("click", startCompose);
  sidebar.append(compose);

  const list = el("ul", "sidebar-list");
  const items = [
    { id: "home", icon: "🏠", name: "All forums", href: "#/" },
    ...CATEGORIES.map((c) => ({ id: c.id, icon: c.icon, name: c.name, href: `#/c/${c.id}` })),
  ];
  for (const item of items) {
    const li = el("li");
    const a = el("a", "sidebar-link");
    a.href = item.href;
    a.append(el("span", "sidebar-icon", item.icon), el("span", null, item.name));
    if (item.id === active) {
      a.classList.add("active");
      a.setAttribute("aria-current", "page");
    }
    li.append(a);
    list.append(li);
  }
  sidebar.append(list);
}

// "New thread": open the compose card here, or jump to a forum first and open it there.
function startCompose() {
  if (openComposer) {
    openComposer();
    return;
  }
  composeRequested = true;
  location.hash = `#/c/${currentCategoryId || CATEGORIES[0].id}`;
}

function deleteButton(confirmText, action, statusEl) {
  const btn = el("button", "forum-delete", "Delete");
  btn.type = "button";
  btn.addEventListener("click", async () => {
    if (!confirm(confirmText)) return;
    btn.disabled = true;
    try {
      await action();
      statusEl.textContent = "";
    } catch (err) {
      console.error(err);
      statusEl.textContent = "Couldn't delete. This account may not be the admin.";
      btn.disabled = false;
    }
  });
  return btn;
}

async function deleteThread(id) {
  const replies = await getDocs(collection(db, "threads", id, "replies"));
  await Promise.all(replies.docs.map((r) => deleteDoc(r.ref)));
  await deleteDoc(doc(db, "threads", id));
}

// One message in a conversation: avatar, name, time, optional action button, text.
function buildPost(tag, className, data, action) {
  const node = el(tag, className);
  const main = el("div", "post-main");
  const header = el("div", "forum-post-header");
  const meta = el("span", "forum-meta");
  meta.append(el("span", "thread-meta", formatTime(data.createdAt)));
  if (action) meta.append(action);
  header.append(el("strong", null, data.name), meta);
  main.append(header, el("p", null, data.text));
  node.append(avatar(data.name), main);
  return node;
}

// Builds a post form. onSubmit({ name, title?, text }) must return a promise.
// Returns { wrap, focus }: focus() puts the cursor in the first empty field.
function buildForm({ withTitle, button, textPlaceholder, onSubmit }) {
  const wrap = el("div");
  const notice = el("p", "forum-status forum-notice", "Log in or sign up (top right) to post.");
  const form = el("form", "forum-form");
  form.autocomplete = "off";

  const name = el("input");
  name.type = "text";
  name.placeholder = "Your name";
  name.maxLength = 24;
  name.required = true;
  name.value = getSavedName();

  // Only signed-in users (members or the admin) can post.
  // Members post under their account username (locked); the admin can type any name.
  const applyAccount = () => {
    form.hidden = !currentUser;
    notice.hidden = !!currentUser;
    if (isMemberUser(currentUser)) {
      name.value = usernameOf(currentUser);
      name.readOnly = true;
      name.title = "Posting as your account username";
    } else if (name.readOnly) {
      name.readOnly = false;
      name.value = getSavedName();
      name.title = "";
    }
  };
  applyAccount();
  nameFields.add(applyAccount);

  let title = null;
  if (withTitle) {
    title = el("input");
    title.type = "text";
    title.placeholder = "Thread title";
    title.maxLength = 100;
    title.required = true;
  }

  const text = el("textarea");
  text.placeholder = textPlaceholder;
  text.maxLength = 2000;
  text.rows = withTitle ? 5 : 3;
  text.required = true;

  const btn = el("button", null, button);
  btn.type = "submit";

  form.append(name);
  if (title) form.append(title);
  form.append(text, btn);

  const status = el("p", "forum-status");
  wrap.append(form, notice, status);

  let lastPost = 0;
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!currentUser) {
      status.textContent = "You need to log in to post.";
      return;
    }
    const values = {
      name: name.value.trim().slice(0, 24),
      text: text.value.trim().slice(0, 2000),
    };
    if (title) values.title = title.value.trim().slice(0, 100);
    if (!values.name || !values.text || (title && !values.title)) return;

    // Basic client-side rate limit: one post per 10 seconds.
    if (Date.now() - lastPost < 10000) {
      status.textContent = "Slow down a little before posting again.";
      return;
    }

    btn.disabled = true;
    try {
      await onSubmit(values);
      lastPost = Date.now();
      if (!isMemberUser(currentUser)) saveName(values.name);
      text.value = "";
      if (title) title.value = "";
      status.textContent = "";
    } catch (err) {
      console.error(err);
      status.textContent = "Couldn't post. Try again.";
    } finally {
      btn.disabled = false;
    }
  });

  const focus = () => {
    if (form.hidden) {
      notice.scrollIntoView({ block: "nearest" });
      return;
    }
    const first = [name, title, text].find((i) => i && !i.value && !i.readOnly) || text;
    first.focus();
  };

  return { wrap, focus };
}

// ---------- views ----------
function showHome() {
  currentCategoryId = null;
  renderSidebar("home");
  heading.textContent = "Forums";
  view.textContent = "";

  const grid = el("div", "forum-grid");
  for (const c of CATEGORIES) {
    const a = el("a", "forum-card");
    a.href = `#/c/${c.id}`;
    const info = el("div");
    info.append(el("h2", null, c.name), el("p", null, c.desc));
    a.append(el("span", "forum-card-icon", c.icon), info);
    grid.append(a);
  }
  view.append(grid);
}

function showCategory(cat) {
  currentCategoryId = cat.id;
  renderSidebar(cat.id);
  heading.textContent = cat.name;
  view.textContent = "";
  view.append(el("p", "forum-desc", cat.desc));

  const status = el("p", "forum-status");

  // "New thread" card (hidden until the New thread button is clicked)
  const compose = el("section", "compose-card");
  compose.hidden = true;
  const composeHead = el("div", "compose-head");
  const closeBtn = el("button", "compose-close", "×");
  closeBtn.type = "button";
  closeBtn.setAttribute("aria-label", "Close");
  closeBtn.addEventListener("click", () => {
    compose.hidden = true;
  });
  composeHead.append(el("span", null, `New thread in ${cat.name}`), closeBtn);

  const { wrap, focus } = buildForm({
    withTitle: true,
    button: "Post thread",
    textPlaceholder: "What do you want to say?",
    onSubmit: async ({ name, title, text }) => {
      await addDoc(threadsRef, { category: cat.id, title, name, text, createdAt: serverTimestamp() });
      compose.hidden = true;
    },
  });
  compose.append(composeHead, wrap);

  openComposer = () => {
    compose.hidden = false;
    compose.scrollIntoView({ block: "nearest" });
    focus();
  };

  const list = el("ul", "thread-list");
  view.append(compose, status, list);

  if (composeRequested) {
    composeRequested = false;
    openComposer();
  }

  let docs = [];
  redraw = () => {
    list.textContent = "";
    if (!docs.length) {
      list.append(el("li", "forum-post forum-empty", "No threads yet. Start the first one!"));
      return;
    }
    const sorted = [...docs].sort(
      (a, b) => millis(b.data().createdAt) - millis(a.data().createdAt)
    );
    for (const t of sorted) {
      const d = t.data();
      const li = el("li", "thread-row");

      const body = el("div", "row-body");
      const link = el("a", "thread-link", d.title);
      link.href = `#/t/${encodeURIComponent(t.id)}`;
      body.append(link, el("span", null, ` – ${String(d.text || "").replace(/\s+/g, " ")}`));

      li.append(avatar(d.name), el("span", "row-name", d.name), body, el("span", "row-time", shortTime(d.createdAt)));
      if (loggedIn) {
        li.append(
          deleteButton("Delete this thread and all its replies?", () => deleteThread(t.id), status)
        );
      }
      // The whole row opens the thread (like clicking an email in an inbox).
      li.addEventListener("click", (e) => {
        if (e.target.closest("a, button")) return;
        location.hash = link.getAttribute("href");
      });
      list.append(li);
    }
  };

  // No orderBy here on purpose: it would need a composite index. We sort in the browser.
  unsubs.push(
    onSnapshot(
      query(threadsRef, where("category", "==", cat.id), limit(200)),
      (snap) => {
        docs = snap.docs;
        redraw();
      },
      (err) => {
        console.error(err);
        status.textContent = "Couldn't load threads.";
      }
    )
  );
}

function showThread(id) {
  currentCategoryId = null;
  renderSidebar(null);
  heading.textContent = "Thread";
  view.textContent = "";

  const status = el("p", "forum-status");
  const postBox = el("div");
  const replyList = el("ul", "reply-list");
  const { wrap: replyForm } = buildForm({
    withTitle: false,
    button: "Reply",
    textPlaceholder: "Write a reply...",
    onSubmit: ({ name, text }) =>
      addDoc(collection(db, "threads", id, "replies"), {
        name,
        text,
        createdAt: serverTimestamp(),
      }),
  });
  replyForm.classList.add("reply-box");
  replyForm.hidden = true;
  view.append(postBox, status, replyList, replyForm);

  let thread; // undefined = loading, null = doesn't exist
  let replies = [];

  redraw = () => {
    postBox.textContent = "";
    replyList.textContent = "";
    if (thread === undefined) return;

    if (thread === null) {
      postBox.append(
        el("div", "forum-post forum-empty", "This thread doesn't exist. It may have been deleted.")
      );
      replyForm.hidden = true;
      return;
    }

    const t = thread.data();
    const cat = CATEGORIES.find((c) => c.id === t.category);
    heading.textContent = t.title;
    currentCategoryId = cat ? cat.id : null;
    renderSidebar(currentCategoryId);

    // Original post
    const delThread = loggedIn
      ? deleteButton(
          "Delete this thread and all its replies?",
          async () => {
            await deleteThread(id);
            location.hash = cat ? `#/c/${cat.id}` : "#/";
          },
          status
        )
      : null;
    postBox.append(buildPost("div", "forum-post op", t, delThread));

    // Replies
    for (const r of replies) {
      const delReply = loggedIn
        ? deleteButton("Delete this reply?", () => deleteDoc(doc(db, "threads", id, "replies", r.id)), status)
        : null;
      replyList.append(buildPost("li", "forum-post", r.data(), delReply));
    }

    replyForm.hidden = false;
  };

  unsubs.push(
    onSnapshot(
      doc(db, "threads", id),
      (snap) => {
        thread = snap.exists() ? snap : null;
        redraw();
      },
      (err) => {
        console.error(err);
        status.textContent = "Couldn't load this thread.";
      }
    )
  );
  unsubs.push(
    onSnapshot(
      query(collection(db, "threads", id, "replies"), orderBy("createdAt", "asc"), limit(300)),
      (snap) => {
        replies = snap.docs;
        redraw();
      },
      (err) => console.error(err)
    )
  );
}

// ---------- routing ----------
function route() {
  unsubs.forEach((u) => u());
  unsubs = [];
  nameFields.clear();
  openComposer = null;
  redraw = () => {};

  const parts = location.hash.replace(/^#\/?/, "").split("/");
  if (parts[0] === "c") {
    const cat = CATEGORIES.find((c) => c.id === parts[1]);
    if (cat) showCategory(cat);
    else showHome();
  } else if (parts[0] === "t" && parts[1]) {
    showThread(decodeURIComponent(parts[1]));
  } else {
    showHome();
  }
  window.scrollTo(0, 0);
}

window.addEventListener("hashchange", route);

// Show/hide Delete buttons for the admin, and lock the name field for members.
onUserChanged((user) => {
  currentUser = user;
  loggedIn = isAdminUser(user);
  nameFields.forEach((fn) => fn());
  redraw();
});

route();
