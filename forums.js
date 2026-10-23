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
  { id: "general", name: "General", desc: "Talk about anything Skibidi MC." },
  { id: "showcases", name: "Showcases", desc: "Show off your builds, screenshots, and creations." },
  { id: "development", name: "Development", desc: "Mods, datapacks, tools, and server development." },
  { id: "bug-reports", name: "Bug Reports", desc: "Found something broken? Tell us here." },
  { id: "off-topic", name: "Off-topic", desc: "Everything else." },
];

const threadsRef = collection(db, "threads");
const view = document.getElementById("forum-view");
const heading = document.getElementById("forum-heading");
const crumbsEl = document.getElementById("crumbs");
const sidebar = document.getElementById("forum-sidebar");

let loggedIn = false; // true when the ADMIN is signed in (shows Delete buttons)
let currentUser = null; // any signed-in user (admin or member)
const nameFields = new Set(); // functions that sync name inputs with the signed-in member
let redraw = () => {};
let unsubs = [];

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

function setCrumbs(parts) {
  crumbsEl.textContent = "";
  const items = [{ label: "Home", href: "index.html" }, ...parts];
  items.forEach((p, i) => {
    if (i > 0) crumbsEl.append(el("span", "crumb-sep", "/"));
    if (p.href) {
      const a = el("a", null, p.label);
      a.href = p.href;
      crumbsEl.append(a);
    } else {
      crumbsEl.append(el("span", "crumb-current", p.label));
    }
  });
}

// Left-hand panel: one link per forum page. `active` is "home" or a category id.
function renderSidebar(active) {
  sidebar.textContent = "";
  sidebar.append(el("h2", "sidebar-title", "Forums"));
  const list = el("ul", "sidebar-list");
  const items = [
    { id: "home", name: "All forums", href: "#/" },
    ...CATEGORIES.map((c) => ({ id: c.id, name: c.name, href: `#/c/${c.id}` })),
  ];
  for (const item of items) {
    const li = el("li");
    const a = el("a", "sidebar-link", item.name);
    a.href = item.href;
    if (item.id === active) {
      a.classList.add("active");
      a.setAttribute("aria-current", "page");
    }
    li.append(a);
    list.append(li);
  }
  sidebar.append(list);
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

// Builds a post form. onSubmit({ name, title?, text }) must return a promise.
function buildForm({ withTitle, button, textPlaceholder, onSubmit }) {
  const wrap = el("div");
  const notice = el("p", "forum-status", "Log in or sign up (top right) to post.");
  const form = el("form", "forum-form");
  form.autocomplete = "off";

  const name = el("input");
  name.type = "text";
  name.placeholder = "Your name";
  name.maxLength = 24;
  name.required = true;
  name.value = getSavedName();

  // Members post under their account username (locked); the admin can type any name.
  const applyAccount = () => {
    // Only signed-in users (members or the admin) can post.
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

  return { wrap };
}

// ---------- views ----------
function showHome() {
  renderSidebar("home");
  heading.textContent = "Forums";
  setCrumbs([{ label: "Forums" }]);
  view.textContent = "";

  const grid = el("div", "forum-grid");
  for (const c of CATEGORIES) {
    const a = el("a", "forum-card");
    a.href = `#/c/${c.id}`;
    a.append(el("h2", null, c.name), el("p", null, c.desc));
    grid.append(a);
  }
  view.append(grid);
}

function showCategory(cat) {
  renderSidebar(cat.id);
  heading.textContent = cat.name;
  setCrumbs([{ label: "Forums", href: "#/" }, { label: cat.name }]);
  view.textContent = "";
  view.append(el("p", "forum-desc", cat.desc));

  const status = el("p", "forum-status");
  const { wrap } = buildForm({
    withTitle: true,
    button: "Post thread",
    textPlaceholder: "What do you want to say?",
    onSubmit: ({ name, title, text }) =>
      addDoc(threadsRef, { category: cat.id, title, name, text, createdAt: serverTimestamp() }),
  });
  const list = el("ul", "thread-list");
  view.append(wrap, status, list);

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

      const main = el("div", "thread-main");
      const link = el("a", "thread-link", d.title);
      link.href = `#/t/${encodeURIComponent(t.id)}`;
      main.append(link, el("div", "thread-meta", `${d.name} · ${formatTime(d.createdAt)}`));
      li.append(main);

      if (loggedIn) {
        li.append(
          deleteButton("Delete this thread and all its replies?", () => deleteThread(t.id), status)
        );
      }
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
  renderSidebar(null);
  heading.textContent = "Thread";
  setCrumbs([{ label: "Forums", href: "#/" }, { label: "Thread" }]);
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
    renderSidebar(cat ? cat.id : null);
    setCrumbs(
      [
        { label: "Forums", href: "#/" },
        cat ? { label: cat.name, href: `#/c/${cat.id}` } : null,
        { label: t.title },
      ].filter(Boolean)
    );

    // Original post
    const post = el("div", "forum-post op");
    const header = el("div", "forum-post-header");
    const meta = el("span", "forum-meta");
    meta.append(el("span", "thread-meta", formatTime(t.createdAt)));
    if (loggedIn) {
      meta.append(
        deleteButton(
          "Delete this thread and all its replies?",
          async () => {
            await deleteThread(id);
            location.hash = cat ? `#/c/${cat.id}` : "#/";
          },
          status
        )
      );
    }
    header.append(el("strong", null, t.name), meta);
    post.append(header, el("p", null, t.text));
    postBox.append(post);

    // Replies
    for (const r of replies) {
      const d = r.data();
      const li = el("li", "forum-post");
      const rHeader = el("div", "forum-post-header");
      const rMeta = el("span", "forum-meta");
      rMeta.append(el("span", "thread-meta", formatTime(d.createdAt)));
      if (loggedIn) {
        rMeta.append(
          deleteButton("Delete this reply?", () => deleteDoc(doc(db, "threads", id, "replies", r.id)), status)
        );
      }
      rHeader.append(el("strong", null, d.name), rMeta);
      li.append(rHeader, el("p", null, d.text));
      replyList.append(li);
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
