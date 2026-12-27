// Chat persistence, multi-tab concurrency safety, non-destructive branch/edit state and drafts.
// On-disk schema stays compatible with legacy CUDAXceed v2 (cx_chat_<id>, cx_chat_order, cx_chat_deleted):
// existing browser chat history is preserved without migration loss, and legacy `cx_chats` is imported once.
const CHAT_KEY_PFX = "cx_chat_";
const CHAT_ORDER_KEY = "cx_chat_order";
const CHAT_DEL_KEY = "cx_chat_deleted";
const CHAT_MIGRATED_KEY = "cx_chat_migrated_v2";
const CHAT_DRAFTS_KEY = "cx_chat_drafts_v1";
const CHAT_LOCK_NAME = "cx_chat_store";

let _storageQueue = Promise.resolve();
function withStorageLock(fn) {
  const run = async () => {
    if (typeof navigator !== "undefined" && navigator.locks && typeof navigator.locks.request === "function") {
      return navigator.locks.request(CHAT_LOCK_NAME, () => fn());
    }
    return fn();
  };
  const p = _storageQueue.then(run, run);
  _storageQueue = p.catch(() => {});
  return p;
}

function readJsonKey(k, fallback) {
  try { const v = JSON.parse(localStorage.getItem(k) || ""); return v == null ? fallback : v; } catch (_) { return fallback; }
}
function writeJsonKey(k, v) {
  localStorage.setItem(k, JSON.stringify(v));
}
function makeMsgId() {
  return "m_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 8);
}
function makeChat(title = "") {
  return {
    id: "c_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 7),
    title, messages: [], deletedMsgIds: {}, rev: 1, updatedAt: Date.now(), model: "",
  };
}
function cloneMsg(m) {
  const o = Object.assign({}, m);
  if (Array.isArray(m.images)) o.images = m.images.slice();
  if (Array.isArray(m.tool_calls)) o.tool_calls = m.tool_calls.slice();
  return o;
}
function ensureChatShape(c) {
  if (!c.deletedMsgIds || typeof c.deletedMsgIds !== "object") c.deletedMsgIds = {};
  if (!Array.isArray(c.messages)) c.messages = [];
  const seen = new Set();
  for (let i = 0; i < c.messages.length; i++) {
    const m = c.messages[i];
    if (!m) continue;
    if (!m.id || seen.has(m.id)) m.id = "legacy_" + c.id + "_" + i;
    seen.add(m.id);
    if (typeof m.text !== "string") m.text = m.text == null ? "" : String(m.text);
  }
  return c;
}
function isMsgDeleted(m, delMap) {
  if (!m || !delMap) return false;
  if (m.id && delMap[m.id]) return true;
  if (m.parentUserMsgId && delMap[m.parentUserMsgId]) return true;
  return false;
}
function sanitizeChatForDisk(c, opts = {}) {
  ensureChatShape(c);
  const del = Object.assign({}, c.deletedMsgIds || {});
  // Keep tombstoned records in `messages` (recoverable non-destructively) while bounding size of very old branches.
  let msgs = (c.messages || []).filter(Boolean).map(cloneMsg);
  const MAX_KEEP_MESSAGES = 600;
  if (msgs.length > MAX_KEEP_MESSAGES) msgs = msgs.slice(msgs.length - MAX_KEEP_MESSAGES);
  const out = {
    id: c.id, title: c.title || "", messages: msgs, deletedMsgIds: del,
    rev: c.rev || 1, updatedAt: c.updatedAt || Date.now(),
  };
  if (c.model) out.model = c.model;
  if (!opts.keepModel) delete out.model;
  return out;
}
function sameChatContent(a, b) {
  if (!a || !b) return false;
  const am = a.messages || [], bm = b.messages || [];
  if (am.length !== bm.length) return false;
  for (let i = 0; i < am.length; i++) {
    if (!am[i] || !bm[i]) return false;
    if (am[i].id !== bm[i].id || (am[i].text || "") !== (bm[i].text || "") ||
        (am[i].reasoning || "") !== (bm[i].reasoning || "")) return false;
  }
  const ad = Object.keys(a.deletedMsgIds || {}).sort(), bd = Object.keys(b.deletedMsgIds || {}).sort();
  if (ad.length !== bd.length) return false;
  for (let i = 0; i < ad.length; i++) if (ad[i] !== bd[i]) return false;
  return true;
}
function mergeMessagesById(diskMsgs, localMsgs, mergedDel, activeTurnMsgId = null) {
  const out = [];
  const idxById = new Map();
  for (const m of (diskMsgs || [])) {
    if (!m) continue;
    const cm = cloneMsg(m);
    if (!idxById.has(cm.id)) { idxById.set(cm.id, out.length); out.push(cm); }
  }
  for (const m of (localMsgs || [])) {
    if (!m) continue;
    const cm = cloneMsg(m);
    if (!idxById.has(cm.id)) {
      if (cm.role === "assistant" && cm.parentUserMsgId) {
        const pIdx = out.findIndex(x => x.id === cm.parentUserMsgId);
        if (pIdx >= 0) {
          let ins = pIdx + 1;
          while (ins < out.length && out[ins].role === "assistant" && out[ins].parentUserMsgId === cm.parentUserMsgId) ins++;
          out.splice(ins, 0, cm);
          idxById.clear();
          for (let k = 0; k < out.length; k++) idxById.set(out[k].id, k);
          continue;
        }
      }
      idxById.set(cm.id, out.length);
      out.push(cm);
    } else if (activeTurnMsgId && cm.id === activeTurnMsgId) {
      out[idxById.get(cm.id)] = cm;
    }
  }
  return out;
}
function mergeTwoChats(disk, local, baseRev, activeTurnMsgId = null) {
  if (!disk) {
    const s = sanitizeChatForDisk(local, { keepModel: true });
    s.rev = Math.max(1, s.rev || 1);
    return s;
  }
  ensureChatShape(disk); ensureChatShape(local);
  const dRev = disk.rev || 0, lRev = local.rev || 0;
  const mergedDel = Object.assign({}, disk.deletedMsgIds || {}, local.deletedMsgIds || {});
  if (dRev <= baseRev && lRev > dRev) {
    const s = sanitizeChatForDisk(local, { keepModel: true });
    s.deletedMsgIds = mergedDel;
    return s;
  }
  // Concurrent edit from another tab: union by message id & tombstones (never a text-length heuristic).
  const mergedMsgs = mergeMessagesById(disk.messages, local.messages, mergedDel, activeTurnMsgId);
  return {
    id: local.id,
    title: disk.title || local.title || "",
    messages: mergedMsgs,
    deletedMsgIds: mergedDel,
    model: local.model || disk.model || "",
    rev: Math.max(dRev, lRev) + 1,
    updatedAt: Math.max(Date.now(), (disk.updatedAt || 0) + 1, local.updatedAt || 0),
  };
}
function buildEffectiveChat(disk, memChat) {
  if (!disk) {
    const c = Object.assign({}, memChat, {
      messages: (memChat.messages || []).map(cloneMsg),
      deletedMsgIds: Object.assign({}, memChat.deletedMsgIds || {}),
    });
    return ensureChatShape(c);
  }
  if (memChat && memChat._dirty) {
    const bRev = typeof memChat._baseRev === "number" ? memChat._baseRev : Math.max(0, (memChat.rev || 1) - 1);
    const m = mergeTwoChats(disk, memChat, bRev, null);
    m._baseRev = disk.rev || 1; m._dirty = true; m._saveFailed = Boolean(memChat._saveFailed);
    return m;
  }
  const d = Object.assign({}, disk, {
    messages: (disk.messages || []).map(cloneMsg),
    deletedMsgIds: Object.assign({}, disk.deletedMsgIds || {}),
    _baseRev: disk.rev || 1, _dirty: false, _saveFailed: Boolean(memChat && memChat._saveFailed),
  });
  return ensureChatShape(d);
}

function loadChatsFromStorage() {
  migrateLegacyIfNeededSync();
  const deleted = readJsonKey(CHAT_DEL_KEY, {});
  const order = readJsonKey(CHAT_ORDER_KEY, []);
  const byId = new Map();
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k || !k.startsWith(CHAT_KEY_PFX)) continue;
      const id = k.slice(CHAT_KEY_PFX.length);
      if (deleted[id]) continue;
      const rec = readJsonKey(k, null);
      if (rec && rec.id) {
        ensureChatShape(rec);
        rec._baseRev = rec.rev || 1; rec._dirty = false; rec._saveFailed = false;
        byId.set(rec.id, rec);
      }
    }
  } catch (_) {}
  // Merge any not-yet-migrated legacy chats still sitting in cx_chats.
  if (localStorage.getItem(CHAT_MIGRATED_KEY) !== "1") {
    const legacy = readJsonKey("cx_chats", []);
    if (Array.isArray(legacy)) {
      for (const c of legacy) {
        if (c && c.id && !deleted[c.id] && !byId.has(c.id)) {
          ensureChatShape(c);
          c._baseRev = c.rev || 1; c._dirty = true;
          byId.set(c.id, c);
        }
      }
    }
  }
  const out = [];
  if (Array.isArray(order)) for (const id of order) { const r = byId.get(id); if (r) { out.push(r); byId.delete(id); } }
  for (const r of byId.values()) out.push(r);
  out.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  return out;
}

function migrateLegacyIfNeededSync() {
  try {
    if (localStorage.getItem(CHAT_MIGRATED_KEY) === "1") return true;
    const legacy = readJsonKey("cx_chats", null);
    if (!Array.isArray(legacy) || !legacy.length) {
      localStorage.setItem(CHAT_MIGRATED_KEY, "1");
      return true;
    }
    const deleted = readJsonKey(CHAT_DEL_KEY, {});
    const existingOrder = readJsonKey(CHAT_ORDER_KEY, []);
    const mergedOrder = Array.isArray(existingOrder) ? existingOrder.slice() : [];
    for (const raw of legacy) {
      if (!raw || !raw.id || deleted[raw.id]) continue;
      if (!raw.rev) raw.rev = 1;
      if (!raw.updatedAt) raw.updatedAt = Date.now();
      ensureChatShape(raw);
      const k = CHAT_KEY_PFX + raw.id;
      if (!readJsonKey(k, null)) writeJsonKey(k, sanitizeChatForDisk(raw, { keepModel: true }));
      if (!mergedOrder.includes(raw.id)) mergedOrder.push(raw.id);
    }
    writeJsonKey(CHAT_ORDER_KEY, mergedOrder);
    localStorage.setItem(CHAT_MIGRATED_KEY, "1");
    return true;
  } catch (_) {
    showStorageFullWarning();
    return false;
  }
}
function migrateLegacyIfNeeded() { return withStorageLock(() => migrateLegacyIfNeededSync()); }

// Persist a chat under Web Locks with optimistic baseRev merging.
async function saveChatToDisk(c, opts = {}) {
  if (!c || !c.id) return { ok: false };
  const baseRev = typeof c._baseRev === "number" ? c._baseRev : 0;
  const activeTurnMsgId = opts.activeTurnMsgId || null;
  let conflictDetected = false;
  return withStorageLock(() => {
    const deleted = readJsonKey(CHAT_DEL_KEY, {});
    if (deleted[c.id]) return { ok: false, deleted: true };
    const disk = readJsonKey(CHAT_KEY_PFX + c.id, null);
    const diskRev = (disk && disk.rev) || 0;
    if (disk && diskRev > baseRev && !sameChatContent(disk, sanitizeChatForDisk(c, { keepModel: true }))) {
      conflictDetected = true;
    }
    let merged = mergeTwoChats(disk, c, baseRev, activeTurnMsgId);
    // Re-apply local tombstones on top so deletions win.
    for (const k of Object.keys(c.deletedMsgIds || {})) merged.deletedMsgIds[k] = c.deletedMsgIds[k];
    try {
      writeJsonKey(CHAT_KEY_PFX + c.id, merged);
      const order = readJsonKey(CHAT_ORDER_KEY, []);
      const ord = Array.isArray(order) ? order.filter(x => x !== c.id) : [];
      ord.unshift(c.id);
      writeJsonKey(CHAT_ORDER_KEY, ord.slice(0, 500));
      // Clean old tombstoned messages out of written array only for UI filtering (disk retains recoverable records).
      c.messages = (c.messages || []).filter(Boolean).map(m => cloneMsg(m));
      c.deletedMsgIds = merged.deletedMsgIds;
      c.rev = merged.rev;
      c._baseRev = merged.rev;
      c._dirty = false;
      c._saveFailed = false;
      c.updatedAt = merged.updatedAt;
      if (conflictDetected && opts.notifyConflict) showEditConflictBanner(c.id);
      return { ok: true, conflict: conflictDetected };
    } catch (_) {
      c._saveFailed = true;
      showStorageFullWarning();
      return { ok: false, quota: true };
    }
  });
}

async function deleteChatFromStorage(chatId) {
  return withStorageLock(() => {
    try {
      const deleted = readJsonKey(CHAT_DEL_KEY, {});
      deleted[chatId] = Date.now();
      writeJsonKey(CHAT_DEL_KEY, deleted);
      const order = readJsonKey(CHAT_ORDER_KEY, []);
      if (Array.isArray(order)) writeJsonKey(CHAT_ORDER_KEY, order.filter(x => x !== chatId));
      localStorage.removeItem(CHAT_KEY_PFX + chatId);
      delete chatDrafts[chatId];
      writeJsonKey(CHAT_DRAFTS_KEY, chatDrafts);
      return true;
    } catch (_) { return false; }
  });
}

let _storageWarned = false;
function showStorageFullWarning() {
  const el = document.getElementById("storageWarnBanner");
  if (el) el.hidden = false;
  if (!_storageWarned) {
    _storageWarned = true;
    if (typeof toast === "function") toast("warn", t("toast.storageFullTitle"), t("toast.storageFullText"), 8000);
  }
}
function hideStorageFullWarning() {
  const el = document.getElementById("storageWarnBanner");
  if (el) el.hidden = true;
}

function showEditConflictBanner(chatId) {
  if (typeof toast === "function") {
    toast("warn", "edit_conflict", currentLang === "zh"
      ? "此会话在另一个标签页被修改过，已自动合并双方分支（edit_conflict）。"
      : "This chat was modified in another tab; branches were merged (edit_conflict).", 6000);
  }
}

// ---------------- Drafts (per-chat, epoch-guarded) ----------------
let chatDrafts = readJsonKey(CHAT_DRAFTS_KEY, {});
if (!chatDrafts || typeof chatDrafts !== "object") chatDrafts = {};
let draftEpoch = 0;
const recoveredDrafts = new Set(Object.keys(chatDrafts).filter(k => chatDrafts[k] && chatDrafts[k].text));

function saveChatDraft(chatId, text) {
  if (!chatId) return;
  const ep = ++draftEpoch;
  if (text && text.trim()) chatDrafts[chatId] = { text, epoch: ep, updatedAt: Date.now() };
  else delete chatDrafts[chatId];
  return withStorageLock(() => {
    try {
      // Only write if this is still the latest draft update.
      if (ep === draftEpoch) {
        writeJsonKey(CHAT_DRAFTS_KEY, chatDrafts);
        const cur = chatDrafts[chatId];
        if (cur) cur.epoch = ep;
      }
    } catch (_) { /* drafts are best-effort; chat saves surface quota errors */ }
  });
}
function loadChatDraft(chatId) {
  return chatDrafts[chatId] ? chatDrafts[chatId].text || "" : "";
}
function showRecoveredDraftBannerIfNeeded(chatId) {
  let b = document.getElementById("recoveredDraftBanner");
  if (!b) {
    b = document.createElement("div");
    b.id = "recoveredDraftBanner";
    b.className = "banner";
    b.hidden = true;
    document.body.appendChild(b);
  }
  if (chatId && recoveredDrafts.has(chatId) && loadChatDraft(chatId)) {
    b.innerHTML = `<span>${escapeHtml(currentLang === "zh" ? "已恢复上次未发送的草稿。" : "Recovered your unsent draft.")}</span>` +
      `<button type="button" class="st-btn st-btn--ghost st-btn--sm" id="dismiss-draft-banner">${escapeHtml(t("common.ok"))}</button>`;
    b.hidden = false;
    const btn = document.getElementById("dismiss-draft-banner");
    if (btn) btn.onclick = () => { recoveredDrafts.delete(chatId); b.hidden = true; };
  } else {
    b.hidden = true;
  }
}

// ---------------- Non-destructive edit state & branches ----------------
let editingState = null;  // { chatId, msgId, baseRev, baseDiskRev, origText }

function showEditMode(chatId, msgId, origText) {
  const c = (typeof chats !== "undefined" ? chats : []).find(x => x.id === chatId);
  const rev = c ? (c.rev || 1) : 1;
  const baseDiskRev = c ? (c._baseRev != null ? c._baseRev : rev) : rev;
  editingState = { chatId, msgId, baseRev: rev, baseDiskRev, origText: origText || "" };
  const banner = document.getElementById("editBanner");
  if (banner) banner.hidden = false;
  if (typeof focusComposer === "function") focusComposer();
}

function clearEditMode() {
  editingState = null;
  const banner = document.getElementById("editBanner");
  if (banner) banner.hidden = true;
}

// Tombstone a message id (and branch helpers reference parentUserMsgId so sibling replies stay ordered).
function replaceMsgId(chat, oldMsgId) {
  if (chat && oldMsgId) {
    chat.deletedMsgIds = chat.deletedMsgIds || {};
    chat.deletedMsgIds[oldMsgId] = Date.now();
  }
}

// Effective linear message chain for OpenAI / UI rendering (excludes tombstoned messages and superseded branches).
function effectiveMessages(chat, includeTombstoned = false) {
  if (!chat) return [];
  const del = chat.deletedMsgIds || {};
  const visible = (chat.messages || []).filter(m => m && (includeTombstoned || !isMsgDeleted(m, del)));
  // Group assistant siblings under the same parentUserMsgId: keep the latest non-deleted reply per user turn.
  const byParent = new Map();
  for (const m of visible) {
    if (m.role === "assistant" && m.parentUserMsgId) {
      if (!byParent.has(m.parentUserMsgId)) byParent.set(m.parentUserMsgId, []);
      byParent.get(m.parentUserMsgId).push(m);
    }
  }
  const out = [];
  const emittedParent = new Set();
  for (const m of visible) {
    if (m.role === "assistant" && m.parentUserMsgId) {
      const group = byParent.get(m.parentUserMsgId) || [m];
      const chosen = group[group.length - 1];
      if (emittedParent.has(m.parentUserMsgId)) continue;
      emittedParent.add(m.parentUserMsgId);
      // Emit chosen only at the position of its latest sibling in array order:
      if (chosen === m || chosen.id === m.id) out.push(m);
    } else {
      out.push(m);
    }
  }
  return out;
}

// Build OpenAI `messages` array from a chat's effective history (up to `beforeMsgId` exclusive if editing).
function buildOpenAIMessages(chat, opts = {}) {
  let list = effectiveMessages(chat).filter(m => !m._streaming && !(m.role === "assistant" && !m.text && !(m.tool_calls && m.tool_calls.length)));
  if (opts.beforeMsgId) {
    const idx = list.findIndex(m => m.id === opts.beforeMsgId);
    if (idx >= 0) list = list.slice(0, idx);
  } else if (opts.fromUserMsgId) {
    const idx = list.findIndex(m => m.id === opts.fromUserMsgId);
    if (idx >= 0) list = list.slice(0, idx + 1);
  }
  const sys = (opts.systemPrompt || "").trim();
  const out = [];
  if (sys) out.push({ role: "system", content: sys });
  for (const m of list) {
    if (m.role === "user") {
      if (Array.isArray(m.images) && m.images.length) {
        const parts = m.images.map(u => ({ type: "image_url", image_url: { url: u } }));
        if (m.text) parts.push({ type: "text", text: m.text });
        out.push({ role: "user", content: parts });
      } else {
        out.push({ role: "user", content: m.text || "" });
      }
    } else if (m.role === "assistant") {
      const o = { role: "assistant", content: m.text || "" };
      if (opts.keepReasoning && m.reasoning) o.reasoning_content = m.reasoning;
      if (m.tool_calls && m.tool_calls.length) {
        o.tool_calls = m.tool_calls.map(tc => ({
          id: tc.id || makeMsgId(), type: "function",
          function: { name: (tc.function && tc.function.name) || "", arguments: (tc.function && tc.function.arguments) || "{}" },
        }));
      }
      out.push(o);
    }
  }
  return out;
}
