// Forums: categories -> threads -> replies, stored in Firestore.
// Routes (hash based, so it works as a single static page):
//   forums.html            -> opens the first forum
//   forums.html#/c/<id>    -> threads in one forum
//   forums.html#/t/<id>    -> one thread with its replies
// The list of forums comes from the admin panel (site/forums in Firestore).
import {
  collection,
  doc,
  addDoc,
  setDoc,
  updateDoc,
  deleteDoc,
  query,
  where,
  orderBy,
  limit,
  onSnapshot,
  getDoc,
  serverTimestamp,
  writeBatch,
  increment,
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

// A thread moves up when someone replies: sort and show times by its latest activity.
function lastActivity(d) {
  return d.lastReplyAt || d.createdAt;
}

function repliesLabel(n) {
  return n > 0 ? `${n} ${n === 1 ? "reply" : "replies"}` : "";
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

// ---------- Picture attachments ----------
// Pictures are resized in the browser to a JPEG and stored as a data URL in /images/<id>.
// A post points to its picture with an imageId field.
const MAX_IMAGE_CHARS = 700000; // the Firestore rules allow up to 800,000
const PICK_TYPES = /^image\/(jpeg|png|webp|gif)$/;
const SAFE_IMAGE = /^data:image\/(jpeg|png|webp|gif);base64,/;
const imageCache = new Map();

function imageError(code) {
  return Object.assign(new Error(code), { code });
}

// Turns a picked file into a resized JPEG data URL that fits under the size limit.
async function processImage(file) {
  if (!PICK_TYPES.test(file.type)) throw imageError("image-type");
  if (file.size > 20 * 1024 * 1024) throw imageError("image-size");
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = () => reject(imageError("image-fail"));
      i.src = url;
    });
    let maxSide = 1280;
    let quality = 0.85;
    for (let attempt = 0; attempt < 8; attempt++) {
      const scale = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#ffffff"; // transparent PNGs get a white background
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      const data = canvas.toDataURL("image/jpeg", quality);
      if (data.length <= MAX_IMAGE_CHARS) return data;
      quality = Math.max(0.5, quality - 0.1);
      maxSide = Math.round(maxSide * 0.8);
    }
    throw imageError("image-size");
  } finally {
    URL.revokeObjectURL(url);
  }
}

function loadImageData(id) {
  if (!imageCache.has(id)) {
    imageCache.set(
      id,
      getDoc(doc(db, "images", id))
        .then((snap) => {
          const data = snap.exists() ? snap.data().data : null;
          return typeof data === "string" && SAFE_IMAGE.test(data) ? data : null;
        })
        .catch((err) => {
          console.error(err);
          return null;
        })
    );
  }
  return imageCache.get(id).then((data) => {
    if (!data) imageCache.delete(id);
    return data;
  });
}

// The picture shown inside a post. Click it to enlarge or shrink it.
function postImage(id) {
  const holder = el("div", "post-image-wrap");
  loadImageData(id).then((src) => {
    if (!src) {
      holder.append(el("span", "thread-meta", "(picture unavailable)"));
      return;
    }
    const img = el("img", "post-image");
    img.alt = "Attached picture";
    img.src = src;
    img.addEventListener("click", () => img.classList.toggle("expanded"));
    holder.append(img);
  });
  return holder;
}

// Left panel: "New thread" button + one link per forum. `active` is a category id (or null).
function renderSidebar(active) {
  sidebar.textContent = "";

  const compose = el("button", "compose-btn");
  compose.type = "button";
  compose.append(el("span", "compose-icon", "+"), el("span", null, "New thread"));
  compose.addEventListener("click", startCompose);
  sidebar.append(compose);

  const list = el("ul", "sidebar-list");
  const items = CATEGORIES.map((c) => ({ id: c.id, name: c.name, href: `#/c/${c.id}` }));
  for (const item of items) {
    const li = el("li");
    const a = el("a", "sidebar-link");
    a.href = item.href;
    a.append(el("span", null, item.name));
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
    if (c.id !== data.category) select.append(new Option(c.name, c.id));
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
  if (typeof data.imageId === "string" && data.imageId) main.append(postImage(data.imageId));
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
  let pickedFile = null;
  const attach = el("div", "attach-row");
  const pickBtn = el("button", "small-btn", "Attach picture");
  pickBtn.type = "button";
  const fileInput = el("input");
  fileInput.type = "file";
  fileInput.accept = "image/jpeg,image/png,image/webp,image/gif";
  fileInput.hidden = true;
  const fileLabel = el("span", "attach-name");
  const removeBtn = el("button", "small-btn", "Remove");
  removeBtn.type = "button";
  removeBtn.hidden = true;
  const setFile = (file) => {
    pickedFile = file;
    fileLabel.textContent = file ? file.name : "";
    removeBtn.hidden = !file;
    if (!file) fileInput.value = "";
  };
  pickBtn.addEventListener("click", () => fileInput.click());
  fileInput.addEventListener("change", () => setFile(fileInput.files[0] || null));
  removeBtn.addEventListener("click", () => setFile(null));
  attach.append(pickBtn, fileLabel, removeBtn, fileInput);

  const btn = el("button", null, button);
  btn.type = "submit";

  form.append(name);
  if (title) form.append(title);
  form.append(text, attach, btn);

  const status = el("p", "forum-status");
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

    // Friendly message for the word filter (the Firestore rules enforce it too; the admin is exempt).
    if (!loggedIn && containsBlockedWord([values.name, values.title, values.text].filter(Boolean).join(" "))) {
      status.textContent = "Your post contains a word that isn't allowed.";
      return;
    }

    // Basic client-side rate limit: one post per 10 seconds.
    if (Date.now() - lastPost < 10000) {
      status.textContent = "Slow down a little before posting again.";
      return;
    }

    btn.disabled = true;
    try {
      if (pickedFile) values.imageData = await processImage(pickedFile);
      await onSubmit(values);
      lastPost = Date.now();
      if (!isMemberUser(currentUser)) saveName(values.name);
      text.value = "";
      if (title) title.value = "";
      setFile(null);
      status.textContent = "";
    } catch (err) {
      console.error(err);
      status.textContent =
        err.code === "image-type"
          ? "Pictures must be JPG, PNG, WebP or GIF."
          : err.code === "image-size"
            ? "That picture is too large. Try a smaller one."
            : err.code === "image-fail"
              ? "Couldn't read that picture. Try another file."
              : err.code === "permission-denied"
                ? "Couldn't post. Posting may be turned off, or your account may be muted."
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
// There is no "all forums" page: anything that isn't a forum or a thread opens the first forum.
function goToFirstForum() {
  location.replace(`#/c/${CATEGORIES[0].id}`);
}

function showCategory(cat) {
  currentCategoryId = cat.id;
  renderSidebar(cat.id);
  heading.textContent = cat.name;
  view.textContent = "";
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
    // The picture (if any) and the thread are saved together, or not at all.
    onSubmit: async ({ name, title, text, uid, imageData }) => {
      const batch = writeBatch(db);
      const data = { category: cat.id, title, name, text, uid, createdAt: serverTimestamp() };
      if (imageData) {
        const imageRef = doc(collection(db, "images"));
        batch.set(imageRef, { data: imageData, uid, createdAt: serverTimestamp() });
        data.imageId = imageRef.id;
      }
      batch.set(doc(threadsRef), data);
      await batch.commit();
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
    // Pinned threads first, then the most recently active (newest reply or post) first.
    const sorted = [...docs].sort(
      (a, b) =>
        (b.data().pinned ? 1 : 0) - (a.data().pinned ? 1 : 0) ||
        millis(lastActivity(b.data())) - millis(lastActivity(a.data()))
    );
    for (const t of sorted) {
      const d = t.data();
      const li = el("li", d.pinned ? "thread-row pinned" : "thread-row");

      const body = el("div", "row-body");
      if (d.pinned) body.append(el("span", "thread-badge", "📌 "));
      if (d.locked) body.append(el("span", "thread-badge", "🔒 "));
      if (d.imageId) body.append(el("span", "thread-badge", "🖼 "));
      const link = el("a", "thread-link", d.title);
      link.href = `#/t/${encodeURIComponent(t.id)}`;
      body.append(link, el("span", null, ` – ${String(d.text || "").replace(/\s+/g, " ")}`));

      li.append(
        avatar(d.name),
        el("span", "row-name", d.name),
        body,
        el("span", "row-replies", repliesLabel(d.replyCount)),
        el("span", "row-time", shortTime(lastActivity(d)))
      );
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
    // The reply and the thread's "latest reply" fields are saved together, or not at all.
    onSubmit: async ({ name, text, uid, imageData }) => {
      const replyRef = doc(collection(db, "threads", id, "replies"));
      const batch = writeBatch(db);
      const reply = { name, text, uid, createdAt: serverTimestamp() };
      if (imageData) {
        const imageRef = doc(collection(db, "images"));
        batch.set(imageRef, { data: imageData, uid, createdAt: serverTimestamp() });
        reply.imageId = imageRef.id;
      }
      batch.set(replyRef, reply);
      batch.update(doc(db, "threads", id), {
        lastReplyAt: serverTimestamp(),
        lastReplyId: replyRef.id,
        replyCount: increment(1),
      });
      await batch.commit();
    },
  });
  replyForm.classList.add("reply-box");
  replyForm.hidden = true;
  view.append(postBox, status, replyList, replyForm);

  // Admin: delete a reply and keep the thread's reply count in step.
  function deleteReply(replyId, t, imageId) {
    const base = typeof t.replyCount === "number" ? t.replyCount : replies.length;
    const batch = writeBatch(db);
    batch.delete(doc(db, "threads", id, "replies", replyId));
    if (imageId) batch.delete(doc(db, "images", imageId));
    batch.update(doc(db, "threads", id), { replyCount: Math.max(0, base - 1) });
    return batch.commit();
  }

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
            location.hash = `#/c/${(cat || CATEGORIES[0]).id}`;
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
        ? [deleteButton("Delete this reply?", () => deleteReply(r.id, t, rd.imageId), status)]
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
    else goToFirstForum();
  } else if (parts[0] === "t" && parts[1]) {
    showThread(decodeURIComponent(parts[1]));
  } else {
    goToFirstForum();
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
