// Admin panel (only visible to the admin account). Tabs:
//   Settings - server address, Discord link, welcome text, read-only mode
//   Banner   - announcement editor (type, link, expiry) + short history
//   Join     - the How to join page (version, mod loader, modpack link, steps, mod list)
//   Forums   - add / rename / reorder forums
//   Filter   - blocked words for posts and usernames
//   Members  - mute and unmute members
//   Reports  - posts that members reported
import {
  collection,
  doc,
  addDoc,
  setDoc,
  deleteDoc,
  getDoc,
  getDocs,
  updateDoc,
  query,
  where,
  orderBy,
  limit,
  onSnapshot,
  serverTimestamp,
  Timestamp,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { db, auth, isAdminUser } from "./firebase.js";
import { settingsRef, forumsRef, joinRef, onSettings, onForums, onJoin, deleteThread, deleteImage, wordFilterRef } from "./site.js";

const panel = document.getElementById("admin-panel");
const expandBtn = document.getElementById("admin-minimized");
const statusEl = document.getElementById("admin-status");

const announcementRef = doc(db, "site", "announcement");
const historyRef = collection(db, "announcementHistory");

// ---------- small helpers ----------
function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text; // textContent => safe from HTML injection
  return node;
}

function inputEl(type, placeholder, maxLength) {
  const i = el("input");
  i.type = type;
  if (placeholder) i.placeholder = placeholder;
  if (maxLength) i.maxLength = maxLength;
  i.autocomplete = "off";
  return i;
}

function button(label, handler, className = "small-btn") {
  const b = el("button", className, label);
  b.type = "button";
  if (handler) b.addEventListener("click", handler);
  return b;
}

function field(labelText, control) {
  const label = el("label", "admin-field");
  label.append(el("span", "admin-label", labelText), control);
  return label;
}

function setOptions(select, options) {
  for (const [value, label] of options) select.append(new Option(label, value));
}

let statusTimer;
function setStatus(text) {
  statusEl.textContent = text;
  clearTimeout(statusTimer);
  if (text) statusTimer = setTimeout(() => (statusEl.textContent = ""), 5000);
}

function formatDate(ts) {
  return ts && ts.toDate ? ts.toDate().toLocaleString() : "just now";
}

// Keeps a thread's reply count in step after the admin deletes a reply.
async function adjustReplyCount(threadId, delta) {
  try {
    const ref = doc(db, "threads", threadId);
    const snap = await getDoc(ref);
    const n = snap.exists() ? snap.data().replyCount : undefined;
    if (typeof n === "number") await updateDoc(ref, { replyCount: Math.max(0, n + delta) });
  } catch (err) {
    console.error(err);
  }
}

const TYPE_LABELS = { info: "Info", warning: "Warning", event: "Event" };

// ============================================================
// Settings tab
// ============================================================
function buildSettingsTab() {
  const node = el("section", "admin-tab");

  const address = inputEl("text", "play.example.org", 60);
  const discord = inputEl("url", "https://discord.gg/...", 200);
  const welcome = inputEl("text", "Welcome text", 100);
  const saveBtn = button("Save settings");

  const readOnlyLabel = el("label", "admin-check");
  const readOnlyBox = el("input");
  readOnlyBox.type = "checkbox";
  readOnlyLabel.append(readOnlyBox, el("span", null, "Read-only mode (nobody can post)"));
  const readOnlyMsg = inputEl("text", "Message shown to members (optional)", 200);

  node.append(
    field("Server address (copy button + player count)", address),
    field("Discord invite link", discord),
    field("Welcome text", welcome),
    el("div", "admin-actions"),
    el("hr", "admin-sep"),
    readOnlyLabel,
    field("Read-only message", readOnlyMsg),
    el("p", "admin-note", "The read-only switch takes effect right away. You can still post while it's on.")
  );
  node.children[3].append(saveBtn);

  const pairs = [
    [address, "serverAddress"],
    [discord, "discordUrl"],
    [welcome, "welcomeText"],
    [readOnlyMsg, "readOnlyMessage"],
  ];

  function fill(s) {
    for (const [input, key] of pairs) {
      if (document.activeElement !== input) input.value = s[key] || "";
    }
    readOnlyBox.checked = !!s.readOnly;
  }

  saveBtn.addEventListener("click", async () => {
    const serverAddress = address.value.trim();
    const discordUrl = discord.value.trim();
    const welcomeText = welcome.value.trim();
    if (!/^[A-Za-z0-9.-]+(:\d{1,5})?$/.test(serverAddress)) {
      setStatus("Server address should look like play.example.org (no spaces or https://).");
      return;
    }
    if (!/^https?:\/\//i.test(discordUrl)) {
      setStatus("The Discord link must start with https://");
      return;
    }
    if (!welcomeText) {
      setStatus("The welcome text can't be empty.");
      return;
    }
    saveBtn.disabled = true;
    try {
      await setDoc(settingsRef, { serverAddress, discordUrl, welcomeText }, { merge: true });
      setStatus("Settings saved.");
    } catch (err) {
      console.error(err);
      setStatus("Couldn't save. This account may not be the admin.");
    } finally {
      saveBtn.disabled = false;
    }
  });

  readOnlyBox.addEventListener("change", async () => {
    const wanted = readOnlyBox.checked;
    try {
      await setDoc(
        settingsRef,
        { readOnly: wanted, readOnlyMessage: readOnlyMsg.value.trim() },
        { merge: true }
      );
      setStatus(wanted ? "Read-only mode is ON." : "Read-only mode is off.");
    } catch (err) {
      console.error(err);
      readOnlyBox.checked = !wanted;
      setStatus("Couldn't change read-only mode.");
    }
  });

  readOnlyMsg.addEventListener("change", async () => {
    try {
      await setDoc(settingsRef, { readOnlyMessage: readOnlyMsg.value.trim() }, { merge: true });
    } catch (err) {
      console.error(err);
    }
  });

  return { node, fill };
}

// ============================================================
// Banner tab
// ============================================================
function buildBannerTab() {
  const node = el("section", "admin-tab");

  const live = el("p", "admin-note");
  const text = el("textarea");
  text.placeholder = "Announcement text (max 300 characters)";
  text.maxLength = 300;
  text.rows = 3;

  const type = el("select");
  setOptions(type, Object.entries(TYPE_LABELS));

  const linkUrl = inputEl("url", "https://... (optional)", 300);
  const linkLabel = inputEl("text", "Button text (default: Join now)", 30);

  const expiry = el("select");
  setOptions(expiry, [
    ["never", "Never"],
    ["1h", "In 1 hour"],
    ["1d", "In 1 day"],
    ["3d", "In 3 days"],
    ["7d", "In 7 days"],
    ["custom", "Pick a date and time…"],
  ]);
  const customExpiry = inputEl("datetime-local");
  customExpiry.hidden = true;
  expiry.addEventListener("change", () => {
    customExpiry.hidden = expiry.value !== "custom";
  });

  const publishBtn = button("Publish");
  const clearBtn = button("Remove banner");
  const actions = el("div", "admin-actions");
  actions.append(publishBtn, clearBtn);

  const historyList = el("ul", "admin-list");

  node.append(
    live,
    text,
    field("Type", type),
    field("Link (optional)", linkUrl),
    linkLabel,
    field("Hide automatically", expiry),
    customExpiry,
    actions,
    el("hr", "admin-sep"),
    el("strong", null, "Recent announcements"),
    historyList
  );

  let history = [];
  let prefilled = false;

  function loadIntoForm(d) {
    text.value = d.text || "";
    type.value = TYPE_LABELS[d.type] ? d.type : "info";
    linkUrl.value = d.linkUrl || "";
    linkLabel.value = d.linkLabel || "";
  }

  function renderHistory() {
    historyList.textContent = "";
    if (!history.length) {
      historyList.append(el("li", "admin-note", "Nothing here yet. Published announcements show up here."));
      return;
    }
    for (const h of history) {
      const li = el("li", "admin-row");
      const main = el("div", "admin-row-main");
      main.append(
        el("span", `admin-badge badge-${TYPE_LABELS[h.type] ? h.type : "info"}`, TYPE_LABELS[h.type] || "Info"),
        document.createTextNode(" " + h.text),
        el("div", "admin-note", formatDate(h.createdAt))
      );
      li.append(
        main,
        button("Use again", () => {
          loadIntoForm(h);
          setStatus("Loaded. Choose an expiry and press Publish.");
        }),
        button("✕", async () => {
          try {
            await deleteDoc(doc(historyRef, h.id));
          } catch (err) {
            console.error(err);
            setStatus("Couldn't remove it from the history.");
          }
        })
      );
      historyList.append(li);
    }
  }

  publishBtn.addEventListener("click", async () => {
    const bannerText = text.value.trim().slice(0, 300);
    if (!bannerText) {
      setStatus("Type an announcement first, or use Remove banner.");
      return;
    }
    const url = linkUrl.value.trim();
    if (url && !/^https?:\/\//i.test(url)) {
      setStatus("The link must start with https://");
      return;
    }

    let expiresAt = null;
    const hours = { "1h": 1, "1d": 24, "3d": 72, "7d": 168 };
    if (expiry.value === "custom") {
      const t = new Date(customExpiry.value).getTime();
      if (!Number.isFinite(t) || t <= Date.now()) {
        setStatus("Pick an expiry time in the future.");
        return;
      }
      expiresAt = t;
    } else if (hours[expiry.value]) {
      expiresAt = Date.now() + hours[expiry.value] * 3600 * 1000;
    }

    const data = {
      text: bannerText,
      type: type.value,
      linkUrl: url,
      linkLabel: url ? linkLabel.value.trim() || "Join now" : "",
    };

    publishBtn.disabled = true;
    try {
      const live = { ...data, updatedAt: serverTimestamp() };
      if (expiresAt) live.expiresAt = Timestamp.fromMillis(expiresAt);
      await setDoc(announcementRef, live);

      const last = history[0];
      const same =
        last && last.text === data.text && last.type === data.type && last.linkUrl === data.linkUrl;
      if (!same) await addDoc(historyRef, { ...data, createdAt: serverTimestamp() });
      setStatus("Published!");
    } catch (err) {
      console.error(err);
      setStatus("Couldn't publish. This account may not be the admin.");
    } finally {
      publishBtn.disabled = false;
    }
  });

  clearBtn.addEventListener("click", async () => {
    try {
      await deleteDoc(announcementRef);
      text.value = "";
      setStatus("Banner removed.");
    } catch (err) {
      console.error(err);
      setStatus("Couldn't remove. This account may not be the admin.");
    }
  });

  function start() {
    prefilled = false;
    return [
      onSnapshot(
        announcementRef,
        (snap) => {
          const d = snap.exists() ? snap.data() : null;
          const expires = d && d.expiresAt ? d.expiresAt.toMillis() : null;
          if (!d || !d.text || (expires && expires <= Date.now())) {
            live.textContent = "No banner is showing right now.";
          } else {
            live.textContent = expires
              ? `Live now. Hides on ${new Date(expires).toLocaleString()}.`
              : "Live now. It stays until you remove it.";
          }
          if (d && !prefilled) {
            prefilled = true;
            loadIntoForm(d);
          }
        },
        (err) => console.error(err)
      ),
      onSnapshot(
        query(historyRef, orderBy("createdAt", "desc"), limit(10)),
        (snap) => {
          history = snap.docs.map((s) => ({ id: s.id, ...s.data() }));
          renderHistory();
        },
        (err) => console.error(err)
      ),
    ];
  }

  renderHistory();
  return { node, start };
}

// ============================================================
// Forums tab
// ============================================================
function buildForumsTab() {
  const node = el("section", "admin-tab");
  const list = el("ul", "admin-list");
  const note = el("p", "admin-note");
  const saveBtn = button("Save forums");

  const newName = inputEl("text", "New forum name", 30);
  const addBtn = button("Add forum");
  const addRow = el("div", "admin-row");
  addRow.append(newName, addBtn);

  const actions = el("div", "admin-actions");
  actions.append(saveBtn);

  // One-time tidy-up: counts replies for every thread and stores the count + latest reply time.
  const recalcBtn = button("Recalculate reply counts", recalcCounts);
  const recalcActions = el("div", "admin-actions");
  recalcActions.append(recalcBtn);

  async function recalcCounts() {
    recalcBtn.disabled = true;
    try {
      const threads = await getDocs(query(collection(db, "threads"), limit(500)));
      let done = 0;
      for (const t of threads.docs) {
        const replies = await getDocs(
          query(collection(db, "threads", t.id, "replies"), orderBy("createdAt", "asc"), limit(1000))
        );
        const data = { replyCount: replies.size };
        const last = replies.docs[replies.size - 1];
        if (last && last.data().createdAt) data.lastReplyAt = last.data().createdAt;
        await updateDoc(t.ref, data);
        done++;
      }
      setStatus(`Updated ${done} thread${done === 1 ? "" : "s"}.`);
    } catch (err) {
      console.error(err);
      setStatus("Couldn't update the counts. This account may not be the admin.");
    } finally {
      recalcBtn.disabled = false;
    }
  }

  node.append(
    el("p", "admin-note", "Rename, reorder or add forums. Press Save to apply."),
    list,
    el("strong", null, "Add a forum"),
    addRow,
    note,
    actions,
    el("hr", "admin-sep"),
    el(
      "p",
      "admin-note",
      "Run this once so older threads show the right reply count and sort by their latest reply."
    ),
    recalcActions
  );

  let draft = [];
  let dirty = false;

  function markDirty(value) {
    dirty = value;
    note.textContent = dirty ? "You have unsaved changes." : "";
  }

  function render() {
    list.textContent = "";
    draft.forEach((f, i) => {
      const li = el("li", "admin-row");

      const name = inputEl("text", "Name", 30);
      name.value = f.name;
      name.addEventListener("input", () => {
        f.name = name.value.trim() || f.name;
        markDirty(true);
      });

      const up = button("↑", () => move(i, -1));
      const down = button("↓", () => move(i, 1));
      up.disabled = i === 0;
      down.disabled = i === draft.length - 1;
      up.title = "Move up";
      down.title = "Move down";

      const remove = button("✕", () => removeForum(i));
      remove.title = "Remove this forum (only works when it has no threads)";

      li.append(name, up, down, remove);
      list.append(li);
    });
  }

  function move(i, delta) {
    const j = i + delta;
    if (j < 0 || j >= draft.length) return;
    [draft[i], draft[j]] = [draft[j], draft[i]];
    markDirty(true);
    render();
  }

  async function removeForum(i) {
    const f = draft[i];
    if (draft.length <= 1) {
      setStatus("You need at least one forum.");
      return;
    }
    try {
      const used = await getDocs(query(collection(db, "threads"), where("category", "==", f.id), limit(1)));
      if (!used.empty) {
        setStatus(`"${f.name}" still has threads. Move or delete them first.`);
        return;
      }
    } catch (err) {
      console.error(err);
      setStatus("Couldn't check whether the forum is empty.");
      return;
    }
    if (!confirm(`Remove the "${f.name}" forum?`)) return;
    draft.splice(i, 1);
    markDirty(true);
    render();
  }

  function slugify(name) {
    const base =
      name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "") || "forum";
    let id = base;
    let n = 2;
    while (draft.some((f) => f.id === id)) id = `${base}-${n++}`;
    return id;
  }

  addBtn.addEventListener("click", () => {
    const name = newName.value.trim();
    if (!name) {
      setStatus("Give the new forum a name.");
      return;
    }
    draft.push({ id: slugify(name), name });
    newName.value = "";
    markDirty(true);
    render();
  });

  saveBtn.addEventListener("click", async () => {
    saveBtn.disabled = true;
    try {
      await setDoc(forumsRef, { list: draft.map((f) => ({ id: f.id, name: f.name })) });
      markDirty(false);
      setStatus("Forums saved.");
    } catch (err) {
      console.error(err);
      setStatus("Couldn't save. This account may not be the admin.");
    } finally {
      saveBtn.disabled = false;
    }
  });

  function fill(forums) {
    if (dirty) return; // don't overwrite unsaved edits
    draft = forums.map((f) => ({ ...f }));
    render();
  }

  return { node, fill };
}

// ============================================================
// Join tab (the How to join page)
// ============================================================
function buildJoinTab() {
  const node = el("section", "admin-tab");

  const version = inputEl("text", "1.21.1", 30);
  const loader = inputEl("text", "Fabric 0.16.5", 40);
  const modpackUrl = inputEl("url", "https://... (optional)", 300);
  const steps = el("textarea");
  steps.placeholder = "Instructions shown on the How to join page";
  steps.maxLength = 1500;
  steps.rows = 6;

  const list = el("ul", "admin-list");
  const note = el("p", "admin-note");
  const saveBtn = button("Save join info");

  const newName = inputEl("text", "Mod name", 60);
  const newUrl = inputEl("url", "Download link (optional)", 300);
  const addBtn = button("Add mod");
  const addRow = el("div", "admin-row");
  addRow.append(newName, newUrl, addBtn);

  const actions = el("div", "admin-actions");
  actions.append(saveBtn);

  node.append(
    el("p", "admin-note", "This fills the How to join page. Press Save and visitors see the change right away."),
    field("Minecraft version", version),
    field("Mod loader (name and version)", loader),
    field("Modpack download link", modpackUrl),
    field("Instructions", steps),
    el("strong", null, "Mods"),
    list,
    el("strong", null, "Add a mod"),
    addRow,
    note,
    actions
  );

  let draft = []; // { name, url, optional }
  let dirty = false;

  function markDirty(value) {
    dirty = value;
    note.textContent = dirty ? "You have unsaved changes." : "";
  }

  for (const input of [version, loader, modpackUrl, steps]) {
    input.addEventListener("input", () => markDirty(true));
  }

  function render() {
    list.textContent = "";
    if (!draft.length) {
      list.append(el("li", "admin-note", "No mods listed. Add the ones players need below."));
      return;
    }
    draft.forEach((m, i) => {
      const li = el("li", "admin-row");

      const name = inputEl("text", "Mod name", 60);
      name.value = m.name;
      name.addEventListener("input", () => {
        m.name = name.value;
        markDirty(true);
      });

      const url = inputEl("url", "Download link (optional)", 300);
      url.value = m.url;
      url.addEventListener("input", () => {
        m.url = url.value;
        markDirty(true);
      });

      const optionalLabel = el("label", "admin-check admin-small-check");
      const optional = el("input");
      optional.type = "checkbox";
      optional.checked = !!m.optional;
      optional.addEventListener("change", () => {
        m.optional = optional.checked;
        markDirty(true);
      });
      optionalLabel.append(optional, el("span", null, "Optional"));

      const up = button("↑", () => move(i, -1));
      const down = button("↓", () => move(i, 1));
      up.disabled = i === 0;
      down.disabled = i === draft.length - 1;
      up.title = "Move up";
      down.title = "Move down";

      const remove = button("✕", () => {
        draft.splice(i, 1);
        markDirty(true);
        render();
      });
      remove.title = "Remove this mod";

      li.append(name, url, optionalLabel, up, down, remove);
      list.append(li);
    });
  }

  function move(i, delta) {
    const j = i + delta;
    if (j < 0 || j >= draft.length) return;
    [draft[i], draft[j]] = [draft[j], draft[i]];
    markDirty(true);
    render();
  }

  addBtn.addEventListener("click", () => {
    const name = newName.value.trim();
    if (!name) {
      setStatus("Give the mod a name.");
      return;
    }
    draft.push({ name, url: newUrl.value.trim(), optional: false });
    newName.value = "";
    newUrl.value = "";
    markDirty(true);
    render();
  });

  saveBtn.addEventListener("click", async () => {
    const modpack = modpackUrl.value.trim();
    if (modpack && !/^https?:\/\//i.test(modpack)) {
      setStatus("The modpack link must start with https://");
      return;
    }
    const mods = [];
    for (const m of draft) {
      const name = m.name.trim();
      if (!name) {
        setStatus("Every mod needs a name. Fill it in or remove the empty row.");
        return;
      }
      const url = m.url.trim();
      if (url && !/^https?:\/\//i.test(url)) {
        setStatus(`The link for "${name}" must start with https://`);
        return;
      }
      mods.push({ name, url, optional: !!m.optional });
    }

    saveBtn.disabled = true;
    try {
      await setDoc(joinRef, {
        version: version.value.trim(),
        loader: loader.value.trim(),
        modpackUrl: modpack,
        steps: steps.value.trim(),
        mods,
      });
      markDirty(false);
      setStatus("Join info saved.");
    } catch (err) {
      console.error(err);
      setStatus("Couldn't save. This account may not be the admin.");
    } finally {
      saveBtn.disabled = false;
    }
  });

  function fill(j) {
    if (dirty) return; // don't overwrite unsaved edits
    version.value = j.version;
    loader.value = j.loader;
    modpackUrl.value = j.modpackUrl;
    steps.value = j.steps;
    draft = j.mods.map((m) => ({ ...m }));
    render();
  }

  return { node, fill };
}

// ============================================================
// Members tab
// ============================================================
function buildMembersTab() {
  const node = el("section", "admin-tab");
  const search = inputEl("text", "Search members", 30);
  const list = el("ul", "admin-list");
  node.append(
    el("p", "admin-note", "Muted members can still read the site and log in, but they can't post or reply."),
    search,
    list
  );

  let users = [];
  let muted = new Map();

  async function setMuted(u, value) {
    try {
      if (value) {
        await setDoc(doc(db, "banned", u.uid), { username: u.username, createdAt: serverTimestamp() });
        setStatus(`${u.username} is muted.`);
      } else {
        await deleteDoc(doc(db, "banned", u.uid));
        setStatus(`${u.username} can post again.`);
      }
    } catch (err) {
      console.error(err);
      setStatus("Couldn't change that. This account may not be the admin.");
    }
  }

  function render() {
    list.textContent = "";
    const q = search.value.trim().toLowerCase();
    const rows = users
      .filter((u) => !q || u.username.toLowerCase().includes(q))
      .sort((a, b) => a.username.localeCompare(b.username));
    if (!rows.length) {
      list.append(el("li", "admin-note", users.length ? "No members match." : "No members yet."));
      return;
    }
    for (const u of rows) {
      const isMuted = muted.has(u.uid);
      const li = el("li", "admin-row");
      const main = el("div", "admin-row-main");
      main.append(el("strong", null, u.username));
      if (isMuted) main.append(document.createTextNode(" "), el("span", "admin-badge badge-warning", "Muted"));
      main.append(el("div", "admin-note", `Joined ${formatDate(u.createdAt)}`));
      li.append(main, button(isMuted ? "Unmute" : "Mute", () => setMuted(u, !isMuted)));
      list.append(li);
    }
  }

  search.addEventListener("input", render);

  function start() {
    return [
      onSnapshot(
        query(collection(db, "users"), limit(500)),
        (snap) => {
          users = snap.docs.map((s) => ({
            uid: s.id,
            username: s.data().username || "(unknown)",
            createdAt: s.data().createdAt,
          }));
          render();
        },
        (err) => console.error(err)
      ),
      onSnapshot(
        collection(db, "banned"),
        (snap) => {
          muted = new Map(snap.docs.map((s) => [s.id, s.data()]));
          render();
        },
        (err) => console.error(err)
      ),
    ];
  }

  render();
  return { node, start };
}

// ============================================================
// Reports tab
// ============================================================
function buildReportsTab(tabButton) {
  const node = el("section", "admin-tab");
  const list = el("ul", "admin-list");
  node.append(el("p", "admin-note", "Posts members have reported. Review them, then dismiss the report or act on it."), list);

  let reports = [];

  async function dismiss(r) {
    try {
      await deleteDoc(doc(db, "reports", r.id));
    } catch (err) {
      console.error(err);
      setStatus("Couldn't dismiss that report.");
    }
  }

  async function deletePost(r) {
    if (!confirm(r.kind === "thread" ? "Delete this thread and all its replies?" : "Delete this reply?")) return;
    try {
      if (r.kind === "thread") await deleteThread(r.threadId);
      else {
        const replyRef = doc(db, "threads", r.threadId, "replies", r.replyId);
        const replySnap = await getDoc(replyRef);
        const imageId = replySnap.exists() ? replySnap.data().imageId : null;
        await deleteDoc(replyRef);
        await deleteImage(imageId);
        await adjustReplyCount(r.threadId, -1);
      }
      const same = reports.filter(
        (x) => x.threadId === r.threadId && (r.kind === "thread" || x.replyId === r.replyId)
      );
      await Promise.all(same.map((x) => deleteDoc(doc(db, "reports", x.id))));
      setStatus("Post deleted.");
    } catch (err) {
      console.error(err);
      setStatus("Couldn't delete that post.");
    }
  }

  async function muteAuthor(r) {
    if (!confirm(`Mute ${r.author}? They won't be able to post until you unmute them.`)) return;
    try {
      await setDoc(doc(db, "banned", r.authorUid), { username: r.author, createdAt: serverTimestamp() });
      setStatus(`${r.author} is muted.`);
    } catch (err) {
      console.error(err);
      setStatus("Couldn't mute that member.");
    }
  }

  function render() {
    tabButton.textContent = reports.length ? `Reports (${reports.length})` : "Reports";
    list.textContent = "";
    if (!reports.length) {
      list.append(el("li", "admin-note", "No reports. All quiet."));
      return;
    }
    for (const r of reports) {
      const li = el("li", "admin-row admin-report");
      const main = el("div", "admin-row-main");
      main.append(
        el("strong", null, `${r.kind === "thread" ? "Thread" : "Reply"} by ${r.author}`),
        el("div", "admin-note", `in "${r.threadTitle}"`),
        el("div", "admin-excerpt", r.excerpt),
        el("div", "admin-note", `Reason: ${r.reason || "(none given)"}`),
        el("div", "admin-note", `Reported by ${r.reporterName} · ${formatDate(r.createdAt)}`)
      );

      const view = el("a", "small-btn link-button", "View");
      view.href = `forums.html#/t/${encodeURIComponent(r.threadId)}`;

      const buttons = el("div", "admin-actions");
      buttons.append(view, button("Delete post", () => deletePost(r)));
      if (r.authorUid) buttons.append(button("Mute author", () => muteAuthor(r)));
      buttons.append(button("Dismiss", () => dismiss(r)));

      li.append(main, buttons);
      list.append(li);
    }
  }

  function start() {
    return [
      onSnapshot(
        query(collection(db, "reports"), orderBy("createdAt", "desc"), limit(100)),
        (snap) => {
          reports = snap.docs.map((s) => ({ id: s.id, ...s.data() }));
          render();
        },
        (err) => console.error(err)
      ),
    ];
  }

  render();
  return { node, start };
}

// ============================================================
// Filter tab (blocked words)
// ============================================================
function buildFilterTab() {
  const node = el("section", "admin-tab");

  const words = el("textarea");
  words.placeholder = "One blocked word or phrase per line";
  words.rows = 8;
  words.maxLength = 5000;
  const note = el("p", "admin-note");
  const saveBtn = button("Save filter");
  const actions = el("div", "admin-actions");
  actions.append(saveBtn);

  node.append(
    el(
      "p",
      "admin-note",
      "Posts containing these words are rejected (whole words only, ignoring capitals and punctuation). " +
        "Usernames are blocked if they contain a word anywhere inside, so avoid short words that appear in normal names. " +
        "Letters, numbers and spaces only; you are never blocked yourself."
    ),
    words,
    note,
    actions
  );

  let dirty = false;
  words.addEventListener("input", () => {
    dirty = true;
    note.textContent = "You have unsaved changes.";
  });

  // Lowercase, keep only a-z, 0-9 and single spaces, drop blanks and duplicates.
  function cleanList(text) {
    const seen = new Set();
    for (const line of text.split("\n")) {
      const w = line.toLowerCase().replace(/[^a-z0-9 ]+/g, "").replace(/\s+/g, " ").trim().slice(0, 30);
      if (w) seen.add(w);
    }
    return [...seen].slice(0, 300);
  }

  saveBtn.addEventListener("click", async () => {
    const list = cleanList(words.value);
    saveBtn.disabled = true;
    try {
      await setDoc(wordFilterRef, { pattern: list.join("|") });
      words.value = list.join("\n");
      dirty = false;
      note.textContent = "";
      setStatus(list.length ? `Filter saved (${list.length} word${list.length === 1 ? "" : "s"}).` : "Filter cleared.");
    } catch (err) {
      console.error(err);
      setStatus("Couldn't save. This account may not be the admin.");
    } finally {
      saveBtn.disabled = false;
    }
  });

  // The filter list is public (the sign-up page needs it), so this can load right away.
  onSnapshot(
    wordFilterRef,
    (snap) => {
      if (dirty) return; // don't overwrite unsaved edits
      const p = snap.exists() ? snap.data().pattern : "";
      words.value = typeof p === "string" && p ? p.split("|").join("\n") : "";
    },
    (err) => console.error(err)
  );

  return { node };
}

// ============================================================
// Panel shell
// ============================================================
function loadMinimized() {
  try {
    return localStorage.getItem("adminPanelMinimized") === "1";
  } catch (e) {
    return false;
  }
}

function saveMinimized(value) {
  try {
    localStorage.setItem("adminPanelMinimized", value ? "1" : "0");
  } catch (e) {
    /* ignore */
  }
}

const head = el("div", "admin-panel-head");
const minimizeBtn = button("−", null, "icon-btn");
minimizeBtn.title = "Minimize";
minimizeBtn.setAttribute("aria-label", "Minimize admin panel");
head.append(el("strong", null, "Admin panel"), minimizeBtn);

const tabsBar = el("div", "admin-tabs");
const tabButtons = {};
const reportsTabButton = el("button", "small-btn tab-btn", "Reports");
reportsTabButton.type = "button";

const settingsTab = buildSettingsTab();
const bannerTab = buildBannerTab();
const joinTab = buildJoinTab();
const forumsTab = buildForumsTab();
const filterTab = buildFilterTab();
const membersTab = buildMembersTab();
const reportsTab = buildReportsTab(reportsTabButton);

const tabs = [
  ["settings", "Settings", settingsTab.node],
  ["banner", "Banner", bannerTab.node],
  ["join", "Join", joinTab.node],
  ["forums", "Forums", forumsTab.node],
  ["filter", "Filter", filterTab.node],
  ["members", "Members", membersTab.node],
  ["reports", "Reports", reportsTab.node],
];

function showTab(name) {
  for (const [id, , node] of tabs) {
    node.hidden = id !== name;
    tabButtons[id].classList.toggle("active", id === name);
  }
  try {
    localStorage.setItem("adminPanelTab", name);
  } catch (e) {
    /* ignore */
  }
}

for (const [id, label] of tabs) {
  const b = id === "reports" ? reportsTabButton : el("button", "small-btn tab-btn", label);
  b.type = "button";
  b.addEventListener("click", () => showTab(id));
  tabButtons[id] = b;
  tabsBar.append(b);
}

panel.append(head, tabsBar, ...tabs.map((t) => t[2]));

let savedTab = "settings";
try {
  savedTab = localStorage.getItem("adminPanelTab") || "settings";
} catch (e) {
  /* ignore */
}
showTab(tabs.some((t) => t[0] === savedTab) ? savedTab : "settings");

// Settings and forums are public data, so these can be wired up right away.
onSettings((s) => settingsTab.fill(s));
onForums((f) => forumsTab.fill(f));
onJoin((j) => joinTab.fill(j));

let isAdmin = false;
let minimized = loadMinimized();
let unsubs = [];

function updatePanel() {
  panel.hidden = !isAdmin || minimized;
  expandBtn.hidden = !isAdmin || !minimized;
}

minimizeBtn.addEventListener("click", () => {
  minimized = true;
  saveMinimized(true);
  updatePanel();
});

expandBtn.addEventListener("click", () => {
  minimized = false;
  saveMinimized(false);
  updatePanel();
});

// Banner history, members and reports are admin-only data: only listen while the admin is signed in.
onAuthStateChanged(auth, (user) => {
  const wasAdmin = isAdmin;
  isAdmin = isAdminUser(user);
  if (isAdmin && !wasAdmin) {
    unsubs = [...bannerTab.start(), ...membersTab.start(), ...reportsTab.start()];
  } else if (!isAdmin && wasAdmin) {
    unsubs.forEach((u) => u());
    unsubs = [];
  }
  updatePanel();
});
