// Forums: categories -> threads -> replies, stored in Firestore.
// Routes (hash based, so it works as a single static page):
//   forums.html            -> list of forums
//   forums.html#/c/<id>    -> threads in one forum
//   forums.html#/t/<id>    -> one thread with its replies
// The list of forums comes from the admin panel (site/forums in Firestore).
import {
  collection,
  doc,
  addDoc,
  getDoc,
  setDoc,
  updateDoc,
  deleteDoc,
  query,
  where,
  orderBy,
  limit,
  onSnapshot,
  serverTimestamp,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { db, isAdminUser, isMemberUser, usernameOf, onUserChanged } from "./firebase.js";
import {
  DEFAULT_FORUMS,
  getSettings,
  onSettings,
  onForums,
  onMutedChanged,
  postingBlockReason,
  deleteThread,
  deleteImage,
  containsBlockedWord,
} from "./site.js";

let CATEGORIES = DEFAULT_FORUMS;

const AVATAR_COLORS = ["#1a73e8", "#188038", "#d93025", "#e37400", "#9334e6", "#0b8a9c", "#c2185b", "#5f6368"];

const threadsRef = collection(db, "threads");
const view = document.getElementById("forum-view");
const heading = document.getElementById("forum-heading");
const sidebar = document.getElementById("forum-sidebar");

let loggedIn = false; // true when the ADMIN is signed in (shows moderation buttons)
let currentUser = null; // any signed-in user (admin or member)
const nameFields = new Set(); // functions that re-sync forms/notices with the signed-in user and site mode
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

// ---------- images ----------
// Pictures are shrunk in the browser (max 1024px, JPEG) and saved as text in the "images"
// collection. Posts only store the picture's id, so thread lists stay fast.
const imagesRef = collection(db, "images");
const MAX_PICK_BYTES = 10 * 1024 * 1024; // biggest file we'll even try to shrink
const MAX_IMAGE_CHARS = 700000; // Firestore documents are limited to 1 MiB
const imageCache = new Map(); // imageId -> Promise<data URL | null>

function loadImageElement(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("not-an-image"));
    };
    img.src = url;
  });
}

async function compressImage(file) {
  if (!file.type.startsWith("image/")) throw Object.assign(new Error("not-an-image"), { code: "bad-image" });
  if (file.size > MAX_PICK_BYTES) throw Object.assign(new Error("too-big"), { code: "bad-image" });
  const img = await loadImageElement(file);
  let scale = Math.min(1, 1024 / Math.max(img.naturalWidth, img.naturalHeight));
  for (let attempt = 0; attempt < 5; attempt++) {
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#ffffff"; // JPEG has no transparency
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL("image/jpeg", 0.8);
    if (dataUrl.length <= MAX_IMAGE_CHARS) return dataUrl;
    scale *= 0.75; // still too big: try smaller
  }
  throw Object.assign(new Error("too-big"), { code: "bad-image" });
}

async function uploadImage(file, uid) {
  const data = await compressImage(file);
  const ref = await addDoc(imagesRef, { data, uid, createdAt: serverTimestamp() });
  imageCache.set(ref.id, Promise.resolve(data));
  return ref.id;
}

function fetchImage(imageId) {
  if (!imageCache.has(imageId)) {
    imageCache.set(
      imageId,
      getDoc(doc(db, "images", imageId))
        .then((snap) => (snap.exists() && typeof snap.data().data === "string" ? snap.data().data : null))
        .catch((err) => {
          console.error(err);
          return null;
        })
    );
  }
  return imageCache.get(imageId);
}

// <img> that fills in once the picture has loaded. Click to enlarge / shrink.
function postImage(imageId) {
  const img = el("img", "post-image");
  img.alt = "Picture attached to this post";
  img.loading = "lazy";
  img.hidden = true;
  fetchImage(imageId).then((data) => {
    if (!data || !/^data:image\/(jpeg|png|webp|gif);base64,/.test(data)) return;
    img.src = data;
    img.hidden = false;
  });
  img.addEventListener("click", () => img.classList.toggle("expanded"));
  return img;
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

// A short note at the top of a page while read-only mode is on.
function addReadOnlyNote(parent) {
  const note = el("p", "forum-status forum-notice forum-readonly");
  const update = () => {
    const s = getSettings();
    note.hidden = !s.readOnly;
    note.textContent = loggedIn
      ? "Read-only mode is ON. Members can't post (you still can)."
      : s.readOnlyMessage || "Posting is turned off right now. You can still read everything.";
  };
  update();
  nameFields.add(update);
  parent.append(note);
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

// Small admin button (Pin, Lock...).
function modButton(label, title, action, statusEl) {
  const btn = el("button", "forum-mod", label);
  btn.type = "button";
  btn.title = title;
  btn.addEventListener("click", async () => {
    btn.disabled = true;
    try {
      await action();
      statusEl.textContent = "";
    } catch (err) {
      console.error(err);
      statusEl.textContent = "Couldn't update. This account may not be the admin.";
    } finally {
      btn.disabled = false;
    }
  });
  return btn;
}

// Admin controls for a thread: pin, lock, move to another forum.
function threadControls(id, data, statusEl) {
  const box = el("span", "mod-controls");
  const threadRef = doc(db, "threads", id);

  box.append(
    modButton(data.pinned ? "Unpin" : "Pin", "Pin to the top of the forum", () => updateDoc(threadRef, { pinned: !data.pinned }), statusEl),
    modButton(data.locked ? "Unlock" : "Lock", "Stop (or allow) new replies", () => updateDoc(threadRef, { locked: !data.locked }), statusEl)
  );

  const select = el("select", "forum-move");
  select.setAttribute("aria-label", "Move thread to another forum");
  select.append(new Option("Move to…", ""));
  for (const c of CATEGORIES) {
    if (c.id !== data.category) select.append(new Option(`${c.icon} ${c.name}`, c.id));
  }
  select.addEventListener("change", async () => {
    if (!select.value) return;
    try {
      await updateDoc(threadRef, { category: select.value });
      statusEl.textContent = "";
    } catch (err) {
      console.error(err);
      statusEl.textContent = "Couldn't move the thread. This account may not be the admin.";
      select.value = "";
    }
  });
  box.append(select);
  return box;
}

// "Report" button: sends the post to the admin's reports queue.
function reportButton(info, statusEl) {
  if (!currentUser || loggedIn) return null;
  if (info.authorUid && info.authorUid === currentUser.uid) return null;
  const btn = el("button", "forum-mod forum-report", "Report");
  btn.type = "button";
  btn.title = "Report this post to the admin";
  btn.addEventListener("click", async () => {
    const reason = prompt("Why are you reporting this? (optional)", "");
    if (reason === null) return;
    btn.disabled = true;
    try {
      const key = `${info.threadId}_${info.replyId || "op"}_${currentUser.uid}`;
      await setDoc(doc(db, "reports", key), {
        kind: info.replyId ? "reply" : "thread",
        threadId: info.threadId,
        replyId: info.replyId || null,
        threadTitle: String(info.threadTitle || "").slice(0, 100),
        author: String(info.author || "").slice(0, 24),
        authorUid: info.authorUid || null,
        excerpt: String(info.text || "").slice(0, 200),
        reason: reason.trim().slice(0, 200),
        reporterUid: currentUser.uid,
        reporterName: usernameOf(currentUser) || "member",
        createdAt: serverTimestamp(),
      });
      btn.textContent = "Reported";
      statusEl.textContent = "Thanks, your report was sent to the admin.";
    } catch (err) {
      console.error(err);
      btn.disabled = false;
      statusEl.textContent =
        err.code === "permission-denied"
          ? "You've already reported this, or reporting isn't available right now."
          : "Couldn't send the report. Try again.";
    }
  });
  return btn;
}

// One message in a conversation: avatar, name, time, optional action buttons, text.
function buildPost(tag, className, data, actions) {
  const node = el(tag, className);
  const main = el("div", "post-main");
  const header = el("div", "forum-post-header");
  const meta = el("span", "forum-meta");
  meta.append(el("span", "thread-meta", formatTime(data.createdAt)));
  for (const a of actions || []) if (a) meta.append(a);
  header.append(el("strong", null, data.name), meta);
  main.append(header, el("p", null, data.text));
  if (data.imageId) main.append(postImage(data.imageId));
  node.append(avatar(data.name), main);
  return node;
}

// Builds a post form. onSubmit({ name, title?, text, uid }) must return a promise.
// extraBlock() may return a message that blocks posting here (e.g. a locked thread).
// Returns { wrap, focus, refresh }.
function buildForm({ withTitle, button, textPlaceholder, onSubmit, extraBlock }) {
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

  const blockReason = () => {
    if (!currentUser) return "";
    return postingBlockReason(currentUser) || (extraBlock ? extraBlock() : "");
  };

  // Only signed-in users (members or the admin) can post, unless they're muted or the site is read-only.
  // Members post under their account username (locked); the admin can type any name.
  const applyAccount = () => {
    const reason = blockReason();
    form.hidden = !currentUser || !!reason;
    notice.hidden = !form.hidden;
    notice.textContent = !currentUser ? "Log in or sign up (top right) to post." : reason;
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

  // Optional picture
  const picker = el("div", "image-picker");
  const fileInput = el("input");
  fileInput.type = "file";
  fileInput.accept = "image/*";
  fileInput.hidden = true;
  const addImageBtn = el("button", "forum-mod", "🖼️ Add picture");
  addImageBtn.type = "button";
  const clearImageBtn = el("button", "forum-mod", "Remove");
  clearImageBtn.type = "button";
  clearImageBtn.hidden = true;
  const preview = el("img", "image-preview");
  preview.alt = "Picture to attach";
  preview.hidden = true;
  picker.append(addImageBtn, clearImageBtn, fileInput);

  let previewUrl = null;
  const clearImage = () => {
    fileInput.value = "";
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = null;
    preview.removeAttribute("src");
    preview.hidden = true;
    clearImageBtn.hidden = true;
    addImageBtn.textContent = "🖼️ Add picture";
  };
  addImageBtn.addEventListener("click", () => fileInput.click());
  clearImageBtn.addEventListener("click", () => {
    clearImage();
    status.textContent = "";
  });
  fileInput.addEventListener("change", () => {
    const file = fileInput.files[0];
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      clearImage();
      status.textContent = "That file isn't a picture.";
      return;
    }
    if (file.size > MAX_PICK_BYTES) {
      clearImage();
      status.textContent = "That picture is too big (10 MB max).";
      return;
    }
    status.textContent = "";
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = URL.createObjectURL(file);
    preview.src = previewUrl;
    preview.hidden = false;
    clearImageBtn.hidden = false;
    addImageBtn.textContent = "🖼️ Change picture";
  });

  const btn = el("button", null, button);
  btn.type = "submit";

  const status = el("p", "forum-status");

  form.append(name);
  if (title) form.append(title);
  form.append(text, picker, preview, btn);

  wrap.append(form, notice, status);

  let lastPost = 0;
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!currentUser) {
      status.textContent = "You need to log in to post.";
      return;
    }
    const reason = blockReason();
    if (reason) {
      status.textContent = reason;
      return;
    }
    const values = {
      name: name.value.trim().slice(0, 24),
      text: text.value.trim().slice(0, 2000),
      uid: currentUser.uid,
    };
    if (title) values.title = title.value.trim().slice(0, 100);
    if (!values.name || !values.text || (title && !values.title)) return;

    // Blocked words (the admin is exempt). The Firestore rules enforce this too.
    if (!isAdminUser(currentUser) && containsBlockedWord(`${values.name} ${values.title || ""} ${values.text}`)) {
      status.textContent = "Your post contains a word that isn't allowed here. Please edit it and try again.";
      return;
    }

    // Basic client-side rate limit: one post per 10 seconds.
    if (Date.now() - lastPost < 10000) {
      status.textContent = "Slow down a little before posting again.";
      return;
    }

    btn.disabled = true;
    try {
      if (fileInput.files[0]) {
        status.textContent = "Uploading picture…";
        values.imageId = await uploadImage(fileInput.files[0], currentUser.uid);
      }
      await onSubmit(values);
      lastPost = Date.now();
      if (!isMemberUser(currentUser)) saveName(values.name);
      text.value = "";
      if (title) title.value = "";
      clearImage();
      status.textContent = "";
    } catch (err) {
      console.error(err);
      status.textContent =
        err.code === "bad-image"
          ? err.message === "too-big"
            ? "That picture is too big. Try a smaller one."
            : "Couldn't read that picture. Try a JPG, PNG, WebP or GIF."
          : err.code === "permission-denied"
            ? "Couldn't post. Posting may be turned off, your account may be muted, or the post has a blocked word."
            : "Couldn't post. Try again.";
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

  return { wrap, focus, refresh: applyAccount };
}

// ---------- views ----------
function showHome() {
  currentCategoryId = null;
  renderSidebar("home");
  heading.textContent = "Forums";
  view.textContent = "";
  addReadOnlyNote(view);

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
  addReadOnlyNote(view);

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
    onSubmit: async ({ name, title, text, uid, imageId }) => {
      await addDoc(threadsRef, {
        category: cat.id,
        title,
        name,
        text,
        uid,
        ...(imageId ? { imageId } : {}),
        createdAt: serverTimestamp(),
      });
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
    // Pinned threads first, then newest first.
    const sorted = [...docs].sort(
      (a, b) =>
        (b.data().pinned ? 1 : 0) - (a.data().pinned ? 1 : 0) ||
        millis(b.data().createdAt) - millis(a.data().createdAt)
    );
    for (const t of sorted) {
      const d = t.data();
      const li = el("li", d.pinned ? "thread-row pinned" : "thread-row");

      const body = el("div", "row-body");
      if (d.pinned) body.append(el("span", "thread-badge", "📌 "));
      if (d.locked) body.append(el("span", "thread-badge", "🔒 "));
      const link = el("a", "thread-link", d.title);
      link.href = `#/t/${encodeURIComponent(t.id)}`;
      body.append(link, el("span", null, ` – ${String(d.text || "").replace(/\s+/g, " ")}`));
      if (d.imageId) body.append(el("span", "thread-badge", " 🖼️"));

      li.append(avatar(d.name), el("span", "row-name", d.name), body, el("span", "row-time", shortTime(d.createdAt)));
      if (loggedIn) {
        const actions = el("span", "row-actions");
        actions.append(
          threadControls(t.id, d, status),
          deleteButton("Delete this thread and all its replies?", () => deleteThread(t.id), status)
        );
        li.append(actions);
      }
      // The whole row opens the thread (like clicking an email in an inbox).
      li.addEventListener("click", (e) => {
        if (e.target.closest("a, button, select")) return;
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
  addReadOnlyNote(view);

  const status = el("p", "forum-status");
  const postBox = el("div");
  const replyList = el("ul", "reply-list");

  let thread; // undefined = loading, null = doesn't exist
  let replies = [];

  const { wrap: replyForm, refresh: refreshReplyForm } = buildForm({
    withTitle: false,
    button: "Reply",
    textPlaceholder: "Write a reply...",
    extraBlock: () => (thread && thread.data().locked && !loggedIn ? "🔒 This thread is locked. Nobody can reply right now." : ""),
    onSubmit: ({ name, text, uid, imageId }) =>
      addDoc(collection(db, "threads", id, "replies"), {
        name,
        text,
        uid,
        ...(imageId ? { imageId } : {}),
        createdAt: serverTimestamp(),
      }),
  });
  replyForm.classList.add("reply-box");
  replyForm.hidden = true;
  view.append(postBox, status, replyList, replyForm);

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
    heading.textContent = `${t.pinned ? "📌 " : ""}${t.locked ? "🔒 " : ""}${t.title}`;
    currentCategoryId = cat ? cat.id : null;
    renderSidebar(currentCategoryId);

    // Original post
    const opActions = [];
    if (loggedIn) {
      opActions.push(
        threadControls(id, t, status),
        deleteButton(
          "Delete this thread and all its replies?",
          async () => {
            await deleteThread(id);
            location.hash = cat ? `#/c/${cat.id}` : "#/";
          },
          status
        )
      );
    } else {
      opActions.push(
        reportButton({ threadId: id, replyId: null, threadTitle: t.title, author: t.name, authorUid: t.uid, text: t.text }, status)
      );
    }
    postBox.append(buildPost("div", "forum-post op", t, opActions));

    // Replies
    for (const r of replies) {
      const rd = r.data();
      const actions = loggedIn
        ? [
            deleteButton(
              "Delete this reply?",
              async () => {
                await deleteDoc(doc(db, "threads", id, "replies", r.id));
                await deleteImage(rd.imageId);
              },
              status
            ),
          ]
        : [reportButton({ threadId: id, replyId: r.id, threadTitle: t.title, author: rd.name, authorUid: rd.uid, text: rd.text }, status)];
      replyList.append(buildPost("li", "forum-post", rd, actions));
    }

    refreshReplyForm();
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

// Show/hide moderation buttons for the admin, and lock the name field for members.
onUserChanged((user) => {
  currentUser = user;
  loggedIn = isAdminUser(user);
  nameFields.forEach((fn) => fn());
  redraw();
});

// Muted state or read-only mode changed: update forms and notices without redrawing the page.
onMutedChanged(() => nameFields.forEach((fn) => fn()));
onSettings(() => {
  nameFields.forEach((fn) => fn());
});

// Draw the page once the forum list has loaded; redraw if the admin changes the forums.
let forumsKey = null;
onForums((list) => {
  const key = JSON.stringify(list);
  if (key === forumsKey) return;
  const first = forumsKey === null;
  forumsKey = key;
  CATEGORIES = list;
  if (first || document.activeElement === document.body || !view.contains(document.activeElement)) route();
  else renderSidebar(currentCategoryId);
});
