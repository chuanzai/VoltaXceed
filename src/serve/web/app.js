// Main Web console controller for VoltaXceed (`vx serve`).
// Strata-inspired layout: Chat / Monitor / Requests (API Monitor) / Models / About.
// Zero CDN, zero external libraries; works both on enhanced backends (/api/dashboard, /api/requests)
// and on older binaries via automatic fallback to /health + /slots + /v1/status + local request log.

const $ = id => document.getElementById(id);
const API_KEY_STORAGE = "cx_api_key";
let apiKey = "";
try { apiKey = localStorage.getItem(API_KEY_STORAGE) || ""; } catch (_) {}
let themePref = "system";
try { themePref = localStorage.getItem("vx_theme") || localStorage.getItem("cx_theme") || "system"; } catch (_) {}

let health = null;
let props = null;
let statusJson = {};
let slotsArr = [];
let modelsList = [];
let loadedModels = new Set();
let needsLoad = false;
let lastDash = null;
let dashboardSupported = null;   // null = unknown, true/false
let requestsApiSupported = null; // null = unknown, true/false
let dashInFlight = false;
let dashFailCount = 0;
let lastDashOkAt = 0;
let propsLoaded = false;

// Live series for Monitor chart.
const chartHist = [];  // [{t, d, p, g}]
const MAX_CHART_PTS = 90;

// Chat state
let chats = [];
let activeChatId = null;
let pinnedChatId = null;  // last open chat persisted across reloads
try { pinnedChatId = localStorage.getItem("vx_pinned_chat") || null; } catch (_) {}
const msgEls = new Map();
let pendingImages = [];
let settings = {
  temperature: 0.7, top_p: 0.95, top_k: 20, min_p: 0, repeat_penalty: 1.05,
  presence_penalty: 0, frequency_penalty: 0, max_tokens: 4096, seed: "",
  thinking: "high", format: "text", stream: true, keepReasoning: false, system: "",
};
let uiPrefs = { showReason: false, enterSend: true };
try {
  const savedS = JSON.parse(localStorage.getItem("vx_sampling") || "null");
  if (savedS && typeof savedS === "object") settings = Object.assign(settings, savedS);
  const savedP = JSON.parse(localStorage.getItem("vx_ui_prefs") || "null");
  if (savedP && typeof savedP === "object") uiPrefs = Object.assign(uiPrefs, savedP);
} catch (_) {}
function persistSettings() {
  try { localStorage.setItem("vx_sampling", JSON.stringify(settings)); } catch (_) {}
}

let sendingPending = false;
let activeSendToken = null;  // { token, chatId, abort: AbortController, reqId, assistantId }
let selectedModelId = "";

// Requests page state
let reqRecords = [];
let reqSelected = null;  // { id, started_at }
let reqDetail = null;
let reqPane = "input";
let reqReading = false;
const localRequests = [];  // fallback in-browser log when backend lacks /api/requests
let localReqSeq = 1;

function saveUiPrefs() {
  try { localStorage.setItem("vx_ui_prefs", JSON.stringify(uiPrefs)); } catch (_) {}
}

// ------------------------------------------------------------------ Utilities
function toast(kind, title, text = "", ms = 3800) {
  const box = $("toasts");
  if (!box) return;
  const el = document.createElement("div");
  el.className = "toast toast--" + (["success", "warn", "error", "info"].includes(kind) ? kind : "info");
  const wrap = document.createElement("div");
  wrap.style.flex = "1";
  const b = document.createElement("strong");
  b.textContent = title || "";
  wrap.appendChild(b);
  if (text) {
    const d = document.createElement("div");
    d.className = "muted";
    d.textContent = text;
    wrap.appendChild(d);
  }
  el.appendChild(wrap);
  box.appendChild(el);
  while (box.children.length > 5) box.removeChild(box.firstChild);
  setTimeout(() => { if (el.parentNode) el.parentNode.removeChild(el); }, ms);
}

async function copyText(text) {
  const s = String(text == null ? "" : text);
  let ok = false;
  if (navigator.clipboard && window.isSecureContext) {
    try { await navigator.clipboard.writeText(s); ok = true; } catch (_) {}
  }
  if (!ok) {
    // Fallback for plain HTTP LAN access (http://192.168.x.x) where Clipboard API is unavailable.
    const ta = document.createElement("textarea");
    ta.value = s;
    ta.style.cssText = "position:fixed;left:-9999px;top:0;opacity:0";
    document.body.appendChild(ta);
    ta.focus(); ta.select();
    try { ok = document.execCommand("copy"); } catch (_) {}
    document.body.removeChild(ta);
  }
  toast(ok ? "success" : "warn", t("common.copy"), ok ? (s.slice(0, 40) || "") : s.slice(0, 60), ok ? 1500 : 3500);
}

function downloadText(filename, text, mime = "text/plain;charset=utf-8") {
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { document.body.removeChild(a); URL.revokeObjectURL(url); }, 500);
}

function fmtTime(sec) {
  if (!Number.isFinite(sec)) return "—";
  return new Date(sec * 1000).toLocaleTimeString([], { hour12: false });
}
function fmtDur(s) {
  if (!Number.isFinite(s) || s < 0) return "—";
  return s >= 100 ? Math.round(s) + " s" : s.toFixed(2) + " s";
}
function fmtInt(n) {
  if (!Number.isFinite(n)) return "—";
  return Number(n).toLocaleString();
}
function escAttr(s) { return escapeHtml(String(s == null ? "" : s)).replace(/`/g, "&#96;"); }

// ------------------------------------------------------------------ Theme & language
function applyTheme() {
  const dark = themePref === "dark" || (themePref !== "light" && window.matchMedia && matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  document.documentElement.dataset.themePref = themePref;
  const use = $("theme-icon-use");
  if (use) use.setAttribute("href", dark ? "#i-sun" : "#i-moon");
  document.querySelectorAll("#theme-seg button").forEach(b => b.setAttribute("aria-checked", String(b.dataset.v === themePref)));
  if (currentTab === "monitor") drawRateChart();
}
function setTheme(pref) {
  themePref = ["dark", "light", "system"].includes(pref) ? pref : "system";
  try { localStorage.setItem("vx_theme", themePref); } catch (_) {}
  applyTheme();
}
function setLang(lang) {
  currentLang = lang;
  try { localStorage.setItem("vx_ui_lang", lang); } catch (_) {}
  applyI18n();
  renderChat();
  renderSidebar();
  renderMonitor(lastDash);
  renderModels();
  renderReqList();
  if (reqDetail) renderReqDetailContent();
  updatePillFromDash();
}

// ------------------------------------------------------------------ Networking
async function apiFetch(path, opts = {}) {
  const headers = Object.assign({}, opts.headers || {});
  if (apiKey) {
    headers["Authorization"] = "Bearer " + apiKey;
    headers["x-api-key"] = apiKey;
  }
  const isBody = opts.body !== undefined && opts.body !== null;
  if (isBody && !headers["Content-Type"] && !(opts.body instanceof FormData)) headers["Content-Type"] = "application/json";
  return fetch(path, Object.assign({}, opts, { headers }));
}

function setAuthBanner(open) {
  const b = $("authBanner");
  if (b) b.hidden = !open;
  if (open) {
    const inp = $("auth-key-input");
    if (inp && !inp.value) inp.value = apiKey;
  }
}
function saveApiKey(key) {
  apiKey = (key || "").trim();
  try { if (apiKey) localStorage.setItem(API_KEY_STORAGE, apiKey); else localStorage.removeItem(API_KEY_STORAGE); } catch (_) {}
  $("about-api-key").value = apiKey;
  setAuthBanner(false);
  hideUiError();
  toast("success", t("toast.keySaved"), "");
  loadPropsAndModels(true);
  pollDashboard(true);
  refreshRequests();
}
function showUiError(msg) {
  $("ui-error-text").textContent = String(msg || "");
  $("uiErrorBanner").hidden = false;
}
function hideUiError() { $("uiErrorBanner").hidden = true; }

function setPill(state, text) {
  const p = $("pill");
  if (!p) return;
  if (p.dataset.state !== state) p.dataset.state = state;
  const pt = $("pill-text");
  if (pt && pt.textContent !== text) pt.textContent = text;
}
function updatePillFromDash() {
  if (!lastDash) return;
  const live = lastDash.live || {};
  const h = lastDash.health || health || {};
  if (dashFailCount >= 3) { setPill("error", t("pill.unreachable")); return; }
  const map = {
    idle: ["idle", t("pill.idle")], generating: ["generating", t("pill.generating")],
    reading: ["reading", t("pill.reading")], queued: ["queued", t("pill.queued")],
    loading: ["loading", t("pill.loading")], sleeping: ["idle", t("pill.sleeping")],
    unloaded: ["idle", t("pill.unloaded")],
  };
  const item = map[live.state] || (h.loaded ? ["ok", t("pill.ready")] : ["loading", t("pill.loading")]);
  setPill(item[0], item[1]);
}

async function loadHealth() {
  try {
    const r = await apiFetch("/health", { cache: "no-store" });
    const d = await r.json().catch(() => null);
    if (r.status === 401 || r.status === 403) { setAuthBanner(true); setPill("error", t("pill.keyNeeded")); return; }
    if (!d || typeof d !== "object") return;
    health = d;
    if (r.ok && !health.faulted) setAuthBanner(false);
    // Server default max_tokens hint (preserved exact check).
    if (Number.isFinite(d.default_max_tokens) && d.default_max_tokens > 0) {
      const stored = Number(settings.max_tokens);
      if (!Number.isFinite(stored) || stored <= 0 || stored > d.default_max_tokens * 2) settings.max_tokens = d.default_max_tokens;
    }
    if (d.model && d.loaded) loadedModels.add(d.model);
    needsLoad = d.loaded === false;
    renderEmptySubtitle();
    if (!propsLoaded) loadPropsAndModels(false);
    if (currentTab === "models") renderModels();
  } catch (_) {
    if (!lastDash) setPill("error", t("pill.unreachable"));
  }
}

async function loadPropsAndModels(force) {
  if (propsLoaded && !force) return;
  try {
    const r = await apiFetch("/props", { cache: "no-store" });
    if (r.ok) {
      const p = await r.json().catch(() => null);
      if (p && typeof p === "object") {
        props = p;
        propsLoaded = true;
        const defs = (p.default_generation_settings && p.default_generation_settings.params) || {};
        // Only fill parameters the user has not customized in localStorage yet on very first load.
        if (!localStorage.getItem("vx_sampling")) {
          for (const k of ["temperature", "top_p", "top_k", "min_p", "repeat_penalty", "presence_penalty", "frequency_penalty"]) {
            if (Number.isFinite(defs[k])) settings[k] = defs[k];
          }
        }
        persistSettings();
        renderAbout();
      }
    }
  } catch (_) {}
  try {
    const r = await apiFetch("/v1/models", { cache: "no-store" });
    if (r.ok) {
      const m = await r.json().catch(() => null);
      if (m && Array.isArray(m.data)) {
        modelsList = m.data;
        loadedModels = new Set();
        for (const item of m.data) if (item.loaded) loadedModels.add(item.id);
        if (health && health.loaded && health.model) loadedModels.add(health.model);
        renderModelSelect();
        renderModels();
      }
    }
  } catch (_) {}
}

// ------------------------------------------------------------------ Dashboard polling & fallback
async function pollDashboard(force) {
  if (dashInFlight || (document.hidden && !force)) return;
  dashInFlight = true;
  try {
    let m = null;
    if (dashboardSupported !== false) {
      try {
        const r = await apiFetch("/api/dashboard", { cache: "no-store" });
        if (r.status === 404) {
          dashboardSupported = false;
        } else if (r.status === 401 || r.status === 403) {
          setAuthBanner(true); setPill("error", t("pill.keyNeeded")); dashFailCount = 0;
          return;
        } else if (r.ok) {
          dashboardSupported = true;
          m = await r.json();
          setAuthBanner(false);
        } else {
          throw new Error("HTTP " + r.status);
        }
      } catch (err) {
        if (dashboardSupported === true) {
          // Transient failure on enhanced backend: count failure and surface stale note.
          dashFailCount++;
        } else {
          dashboardSupported = false;  // fall back to classic endpoints
        }
      }
    }
    if (!dashboardSupported && dashboardSupported !== null) {
      m = await fetchLegacySnapshot();
    }
    if (m) {
      lastDash = m;
      lastDashOkAt = Date.now();
      dashFailCount = 0;
      hideUiError();
      if (m.health) {
        health = m.health;
        needsLoad = health.loaded === false;
      }
      if (m.status) statusJson = m.status;
      if (m.props && m.props.default_generation_settings && !propsLoaded) props = m.props;
      if (Array.isArray(m.slots)) slotsArr = m.slots;
      if (m.models && Array.isArray(m.models.data)) {
        modelsList = m.models.data;
        loadedModels = new Set(modelsList.filter(x => x.loaded).map(x => x.id));
        if (health && health.loaded && health.model) loadedModels.add(health.model);
        renderModelSelect();
      }
      const live = m.live || {};
      const hw = m.hardware || {};
      const g0 = Array.isArray(hw.gpus) && hw.gpus.length ? hw.gpus[0] : null;
      chartHist.push({ t: Date.now(), d: Number(live.decode_tps) || 0, p: Number(live.prefill_tps) || 0, g: g0 && Number.isFinite(g0.util_pct) ? g0.util_pct : null });
      if (chartHist.length > MAX_CHART_PTS) chartHist.shift();
      updatePillFromDash();
      renderMonitor(m);
      if (currentTab === "models") renderModels();
      renderEmptySubtitle();
      if (currentTab === "chat" && health) renderCtxChip();
    }
  } catch (_) {
    dashFailCount++;
    if (dashFailCount >= 3) setPill("error", t("pill.unreachable"));
  } finally {
    dashInFlight = false;
  }
}

async function fetchLegacySnapshot() {
  // Used when server binary predates /api/dashboard. Still renders full Monitor from classic endpoints.
  let h = health || { loaded: false, status: "loading" };
  try {
    const hr = await apiFetch("/health", { cache: "no-store" });
    const hj = await hr.json().catch(() => null);
    if (hj && typeof hj === "object") h = hj;
  } catch (_) { throw new Error("unreachable"); }
  health = h;
  let sd = slotsArr;
  try {
    const sr = await apiFetch("/slots", { cache: "no-store" });
    if (sr.ok) {
      const parsed = await sr.json().catch(() => []);
      sd = Array.isArray(parsed) ? parsed : (parsed && Array.isArray(parsed.slots) ? parsed.slots : (Array.isArray(sd) ? sd : []));
    }
  } catch (_) {}
  let st = statusJson;
  try {
    const vr = await apiFetch("/v1/status", { cache: "no-store" });
    if (vr.ok) st = await vr.json().catch(() => st);
  } catch (_) {}
  if (!propsLoaded) loadPropsAndModels(false);

  // Compute live tok/s from slot n_decoded deltas on client.
  const prev = lastDash && lastDash.live;
  const now = Date.now();
  let dt = 1;
  let dec = 0, pref = 0;
  if (window._legacyPrevSlots && window._legacyPrevAt) {
    dt = Math.max(0.3, (now - window._legacyPrevAt) / 1000);
    const prevMap = window._legacyPrevSlots;
    for (const s of (sd || [])) {
      const id = s.id;
      const before = prevMap[id];
      if (before != null && s.n_decoded >= before) dec += (s.n_decoded - before);
    }
  }
  const pmap = {};
  for (const s of (sd || [])) pmap[s.id] = s.n_decoded || 0;
  window._legacyPrevSlots = pmap;
  window._legacyPrevAt = now;
  const active = Number(h.active_slots) || 0;
  const queued = (st.scheduler && st.scheduler.queued) || 0;
  const sleeping = st.requests && st.requests.sleeping;
  let state = "idle";
  if (h.status === "loading") state = "loading";
  else if (sleeping) state = "sleeping";
  else if (!h.loaded) state = "unloaded";
  else if (active > 0) {
    state = "generating";
    if (sd.some(s => s.is_processing && s.n_fed < s.n_prompt)) state = "reading";
  } else if (queued > 0) state = "queued";
  return {
    ts: now / 1000, health: h, status: st || {}, slots: sd || [], props: props || {},
    models: { data: modelsList }, hardware: { gpus: [] },
    live: {
      state, active, queued, decode_tps: active > 0 ? Math.round(dec / dt * 10) / 10 : 0,
      prefill_tps: pref, kv_used_pct: Number(h.kv_used_pct) || 0,
    },
  };
}

// ------------------------------------------------------------------ Tabs & routing
let currentTab = "chat";
function setTab(tab, pushHash = true) {
  const valid = ["chat", "monitor", "requests", "about"];
  if (tab === "models") tab = "about";
  if (!valid.includes(tab)) tab = "chat";
  currentTab = tab;
  // Top bar mirrors Strata (Chat / Monitor / About): API Monitor is a sub-page under Monitor.
  const navTab = tab === "requests" ? "monitor" : tab;
  document.querySelectorAll(".st-tab[data-tab]").forEach(b => b.setAttribute("aria-selected", String(b.dataset.tab === navTab)));
  for (const v of ["chat", "monitor", "requests", "about"]) {
    const el = $("view-" + v);
    if (el) el.hidden = v !== tab;
  }
  if (pushHash) {
    const targetHash = tab === "chat" ? "/" : ("#" + tab);
    if (location.hash !== targetHash) history.replaceState(null, "", targetHash);
  }
  if (tab === "monitor") { pollDashboard(true).then(() => drawRateChart()); refreshRequests(); }
  if (tab === "requests") { refreshRequests(); }
  if (tab === "about") { loadPropsAndModels(true).then(() => renderModels()); renderModels(); renderAbout(); }
  if (tab === "chat") { renderChat(); renderModelSelect(); }
}
function initialRoute() {
  const p = location.pathname;
  const h = (location.hash || "").replace(/^#/, "");
  if (p === "/monitor" || p === "/monitor.html" || h === "monitor-page" || h === "requests") return "requests";
  if (h === "models") return "about";
  if (["chat", "monitor", "about"].includes(h)) return h;
  return "chat";
}

// ------------------------------------------------------------------ Chat sidebar & persistence
function currentChat() { return chats.find(c => c.id === activeChatId) || null; }

function chatTitle(c) {
  if (c.title) return c.title;
  const first = (c.messages || []).find(m => m.role === "user" && !isMsgDeleted(m, c.deletedMsgIds));
  const txt = first ? (first.text || "").trim().replace(/\s+/g, " ") : "";
  return txt.slice(0, 28) || (currentLang === "zh" ? "新对话" : currentLang === "ko" ? "새 채팅" : "New chat");
}

function renderSidebar() {
  const box = $("sidebar-list");
  if (!box) return;
  const q = ($("sidebar-search").value || "").trim().toLowerCase();
  box.innerHTML = "";
  const sorted = chats.filter(c => {
    if (!q) return true;
    const t0 = chatTitle(c).toLowerCase();
    return t0.includes(q) || (c.messages || []).some(m => (m.text || "").toLowerCase().includes(q));
  });
  if (!sorted.length) {
    const p = document.createElement("p");
    p.className = "muted small";
    p.style.padding = "8px";
    p.textContent = currentLang === "zh" ? "暂无会话" : "No chats yet";
    box.appendChild(p);
    return;
  }
  for (const c of sorted) {
    const row = document.createElement("div");
    row.className = "chat-item";
    row.setAttribute("aria-current", String(c.id === activeChatId));
    row.style.cursor = "pointer";
    row.tabIndex = 0;
    const span = document.createElement("span");
    span.className = "chat-item__title";
    span.textContent = chatTitle(c);
    span.title = chatTitle(c);
    row.appendChild(span);
    const del = document.createElement("button");
    del.type = "button";
    del.className = "chat-item__del";
    del.title = t("chat.delete");
    del.innerHTML = '<svg class="st-icon st-icon--sm"><use href="#i-trash"/></svg>';
    del.onclick = async ev => {
      ev.stopPropagation();
      if (!confirm(currentLang === "zh" ? "删除此会话？此操作不可撤销。" : "Delete this chat? This cannot be undone.")) return;
      await removeChat(c.id);
    };
    row.appendChild(del);
    row.onclick = () => openChat(c.id);
    row.onkeydown = e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openChat(c.id); } };
    box.appendChild(row);
  }
}

async function switchActiveChat(nextId, saveOldDraft = true) {
  const prev = currentChat();
  if (prev && saveOldDraft && $("input")) saveChatDraft(prev.id, $("input").value);
  activeChatId = nextId || null;
  pinnedChatId = activeChatId;
  try { if (pinnedChatId) localStorage.setItem("vx_pinned_chat", pinnedChatId); } catch (_) {}
  clearEditMode();
  pendingImages = [];
  renderAttachments();
  renderChat();
  renderSidebar();
  const inp = $("input");
  if (inp) {
    inp.value = nextId ? loadChatDraft(nextId) : "";
    autoGrowInput();
  }
  showRecoveredDraftBannerIfNeeded(nextId);
}

function openChat(id) {
  if (id === activeChatId) {
    $("sidebar").classList.remove("open");
    return;
  }
  switchActiveChat(id, true);
  $("sidebar").classList.remove("open");
}

function newChat() {
  const c = makeChat("");
  c._dirty = false;
  // Lazily persist once first message is added (keeps empty clicks clean).
  chats.unshift(c);
  switchActiveChat(c.id, true);
  $("input").value = "";
  $("sidebar").classList.remove("open");
  focusComposer();
}

async function removeChat(id) {
  const idx = chats.findIndex(c => c.id === id);
  if (idx >= 0) chats.splice(idx, 1);
  await deleteChatFromStorage(id);
  if (activeChatId === id) {
    const next = chats[0];
    if (next) await switchActiveChat(next.id, false);
    else newChat();
  } else renderSidebar();
}

async function persistChat(c, opts = {}) {
  if (!c) return;
  const res = await saveChatToDisk(c, opts);
  if (res.ok) hideStorageFullWarning();
  return res;
}

// ------------------------------------------------------------------ Model select & context chip
function renderModelSelect() {
  const sel = $("chat-model-select");
  if (!sel) return;
  const cur = sel.value;
  sel.innerHTML = "";
  if (!modelsList.length) {
    const o = document.createElement("option");
    o.value = (health && health.model) || selectedModelId || "";
    o.textContent = (health && health.model) ? health.model : "default";
    sel.appendChild(o);
    selectedModelId = o.value;
    return;
  }
  for (const m of modelsList) {
    const o = document.createElement("option");
    o.value = m.id;
    const isLoaded = m.loaded || loadedModels.has(m.id);
    o.textContent = m.id + (isLoaded ? "" : (currentLang === "zh" ? "（未加载）" : " (not loaded)"));
    sel.appendChild(o);
  }
  const activeId = (health && health.model) || (modelsList.find(m => m.loaded || loadedModels.has(m.id)) || {}).id;
  const want = modelsList.some(m => m.id === selectedModelId) ? selectedModelId : activeId;
  if (want) { sel.value = want; selectedModelId = want; }
  else if (cur) sel.value = cur;
}

function renderEmptySubtitle() {
  const el = $("chat-empty-sub");
  if (!el) return;
  if (health && health.model) {
    el.textContent = t("chat.subtitleReady", { model: health.model, ctx: fmtInt(health.max_context || (props && props.default_generation_settings && props.default_generation_settings.n_ctx) || 0) });
  } else {
    el.textContent = t("chat.subtitleLoading");
  }
  const grid = $("suggest-grid");
  if (grid && !grid.children.length) {
    for (let i = 1; i <= 4; i++) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "suggest-card";
      b.innerHTML = `<strong>${escapeHtml(t("suggest." + i + ".title"))}</strong><span class="muted">${escapeHtml(t("suggest." + i + ".prompt"))}</span>`;
      b.onclick = () => { $("input").value = t("suggest." + i + ".prompt"); autoGrowInput(); sendMessage({}); };
      grid.appendChild(b);
    }
  }
}

function estimateTokens(c) {
  if (!c) return 0;
  let chars = 0;
  for (const m of effectiveMessages(c)) {
    chars += (m.text || "").length + (m.reasoning || "").length * 0.5 + ((m.images && m.images.length) ? 1000 : 0);
    if (m.tool_calls) chars += JSON.stringify(m.tool_calls).length;
  }
  return Math.round(chars / 2.6);
}
function renderCtxChip() {
  const el = $("ctx-chip");
  if (!el) return;
  const c = currentChat();
  const est = estimateTokens(c);
  const maxC = (health && health.max_context) || (props && props.default_generation_settings && props.default_generation_settings.n_ctx) || 0;
  el.textContent = est ? `≈ ${fmtInt(est)}${maxC ? " / " + fmtInt(maxC) : ""} tok` : (maxC ? `ctx ${fmtInt(maxC)}` : "—");
}

// ------------------------------------------------------------------ Chat rendering
function focusComposer() { const i = $("input"); if (i) i.focus(); }
function autoGrowInput() {
  const i = $("input");
  if (!i) return;
  i.style.height = "auto";
  i.style.height = Math.min(220, Math.max(26, i.scrollHeight)) + "px";
}
function updateSendButton() {
  const inp = $("input");
  const hasText = inp && inp.value.trim().length > 0;
  $("send-btn").disabled = sendingPending || (!hasText && pendingImages.length === 0);
  $("stop-btn").hidden = !sendingPending;
  $("send-btn").hidden = sendingPending;
  $("attach-btn").disabled = health ? health.vision === false : false;
}

function renderAttachments() {
  const box = $("attachments");
  box.innerHTML = "";
  box.hidden = pendingImages.length === 0;
  pendingImages.forEach((u, idx) => {
    const chip = document.createElement("div");
    chip.className = "att-chip";
    const img = document.createElement("img");
    img.src = u;
    chip.appendChild(img);
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = "×";
    b.onclick = () => { pendingImages.splice(idx, 1); renderAttachments(); updateSendButton(); };
    chip.appendChild(b);
    box.appendChild(chip);
  });
}

function addImagesFromFiles(fileList) {
  const files = Array.from(fileList || []).filter(f => f.type && f.type.startsWith("image/"));
  if (!files.length) return;
  if (health && health.vision === false) {
    toast("warn", "Vision", currentLang === "zh" ? "当前模型未开启视觉（vision=false）" : "Vision is not enabled on this model", 4500);
    return;
  }
  for (const f of files.slice(0, 6)) {
    const reader = new FileReader();
    reader.onload = () => {
      pendingImages.push(String(reader.result));
      renderAttachments();
      updateSendButton();
    };
    reader.readAsDataURL(f);
  }
}

function makeMsgElement(m, chat) {
  const wrap = document.createElement("div");
  wrap.className = m.role === "user" ? "msg msg--user" : "msg msg--assistant";
  wrap.dataset.msgId = m.id;
  const refs = { root: wrap };
  if (m.role === "user") {
    const bubble = document.createElement("div");
    bubble.className = "msg-bubble";
    wrap.appendChild(bubble);
    refs.bubble = bubble;
    const meta = document.createElement("div");
    meta.className = "msg-meta";
    refs.meta = meta;
    wrap.appendChild(meta);
  } else {
    const av = document.createElement("div");
    av.className = "msg-avatar";
    av.innerHTML = '<svg class="st-icon"><use href="#i-zap"/></svg>';
    wrap.appendChild(av);
    const body = document.createElement("div");
    body.className = "msg-body";
    const reasonBox = document.createElement("details");
    reasonBox.className = "reasoning-box";
    reasonBox.hidden = true;
    reasonBox.innerHTML = `<summary><span>${escapeHtml(currentLang === "zh" ? "推理过程" : currentLang === "ko" ? "추론 과정" : "Reasoning")}</span><span class="reason-time"></span></summary><div class="reasoning-body"></div>`;
    const tcBox = document.createElement("div");
    tcBox.className = "tool-calls";
    tcBox.hidden = true;
    const content = document.createElement("div");
    content.className = "md-body";
    const streamStats = document.createElement("div");
    streamStats.className = "stream-stats";
    streamStats.hidden = true;
    const meta = document.createElement("div");
    meta.className = "msg-meta";
    body.append(reasonBox, tcBox, content, streamStats, meta);
    wrap.appendChild(body);
    Object.assign(refs, { reasonBox, reasonBody: reasonBox.querySelector(".reasoning-body"), reasonTime: reasonBox.querySelector(".reason-time"), tcBox, content, streamStats, meta });
  }
  fillMsgElement(refs, m, chat, true);
  msgEls.set(m.id, refs);
  return wrap;
}

function fillMsgElement(refs, m, chat, forceFull) {
  if (m.role === "user") {
    const sig = (m.text || "") + "|" + JSON.stringify(m.images || []) + "|" + m.id;
    if (forceFull || refs.sig !== sig) {
      refs.sig = sig;
      refs.bubble.innerHTML = "";
      if (m.images && m.images.length) {
        const imw = document.createElement("div");
        imw.className = "msg-images";
        m.images.forEach(u => {
          const im = document.createElement("img");
          im.src = u; im.alt = "attachment";
          imw.appendChild(im);
        });
        refs.bubble.appendChild(imw);
      }
      const tdiv = document.createElement("div");
      tdiv.textContent = m.text || "";
      refs.bubble.appendChild(tdiv);
    }
    if (forceFull || !refs.metaDone) {
      refs.meta.innerHTML = "";
      refs.meta.insertAdjacentHTML("beforeend", msgActionsHtml("user", m));
      bindMsgActions(refs.meta, m, chat);
      refs.metaDone = true;
    }
    return;
  }

  // Assistant message
  const hasReason = Boolean(m.reasoning);
  refs.reasonBox.hidden = !hasReason;
  if (hasReason) {
    refs.reasonBody.textContent = m.reasoning;
    if (m._streaming) refs.reasonBox.open = true;
    else if (uiPrefs.showReason && !refs._userToggledReason) refs.reasonBox.open = true;
    const chars = m.reasoning.length;
    refs.reasonTime.textContent = `(${fmtInt(Math.round(chars / 2.5))} tok)`;
  }

  // Tool calls
  const tcs = m.tool_calls || [];
  refs.tcBox.hidden = tcs.length === 0;
  const tcSig = JSON.stringify(tcs);
  if (refs.tcSig !== tcSig || forceFull) {
    refs.tcSig = tcSig;
    refs.tcBox.innerHTML = "";
    tcs.forEach(tc => {
      const fn = tc.function || {};
      const d = document.createElement("details");
      d.className = "tool-box";
      const s = document.createElement("summary");
      s.textContent = "🔧 " + (fn.name || "tool_call") + " · arguments";
      const pre = document.createElement("pre");
      let args = fn.arguments || "";
      try { args = JSON.stringify(JSON.parse(args), null, 2); } catch (_) {}
      pre.textContent = args;
      d.append(s, pre);
      refs.tcBox.appendChild(d);
    });
  }

  // Content markdown (re-render via rAF throttle during stream)
  refs._lastText = m.text || "";
  if (m._streaming) {
    refs.content.innerHTML = renderMarkdown(m.text || "");
    if (!refs._streamingCursor) {
      const c = document.createElement("span");
      c.className = "cursor-blink";
      refs.content.appendChild(c);
      refs._streamingCursor = c;
    }
  } else {
    if (refs._streamingCursor) refs._streamingCursor = null;
    const html = renderMarkdown(m.text || "");
    if (forceFull || refs._lastHtml !== html) {
      refs._lastHtml = html;
      refs.content.innerHTML = html || (m._stopped ? "" : "");
    }
  }

  if (m._streaming) {
    refs.streamStats.hidden = false;
    refs.streamStats.textContent = m._streamStatText || "";
  } else {
    refs.streamStats.hidden = true;
  }

  if (!m._streaming || forceFull) {
    refs.meta.innerHTML = "";
    if (!m._streaming) {
      const parts = [];
      if (m.usage) {
        const u = m.usage;
        const pt = u.prompt_tokens != null ? u.prompt_tokens : (u.input_tokens || 0);
        const ct = u.completion_tokens != null ? u.completion_tokens : (u.output_tokens || 0);
        const cached = u.prompt_tokens_details && u.prompt_tokens_details.cached_tokens;
        let line = `${fmtInt(pt)} in` + (cached ? ` (${fmtInt(cached)} cached)` : "") + ` · ${fmtInt(ct)} out`;
        if (u.vx) {
          if (Number.isFinite(u.vx.decode_tok_s) && u.vx.decode_tok_s > 0) line += ` · ${u.vx.decode_tok_s.toFixed(1)} tok/s`;
          if (Number.isFinite(u.vx.ttft_ms) && u.vx.ttft_ms > 0) line += ` · TTFT ${(u.vx.ttft_ms / 1000).toFixed(2)}s`;
        } else if (m._wallS && ct > 1) {
          line += ` · ${(ct / m._wallS).toFixed(1)} tok/s`;
        }
        parts.push(line);
      }
      if (m._stopped) parts.push(currentLang === "zh" ? "已手动停止" : "Stopped");
      if (m._incomplete) parts.push(currentLang === "zh" ? "⚠ 流提前结束" : "⚠ Incomplete stream");
      if (m._errorMsg) parts.push(m._errorMsg);
      if (parts.length) {
        const sp = document.createElement("span");
        sp.textContent = parts.join("  ");
        if (m._incomplete || m._errorMsg) sp.style.color = "var(--st-danger-text)";
        refs.meta.appendChild(sp);
      }
    }
    refs.meta.insertAdjacentHTML("beforeend", msgActionsHtml("assistant", m));
    bindMsgActions(refs.meta, m, chat);
  }
}

function msgActionsHtml(role, m) {
  const isStream = !!m._streaming;
  if (isStream) return "";
  let h = `<button type="button" class="msg-act" data-act="copy"><svg class="st-icon st-icon--sm"><use href="#i-copy"/></svg></button>`;
  if (role === "user") {
    h += `<button type="button" class="msg-act" data-act="edit" title="Edit"><svg class="st-icon st-icon--sm"><use href="#i-edit"/></svg></button>`;
  } else {
    h += `<button type="button" class="msg-act" data-act="regen" title="Regenerate"><svg class="st-icon st-icon--sm"><use href="#i-refresh"/></svg></button>`;
  }
  h += `<button type="button" class="msg-act" data-act="del" title="Delete"><svg class="st-icon st-icon--sm"><use href="#i-trash"/></svg></button>`;
  return h;
}

function bindMsgActions(container, m, chat) {
  container.querySelectorAll("[data-act]").forEach(btn => {
    btn.onclick = async () => {
      const act = btn.dataset.act;
      if (act === "copy") {
        let txt = m.text || "";
        if (m.tool_calls && m.tool_calls.length) txt += "\n\n" + JSON.stringify(m.tool_calls, null, 2);
        copyText(txt);
      } else if (act === "edit" && m.role === "user") {
        showEditMode(chat.id, m.id, m.text || "");
        $("input").value = m.text || "";
        pendingImages = (m.images || []).slice();
        renderAttachments();
        autoGrowInput();
        updateSendButton();
        focusComposer();
      } else if (act === "regen" && m.role === "assistant") {
        if (sendingPending) return;
        await regenerateFrom(chat, m);
      } else if (act === "del") {
        if (!confirm(currentLang === "zh" ? "从当前分支删除这条消息？（本地历史保留分支记录）" : "Remove this message from the active branch?")) return;
        replaceMsgId(chat, m.id);
        const idx = chat.messages.findIndex(x => x.id === m.id);
        if (idx >= 0) chat.messages[idx].deleted = true;
        chat.rev = (chat.rev || 1) + 1;
        chat.updatedAt = Date.now();
        chat._dirty = true;
        await persistChat(chat);
        renderChat(); renderSidebar();
      }
    };
  });
}

function renderChat() {
  const container = $("chat");
  const empty = $("chat-empty");
  const c = currentChat();
  msgEls.clear();
  // Remove all message nodes except the static empty hero.
  Array.from(container.children).forEach(el => { if (el.id !== "chat-empty") container.removeChild(el); });
  const list = c ? effectiveMessages(c) : [];
  empty.hidden = list.length > 0;
  renderEmptySubtitle();
  for (const m of list) container.appendChild(makeMsgElement(m, c));
  renderCtxChip();
  updateSendButton();
  if (c && list.length) scrollChatToBottom(true);
}

function refreshStreamingMsgDom(chat, m) {
  const refs = msgEls.get(m.id);
  if (!refs) return;
  const rOpen = refs.reasonBox.open;
  fillMsgElement(refs, m, chat, false);
  if (!m._streaming) refs.reasonBox.open = uiPrefs.showReason ? true : (rOpen && m.reasoning ? rOpen : false);
  scrollChatToBottom(false);
}
function scrollChatToBottom(force) {
  const sc = $("chat-scroll");
  if (!sc) return;
  if (!force) {
    const nearBottom = sc.scrollHeight - sc.scrollTop - sc.clientHeight < 260;
    if (!nearBottom) return;
  }
  sc.scrollTop = sc.scrollHeight;
}

async function regenerateFrom(chat, m) {
  // Tombstone target assistant message (non-destructively) and send context ending at its parent user message.
  const effBefore = effectiveMessages(chat);
  const idxInEff = effBefore.findIndex(x => x.id === m.id);
  let parentUser = null;
  for (let i = Math.max(0, idxInEff) - 1; i >= 0; i--) {
    if (effBefore[i].role === "user") { parentUser = effBefore[i]; break; }
  }
  replaceMsgId(chat, m.id);
  chat.rev = (chat.rev || 1) + 1;
  chat._dirty = true;
  await persistChat(chat);
  renderChat();
  await sendMessage({ regenChat: chat, afterMsgId: parentUser ? parentUser.id : null, parentUserMsgId: parentUser ? parentUser.id : null, assistantIndexHint: chat.messages.findIndex(x => x.id === m.id) });
}

// ------------------------------------------------------------------ Tool calls & SSE
function mergeToolCallDelta(existing, deltas) {
  const out = (existing || []).map(tc => ({
    id: tc.id, type: tc.type || "function",
    function: { name: (tc.function && tc.function.name) || "", arguments: (tc.function && tc.function.arguments) || "" },
  }));
  for (const d of (deltas || [])) {
    const idx = Number.isFinite(Number(d.index)) ? Number(d.index) : out.length;
    while (out.length <= idx) out.push({ id: "", type: "function", function: { name: "", arguments: "" } });
    if (d.id) out[idx].id = d.id;
    if (d.type) out[idx].type = d.type;
    if (d.function) {
      if (d.function.name) out[idx].function.name += d.function.name;
      if (d.function.arguments) out[idx].function.arguments += d.function.arguments;
    }
  }
  return out.filter(Boolean);
}

// Apply a user edit non-destructively: tombstone old message and old tail, insert edited message at same position.
function applyUserEditInPlace(chat, oldMsgId, newText, newImages) {
  const idx = chat.messages.findIndex(m => m.id === oldMsgId);
  if (idx < 0) return null;
  const newUser = { id: makeMsgId(), role: "user", text: newText, images: newImages.slice(), ts: Date.now(), parentUserMsgId: oldMsgId };
  // Tombstone everything from oldMsgId onward (kept in messages[] on disk for branch history).
  for (let i = idx; i < chat.messages.length; i++) replaceMsgId(chat, chat.messages[i].id);
  chat.messages.splice(idx, 0, newUser);
  chat.rev = (chat.rev || 1) + 1;
  chat.updatedAt = Date.now();
  chat._dirty = true;
  return newUser;
}

function upsertLocalRequest(rec) {
  const i = localRequests.findIndex(x => x.id === rec.id);
  if (i >= 0) localRequests[i] = rec;
  else localRequests.unshift(rec);
  if (localRequests.length > 200) localRequests.length = 200;
}

async function sendMessage(opts = {}) {
  if (sendingPending) return;
  const text = $("input").value.trim();
  if (!text && pendingImages.length === 0) { toast("info", t("toast.sendEmpty"), ""); return; }

  let toolsPayload = null;
  if (settings.toolsText && settings.toolsText.trim()) {
    try {
      const tv = JSON.parse(settings.toolsText);
      if (Array.isArray(tv)) toolsPayload = tv;
      else if (tv && typeof tv === "object") toolsPayload = [tv];
      if (!toolsPayload || !toolsPayload.length) toolsPayload = null;
    } catch (e) {
      showUiError((currentLang === "zh" ? "Tools JSON 格式错误：" : "Invalid Tools JSON: ") + (e && e.message ? e.message : String(e)));
      $("drawer").hidden = false;
      $("scrim").hidden = false;
      return;
    }
    hideUiError();
  }

  let chat = opts.regenChat || currentChat();
  if (!chat) {
    chat = makeChat("");
    chats.unshift(chat);
    await switchActiveChat(chat.id, false);
  }
  // Ensure chat is in chats[] (new chat case above).
  if (!chats.some(c => c.id === chat.id)) chats.unshift(chat);

  let userMsg = null;
  if (editingState && editingState.chatId === chat.id && !opts.regenChat) {
    userMsg = applyUserEditInPlace(chat, editingState.msgId, text, pendingImages);
    clearEditMode();
  } else if (!opts.regenChat) {
    userMsg = { id: makeMsgId(), role: "user", text, images: pendingImages.slice(), ts: Date.now() };
    chat.messages.push(userMsg);
  }
  pendingImages = [];
  renderAttachments();
  clearEditMode();
  $("input").value = "";
  saveChatDraft(chat.id, "");
  recoveredDrafts.delete(chat.id);
  autoGrowInput();

  const modelToSend = selectedModelId || (chat && chat.model) || (health && health.model) || "";
  const apiMessages = buildOpenAIMessages(chat, {
    systemPrompt: settings.system || "",
    keepReasoning: settings.keepReasoning,
  });

  const parsedMaxTok = Number(settings.max_tokens);
  const maxTokens = (Number.isFinite(parsedMaxTok) && parsedMaxTok >= 1) ? Math.floor(parsedMaxTok)
    : (health && Number.isFinite(health.default_max_tokens) && health.default_max_tokens > 0 ? health.default_max_tokens : 4096);

  const body = {
    messages: apiMessages,
    max_tokens: maxTokens,
    stream: settings.stream !== false,
  };
  if (modelToSend) body.model = modelToSend;
  for (const k of ["temperature", "top_p", "top_k", "min_p", "repeat_penalty", "presence_penalty", "frequency_penalty"]) {
    const v = Number(settings[k]);
    if (Number.isFinite(v)) body[k] = v;
  }
  if (settings.seed !== "" && settings.seed != null && Number.isFinite(Number(settings.seed))) body.seed = Math.floor(Number(settings.seed));
  if (settings.thinking && settings.thinking !== "default") body.reasoning_effort = settings.thinking;
  if (settings.format === "json_object") body.response_format = { type: "json_object" };
  if (toolsPayload) body.tools = toolsPayload;
  if (body.stream) body.stream_options = { include_usage: true };

  const assistantMsg = {
    id: makeMsgId(), role: "assistant", text: "", reasoning: "", tool_calls: [],
    ts: Date.now(), _streaming: true,
  };
  if (opts.parentUserMsgId) assistantMsg.parentUserMsgId = opts.parentUserMsgId;
  else if (userMsg) assistantMsg.parentUserMsgId = userMsg.id;
  const insertIdx = Number.isInteger(opts.assistantIndexHint) && opts.assistantIndexHint >= 0
    ? Math.min(opts.assistantIndexHint, chat.messages.length) : chat.messages.length;
  chat.messages.splice(insertIdx, 0, assistantMsg);

  chat.model = modelToSend || chat.model || "";
  chat.rev = (chat.rev || 1) + 1;
  chat.updatedAt = Date.now();
  chat._dirty = true;
  if (!chat.title && userMsg && userMsg.text) chat.title = userMsg.text.trim().replace(/\s+/g, " ").slice(0, 32);

  const token = { token: {}, chatId: chat.id, abort: new AbortController(), reqId: null, assistantId: assistantMsg.id };
  activeSendToken = token;
  sendingPending = true;
  updateSendButton();
  renderChat();
  renderSidebar();
  renderModelSelect();

  // Local request log entry (always updated for this browser's sends; server /api/requests supersedes when available).
  const lreq = {
    id: "web_" + (localReqSeq++), path: "/v1/chat/completions", model: modelToSend || "model", stream: body.stream,
    started_at: Date.now() / 1000, state: "reading", http_status: 0, wallclock_s: -1,
    timings: {}, usage: null,
    _input: JSON.stringify(body, null, 2), _output: "", _reasoning: "", _response: "",
  };
  upsertLocalRequest(lreq);
  const tStart = performance.now();
  let firstTokAt = 0;
  let lastUiPaint = 0;
  let sawDone = false, sawFinishReason = false;
  let aborted = false;
  let finishReasonStr = "";
  try {
    const res = await apiFetch("/v1/chat/completions", {
      method: "POST", body: JSON.stringify(body), signal: token.abort.signal,
    });
    lreq.http_status = res.status;
    const hdrReq = res.headers.get("X-VX-Request");
    if (hdrReq && /^\d+$/.test(hdrReq)) token.reqId = Number(hdrReq);
    if (res.status === 401 || res.status === 403) {
      setAuthBanner(true);
      throw new Error("HTTP 401 — API key required (set it in the banner above)");
    }
    if (!res.ok) {
      const errTxt = await res.text().catch(() => "");
      let msg = "HTTP " + res.status;
      try { const j = JSON.parse(errTxt); msg = (j.error && j.error.message) || j.message || msg; } catch (_) { if (errTxt) msg += ": " + errTxt.slice(0, 200); }
      if (/context_length_exceeded/.test(errTxt)) msg = t("toast.contextExceeded") + " — " + msg;
      throw new Error(msg);
    }

    if (body.stream) {
      const reader = res.body.getReader();
      const decoder = new TextDecoder("utf-8");
      let buf = "";
      const handleEvent = raw => {
        let payload = "";
        for (const line of raw.split(/\r?\n/)) {
          if (line.startsWith("data:")) payload += line.slice(5).trimStart();
        }
        if (!payload) return;
        if (payload.trim() === "[DONE]") { sawDone = true; return; }
        let ev;
        try { ev = JSON.parse(payload); } catch (_) { return; }
        if (ev.error) throw new Error((ev.error && ev.error.message) || "engine error");
        if (ev.usage) {
          assistantMsg.usage = ev.usage;
          const vxInfo = ev.usage.vx ? ev.usage.vx : null;
          if (vxInfo && vxInfo.request && !token.reqId) token.reqId = Number(vxInfo.request);
        }
        if (!ev.choices || !ev.choices.length) return;
        const ch = ev.choices[0] || {};
        if (ch.finish_reason) { sawFinishReason = true; finishReasonStr = ch.finish_reason; }
        const d = ch.delta || {};
        let got = false;
        if (typeof d.reasoning_content === "string" && d.reasoning_content) {
          assistantMsg.reasoning += d.reasoning_content;
          got = true;
        }
        if (typeof d.content === "string" && d.content) {
          assistantMsg.text += d.content;
          got = true;
        }
        if (Array.isArray(d.tool_calls) && d.tool_calls.length) {
          assistantMsg.tool_calls = mergeToolCallDelta(assistantMsg.tool_calls, d.tool_calls);
          got = true;
        }
        if (got) {
          const now = performance.now();
          if (!firstTokAt) { firstTokAt = now; assistantMsg._firstTokS = (now - tStart) / 1000; }
          const genS = Math.max(0.05, (now - firstTokAt) / 1000);
          const approxTok = Math.max(1, Math.round(assistantMsg.text.length / 2.8));
          const liveTps = now - firstTokAt > 800 ? (approxTok / genS).toFixed(1) : "—";
          const ttftS = ((firstTokAt - tStart) / 1000).toFixed(2);
          assistantMsg._streamStatText = `${approxTok} tok · ~${liveTps} tok/s · TTFT ${ttftS}s · ${((now - tStart) / 1000).toFixed(1)}s`;
          lreq.state = "generating";
          lreq._output = assistantMsg.text;
          lreq._reasoning = assistantMsg.reasoning;
        }
      };
      const flushBuffer = finalFlush => {
        let sep;
        while ((sep = buf.search(/\r?\n\r?\n/)) >= 0) {
          const raw = buf.slice(0, sep);
          const match = buf.slice(sep).match(/^\r?\n\r?\n/);
          buf = buf.slice(sep + match[0].length);
          handleEvent(raw);
        }
        if (finalFlush && buf.trim()) { handleEvent(buf); buf = ""; }
      };
      while (true) {
        const { done, value } = await reader.read();
        if (done) { flushBuffer(true); break; }
        buf += decoder.decode(value, { stream: true });
        flushBuffer(false);
        const now = performance.now();
        if (now - lastUiPaint > 55) {
          lastUiPaint = now;
          refreshStreamingMsgDom(chat, assistantMsg);
        }
      }
    } else {
      const data = await res.json();
      const ch = (data.choices && data.choices[0]) || {};
      const msg = ch.message || {};
      assistantMsg.text = msg.content || ch.text || "";
      assistantMsg.reasoning = msg.reasoning_content || "";
      assistantMsg.tool_calls = msg.tool_calls || [];
      assistantMsg.usage = data.usage || null;
      if (ch.finish_reason) { sawFinishReason = true; finishReasonStr = ch.finish_reason; }
      sawDone = true;
      if (data.usage && data.usage.vx && data.usage.vx.request) token.reqId = Number(data.usage.vx.request);
    }
  } catch (err) {
    if (err && err.name === "AbortError") {
      aborted = true;
    } else {
      assistantMsg._errorMsg = (err && err.message) || String(err);
      lreq.error = { message: assistantMsg._errorMsg };
    }
  } finally {
    const wallS = (performance.now() - tStart) / 1000;
    assistantMsg._streaming = false;
    assistantMsg._wallS = wallS;
    const hasFinalOutput = Boolean(assistantMsg.text && assistantMsg.text.trim()) ||
      Boolean(assistantMsg.tool_calls && assistantMsg.tool_calls.length) || Boolean(assistantMsg.reasoning && assistantMsg.reasoning.trim());
    if (aborted) {
      assistantMsg._stopped = true;
      lreq.state = "disconnected";
    } else if (assistantMsg._errorMsg) {
      lreq.state = "error";
      lreq.http_status = lreq.http_status || 500;
    } else if (body.stream && !(sawDone && sawFinishReason)) {
      // Stream ended without clean [DONE] + finish_reason: keep output but flag it visibly, never pretend it finished.
      assistantMsg._incomplete = true;
      lreq.state = "disconnected";
    }
    if (!body.stream && assistantMsg._errorMsg) lreq.state = "error";
    lreq.wallclock_s = wallS;
    lreq.usage = assistantMsg.usage || lreq.usage;
    if (lreq.usage && lreq.usage.completion_tokens) {
      lreq.timings = { predicted_n: lreq.usage.completion_tokens, predicted_ms: wallS * 1000, predicted_per_second: (lreq.usage.completion_tokens / wallS) };
    } else {
      lreq.timings = { predicted_n: Math.round((assistantMsg.text.length + assistantMsg.reasoning.length) / 2.8), predicted_ms: wallS * 1000, predicted_per_second: ((assistantMsg.text.length + assistantMsg.reasoning.length) / 2.8 / wallS) };
    }
    lreq._output = assistantMsg.text;
    lreq._reasoning = assistantMsg.reasoning;
    if (!lreq.error && lreq.http_status >= 400) lreq.state = "error";
    if (lreq.state === "reading" || lreq.state === "generating") lreq.state = lreq.http_status === 200 ? "completed" : "error";

    chat.rev = (chat.rev || 1) + 1;
    chat.updatedAt = Date.now();
    chat._dirty = true;

    // Release UI busy flags FIRST (before any async storage I/O) so a storage hiccup can never wedge sendingPending.
    if (activeSendToken === token) {
      sendingPending = false;
      activeSendToken = null;
    }
    try {
      await persistChat(chat, { activeTurnMsgId: assistantMsg.id });
    } catch (e) {
      assistantMsg._saveError = (e && e.message) || String(e);
      if (typeof showStorageFullWarning === "function") showStorageFullWarning();
    }
    msgEls.delete(assistantMsg.id);
    renderChat();
    renderSidebar();
    updateSendButton();
    if (aborted) toast("info", t("toast.stopped"), "");
    else if (assistantMsg._errorMsg) showUiError(assistantMsg._errorMsg);
    refreshAfterChatChange();
    if (!propsLoaded) loadPropsAndModels(false);
  }
}

function refreshAfterChatChange() {
  setTimeout(() => { pollDashboard(true); if (currentTab === "requests") refreshRequests(); }, 250);
}

async function stopGeneration() {
  const tok = activeSendToken;
  if (!tok) return;
  tok.abort.abort();
  let reqId = tok.reqId;
  // Discover engine request id from active dashboard requests if header not yet read.
  if (reqId == null && statusJson && statusJson.requests && Array.isArray(statusJson.requests.requests)) {
    const arr = statusJson.requests.requests.filter(r => r.state === "decode" || r.state === "prefill");
    if (arr.length) reqId = Number(arr[arr.length - 1].id);
  }
  if (reqId != null && Number.isFinite(reqId)) {
    try { await apiFetch("/v1/cancel", { method: "POST", body: JSON.stringify({ request: reqId }) }); } catch (_) {}
  }
}

// ------------------------------------------------------------------ Monitor rendering
function buildMetricCardsOnce() {
  const box = $("metrics");
  if (box.dataset.built === "1") return;
  box.dataset.built = "1";
  const specs = [
    ["dec", "Decode", "zap"], ["pre", "Prefill", "activity"], ["kv", "KV Cache", "layers"], ["slot", "Slots", "models"],
    ["gpu", "GPU Load", "cpu"], ["vram", "VRAM", "layers"], ["temp", "GPU Temp", "activity"], ["power", "Power", "zap"],
  ];
  box.innerHTML = "";
  for (const [k, label] of specs) {
    const c = document.createElement("div");
    c.className = "st-card metric-card";
    c.innerHTML = `<span class="metric-label">${label}</span><div class="metric-value" id="mv-${k}">—</div><span class="metric-sub" id="ms-${k}"></span><div class="st-progress" id="mbw-${k}" style="margin-top:5px" hidden><div class="st-progress__bar" id="mb-${k}"></div></div>`;
    box.appendChild(c);
  }
}
function setMetric(k, valHtml, unit, sub, pct) {
  const v = $("mv-" + k), s = $("ms-" + k), w = $("mbw-" + k), b = $("mb-" + k);
  if (!v) return;
  v.innerHTML = valHtml + (unit ? `<small>${unit}</small>` : "");
  s.textContent = sub || "";
  if (Number.isFinite(pct)) {
    w.hidden = false;
    b.style.width = Math.max(0, Math.min(100, pct)).toFixed(1) + "%";
  } else w.hidden = true;
}

function renderMonitor(m) {
  buildMetricCardsOnce();
  const note = $("monitor-age");
  if (!m) {
    if (note) note.textContent = dashFailCount ? "Waiting for telemetry · Reconnecting…" : "Connecting to the server…";
    return;
  }
  const now = Date.now();
  if (note) note.textContent = (dashFailCount ? "Reconnecting… · " : "") +
    (currentLang === "zh" ? "更新于 " : "Updated ") + new Date(now).toLocaleTimeString([], { hour12: false }) +
    (dashboardSupported === false ? (currentLang === "zh" ? " · 兼容模式（旧后端）" : " · legacy backend mode") : "");

  const live = m.live || {};
  const h = m.health || {};
  const st = m.status || {};
  const sched = st.scheduler || {};
  const eng = st.engine || {};
  const back = st.backend || {};
  const reqs = (st.requests && typeof st.requests === "object") ? st.requests : {};
  const hw = m.hardware || {};
  const gpus = Array.isArray(hw.gpus) ? hw.gpus : [];

  // State card
  const stateKey = "state." + (live.state || "idle");
  $("state-label").textContent = t(stateKey);
  const detailBits = [];
  if (live.active) detailBits.push(`${live.active} active`);
  if (live.queued) detailBits.push(`${live.queued} queued`);
  if (live.prefill_tps > 0 && live.state === "reading") detailBits.push(`${Number(live.prefill_tps).toFixed(0)} tok/s`);
  if (live.decode_tps > 0 && live.state === "generating") detailBits.push(`${Number(live.decode_tps).toFixed(1)} tok/s`);
  $("state-detail").textContent = detailBits.join(" · ");
  const badges = [];
  if (h.model) badges.push(`<span class="st-badge st-badge--ok">${escapeHtml(h.model)}</span>`);
  if (back.kv_mode || h.kv_mode) badges.push(`<span class="st-badge">KV ${escapeHtml(back.kv_mode || h.kv_mode)}</span>`);
  if (back.drafter || h.drafter) badges.push('<span class="st-badge st-badge--info">MTP / Spec</span>');
  if (back.offloading) badges.push('<span class="st-badge st-badge--warn">VRAM↔RAM Offload</span>');
  if (Array.isArray(back.lossy) && back.lossy.length) badges.push(`<span class="st-badge st-badge--warn">lossy: ${back.lossy.length}</span>`);
  else if (back.name) badges.push('<span class="st-badge st-badge--ok">Exact / Lossless</span>');
  if (back.mode) badges.push(`<span class="st-badge">${escapeHtml(back.mode)}</span>`);
  $("state-badges").innerHTML = badges.join("");

  const progWrap = $("state-progress");
  if (Number.isFinite(live.prompt_progress)) {
    progWrap.hidden = false;
    $("state-bar").style.width = Math.max(2, live.prompt_progress) + "%";
  } else if (live.state === "loading") {
    progWrap.hidden = false;
    $("state-bar").style.width = "40%";
  } else {
    progWrap.hidden = true;
  }

  // 8 metric cards
  setMetric("dec", (live.decode_tps != null ? Number(live.decode_tps).toFixed(1) : "0.0"), "tok/s",
    `decode_ms ${Number(eng.decode_ms || 0).toFixed(0)} ms`);
  setMetric("pre", (live.prefill_tps != null ? fmtInt(Math.round(live.prefill_tps)) : "0"), "tok/s",
    `prefill_ms ${Number(eng.prefill_ms || 0).toFixed(0)} ms`);
  const kvPct = Number(live.kv_used_pct != null ? live.kv_used_pct : (h.kv_used_pct || 0));
  setMetric("kv", kvPct.toFixed(1) + "%", "", `max ctx ${fmtInt(h.max_context || 0)}`, kvPct);
  const maxSlots = h.max_slots || back.slots || (props && props.total_slots) || 1;
  setMetric("slot", `${live.active || 0} <small>/ ${maxSlots}</small>`, "", `${live.queued || 0} ${currentLang === "zh" ? "排队" : "queued"}`);

  if (gpus.length) {
    const avgUtil = gpus.reduce((a, g) => a + (g.util_pct || 0), 0) / gpus.length;
    setMetric("gpu", avgUtil.toFixed(0) + "%", "", gpus.length + " GPU" + (gpus.length > 1 ? "s" : ""), avgUtil);
    let used = 0, tot = 0;
    for (const g of gpus) { used += g.vram_used_mib || 0; tot += g.vram_total_mib || 0; }
    const pct = tot ? (used / tot * 100) : 0;
    setMetric("vram", `${(used / 1024).toFixed(1)}<small> / ${(tot / 1024).toFixed(1)} GB</small>`, "", pct.toFixed(1) + "% used", pct);
    const maxTemp = Math.max(...gpus.map(g => g.temp_c || 0));
    setMetric("temp", maxTemp ? maxTemp + "<small>°C</small>" : "—", "", gpus[0].fan_pct != null ? "fan " + gpus[0].fan_pct + "%" : "");
    const psum = gpus.reduce((a, g) => a + (g.power_w || 0), 0);
    const plim = gpus.reduce((a, g) => a + (g.power_limit_w || 0), 0);
    setMetric("power", psum.toFixed(0) + "<small>W</small>", "", plim > 0 ? `limit ${plim.toFixed(0)} W` : "");
  } else {
    setMetric("gpu", "—", "", "NVML n/a");
    setMetric("vram", "—", "", "NVML n/a");
    setMetric("temp", "—", "", "—");
    const cpuU = Number.isFinite(hw.cpu_util_pct) ? hw.cpu_util_pct + "%" : "—";
    const ramU = Number.isFinite(hw.ram_used_pct) ? hw.ram_used_pct + "%" : "—";
    setMetric("power", "—", "", `CPU ${cpuU} · RAM ${ramU}`);
  }

  // Tier & GPU card
  const residency = Number(live.expert_residency != null ? live.expert_residency : (back.expert_residency != null ? back.expert_residency : 1));
  const tierItems = [
    ["Expert VRAM residency", (residency * 100).toFixed(1) + "%"],
    ["Expert offloading", live.offloading ? "Active (VRAM↔RAM)" : "Off (static)"],
    ["Host→Device miss BW", (live.offload_mbps || 0).toFixed(1) + " MB/s"],
    ["Expert misses", fmtInt(eng.misses || 0)],
    ["Snapshots held", String(reqs.snapshots_held != null ? reqs.snapshots_held : sched.snapshots || 0)],
    ["KV pages used", (h.kv_used_pct || 0).toFixed(1) + "%"],
    ["Host RAM", Number.isFinite(hw.ram_used_pct) ? `${hw.ram_used_pct.toFixed(1)}% (${((hw.ram_avail_mib || 0) / 1024).toFixed(1)} GiB free)` : "—"],
    ["Server RSS", Number.isFinite(hw.process_rss_mib) ? `${fmtInt(Math.round(hw.process_rss_mib))} MiB` : "—"],
  ];
  $("tier-stats").innerHTML = tierItems.map(([k, v]) => `<div class="kv-item"><span>${k}</span><b>${escapeHtml(v)}</b></div>`).join("");

  $("gpu-list").innerHTML = gpus.map(g => {
    const u = Number(g.util_pct) || 0;
    return `<div class="gpu-row"><div><b>GPU ${g.index}</b> <span class="muted small">${escapeHtml(g.name || "")}</span></div>` +
      `<div class="small">Util ${u}% · ${g.temp_c != null ? g.temp_c + "°C" : ""} · ${g.power_w != null ? Number(g.power_w).toFixed(0) + "W" : ""}</div>` +
      `<div class="small muted">${g.vram_used_mib != null ? (g.vram_used_mib / 1024).toFixed(1) + " / " + (g.vram_total_mib / 1024).toFixed(1) + " GiB" : ""}</div></div>`;
  }).join("");

  // Cache stats
  const cacheItems = [
    ["Radix L1 nodes", fmtInt(reqs.radix_nodes || 0)],
    ["Radix L2 / L3 nodes", `${fmtInt(reqs.radix_l2_nodes || 0)} / ${fmtInt(reqs.radix_l3_nodes || 0)}`],
    ["Reuse hits", fmtInt(sched.reuse_hits || 0)],
    ["Reused tokens", fmtInt(sched.reused_tokens || 0)],
    ["Prefill tokens", fmtInt(sched.prefill_tokens || 0)],
    ["Submitted / finished", `${fmtInt(sched.submitted || 0)} / ${fmtInt(sched.finished || 0)}`],
    ["Parked conversations", fmtInt(sched.parked || 0)],
    ["Errors / cancelled", `${fmtInt(sched.errors || 0)} / ${fmtInt(sched.cancelled || 0)}`],
  ];
  $("cache-stats").innerHTML = cacheItems.map(([k, v]) => `<div class="kv-item"><span>${escapeHtml(k)}</span><b>${v}</b></div>`).join("");

  // Slots table
  const sd = m.slots;
  const list = Array.isArray(sd) ? sd : (sd && Array.isArray(sd.slots) ? sd.slots : []);
  const body = $("slots-body");
  if (!list.length) {
    body.innerHTML = `<tr><td colspan="6" class="muted" style="text-align:center;padding:18px">${currentLang === "zh" ? "当前无槽位数据（模型未加载或后端未上报）" : "No slot data reported"}</td></tr>`;
  } else {
    body.innerHTML = list.map(s => {
      const ctx = s.n_ctx || h.max_context || 1;
      const kvU = s.kv_used != null ? s.kv_used : (s.n_prompt || 0) + (s.n_decoded || 0);
      const pct = Math.min(100, (kvU / ctx) * 100);
      const stTxt = s.is_processing ? "processing" : (s.state || (s.parked ? "parked" : "idle"));
      return `<tr><td class="mono">#${s.id}</td><td>${escapeHtml(String(stTxt))}</td>` +
        `<td><div class="row" style="gap:8px"><div class="st-progress slot-bar"><div class="st-progress__bar" style="width:${pct.toFixed(1)}%"></div></div><span class="small mono">${pct.toFixed(0)}%</span></div></td>` +
        `<td class="mono">${fmtInt(s.n_prompt || 0)} / ${fmtInt(s.n_fed || 0)}</td>` +
        `<td class="mono">${fmtInt(s.n_decoded || 0)}</td>` +
        `<td>${s.parked ? '<span class="st-badge">parked</span>' : ""}${s.is_processing ? '<span class="st-badge st-badge--info">busy</span>' : ""}</td></tr>`;
    }).join("");
  }
  drawRateChart();
}

function drawRateChart() {
  const canvas = $("rateChart");
  if (!canvas || currentTab !== "monitor") return;
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth || 800, h = canvas.clientHeight || 170;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
  }
  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  const cs = getComputedStyle(document.documentElement);
  const lineCol = cs.getPropertyValue("--st-line").trim() || "#333";
  const padL = 46, padR = 30, padT = 12, padB = 24;
  const plotW = Math.max(10, w - padL - padR), plotH = Math.max(10, h - padT - padB);

  let maxRate = 50;
  for (const pt of chartHist) { maxRate = Math.max(maxRate, pt.d || 0, pt.p || 0); }
  maxRate = Math.ceil(maxRate * 1.15 / 25) * 25;

  ctx.strokeStyle = lineCol; ctx.lineWidth = 1;
  ctx.font = "11px " + cs.getPropertyValue("--st-font-mono");
  ctx.fillStyle = cs.getPropertyValue("--st-ink-muted").trim() || "#888";
  for (let i = 0; i <= 4; i++) {
    const y = padT + plotH * (i / 4);
    ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(padL + plotW, y); ctx.stroke();
    const val = Math.round(maxRate * (1 - i / 4));
    ctx.textAlign = "right"; ctx.fillText(String(val), padL - 6, y + 3);
    ctx.textAlign = "left"; ctx.fillText(Math.round(100 * (1 - i / 4)) + "%", padL + plotW + 5, y + 3);
  }
  const n = chartHist.length;
  const xAt = i => padL + (n > 1 ? (i / (MAX_CHART_PTS - 1)) * plotW : plotW);
  // Align points to right edge of timeline.
  const xIdx = i => padL + plotW - ((n - 1 - i) / (MAX_CHART_PTS - 1)) * plotW;

  const drawSeries = (getVal, color, dashed) => {
    if (n < 1) return;
    ctx.save();
    ctx.strokeStyle = color; ctx.lineWidth = 2; if (dashed) ctx.setLineDash([4, 4]);
    ctx.beginPath();
    let started = false;
    for (let i = 0; i < n; i++) {
      const v = getVal(chartHist[i]);
      if (v == null) { started = false; continue; }
      const y = padT + plotH * (1 - Math.min(1, v));
      const x = xIdx(i);
      if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y);
    }
    ctx.stroke(); ctx.restore();
  };
  drawSeries(p => (p.d || 0) / maxRate, "#42c49a", false);
  drawSeries(p => (p.p || 0) / maxRate, "#3aa9ff", false);
  drawSeries(p => (p.g == null ? null : p.g / 100), "#f5b53d", true);
  void xAt;
}

// ------------------------------------------------------------------ Requests (API Monitor)
const reqButtons = new Map();
function activeReq(r) { return !["completed", "error", "disconnected"].includes(r.state); }

async function refreshRequests() {
  if (reqReading) return;
  reqReading = true;
  try {
    let list = null, loaded = health ? !!health.loaded : false;
    if (requestsApiSupported !== false) {
      try {
        const r = await apiFetch("/api/requests", { cache: "no-store" });
        if (r.status === 404) { requestsApiSupported = false; }
        else if (r.status === 401 || r.status === 403) { setAuthBanner(true); return; }
        else if (r.ok) {
          requestsApiSupported = true;
          const data = await r.json();
          if (Array.isArray(data.requests)) {
            list = data.requests;
            if (typeof data.loaded === "boolean") loaded = data.loaded;
          }
        }
      } catch (_) { /* fall back to local log below */ }
    }
    if (!list) list = localRequests;
    reqRecords = list;
    renderReqSummary(loaded);
    renderReqList();
    if (reqSelected) await loadReqDetail();
    $("req-updated").textContent = (currentLang === "zh" ? "更新于 " : "Updated ") + new Date().toLocaleTimeString([], { hour12: false });
  } finally {
    reqReading = false;
  }
}

function renderReqSummary(loaded) {
  const activeCount = reqRecords.filter(activeReq).length;
  const h = health || (lastDash && lastDash.health) || {};
  $("req-loaded").textContent = activeCount ? (currentLang === "zh" ? "运行中" : "In use")
    : (h.loaded || loaded ? (currentLang === "zh" ? "已加载" : "Loaded") : (currentLang === "zh" ? "未加载" : "Unloaded"));
  $("req-model-name").textContent = h.model || (props && props.model_alias) || "—";
  $("req-count").textContent = String(reqRecords.length);
  $("req-active").textContent = activeCount
    ? activeCount + (currentLang === "zh" ? " 个进行中/排队" : " active or queued")
    : (currentLang === "zh" ? "无进行中请求" : "No active requests");
  let tokens = 0, ms = 0;
  for (const r of reqRecords) {
    const tm = r.timings || {};
    const n = tm.predicted_n, d = tm.predicted_ms;
    if (Number.isFinite(n) && Number.isFinite(d) && n >= 2 && d > 0) { tokens += n; ms += d; }
  }
  const avgSpeed = ms > 0 ? (tokens / (ms / 1000)) : null;
  $("req-speed").textContent = avgSpeed != null ? avgSpeed.toFixed(1) : "—";
  const lastDone = reqRecords.find(r => !activeReq(r) && r.wallclock_s >= 0);
  $("req-wall").textContent = lastDone ? fmtDur(lastDone.wallclock_s) : "—";
  const tFirsts = reqRecords.map(r => r.timings && r.timings.ttft_ms).filter(x => Number.isFinite(x) && x > 0);
  $("req-ttft").textContent = tFirsts.length ? "TTFT avg " + (tFirsts.reduce((a, b) => a + b, 0) / tFirsts.length / 1000).toFixed(2) + " s" : "";
}

function reqFilterVisible(r) {
  const f = $("req-filter").value, q = ($("req-search").value || "").trim().toLowerCase();
  if (f === "active" && !activeReq(r)) return false;
  if (f === "error" && r.state !== "error") return false;
  if (f === "disconnected" && r.state !== "disconnected") return false;
  if (f === "completed" && r.state !== "completed") return false;
  if (q && ![(r.id || ""), (r.path || ""), (r.model || "")].join(" ").toLowerCase().includes(q)) return false;
  return true;
}

function renderReqList() {
  const box = $("requests-list");
  if (!box) return;
  const visible = reqRecords.filter(reqFilterVisible);
  $("req-count-note").textContent = `${visible.length} / ${reqRecords.length}`;
  const sig = JSON.stringify(visible.map(r => [r.id, r.state, r.http_status, Math.round((r.wallclock_s || 0) * 10), r.started_at])) + "|" + (reqSelected ? reqSelected.id : "");
  if (box.dataset.sig === sig) return;
  box.dataset.sig = sig;
  box.innerHTML = "";
  reqButtons.clear();
  if (!visible.length) {
    const p = document.createElement("div");
    p.style.cssText = "padding:36px 20px;text-align:center;color:var(--st-ink-muted);font-size:13px";
    p.textContent = reqRecords.length ? (currentLang === "zh" ? "没有匹配的请求" : "No matching requests") : (currentLang === "zh" ? "暂无请求。API 调用或对话发送后会显示在这里。" : "No requests yet. API calls will appear here.");
    box.appendChild(p);
    return;
  }
  for (const r of visible) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "req-item";
    b.setAttribute("aria-pressed", String(!!reqSelected && reqSelected.id === r.id));
    const wall = Number.isFinite(r.wallclock_s) && r.wallclock_s >= 0 ? r.wallclock_s.toFixed(2) + " s" : "…";
    b.innerHTML = `<div class="req-item__top"><span>${escapeHtml(fmtTime(r.started_at))}</span><span class="tag ${escapeHtml(r.state || "")}">${escapeHtml(r.state || "")}</span></div>` +
      `<div class="req-item__path">${escapeHtml(r.path || "POST")}</div>` +
      `<div class="req-item__meta">${wall} · ${r.stream ? "Stream" : "JSON"}${r.http_status ? " · HTTP " + r.http_status : ""}</div>`;
    b.onclick = () => selectReq(r);
    box.appendChild(b);
    reqButtons.set(r.id, b);
  }
}

async function selectReq(r) {
  reqSelected = { id: r.id, started_at: r.started_at };
  reqDetail = null;
  $("selection").hidden = false;
  $("no-selection").hidden = true;
  $("req-workspace").classList.add("inspecting");
  renderReqList();
  await loadReqDetail();
}
function closeReqDetail() {
  reqSelected = null; reqDetail = null;
  $("selection").hidden = true;
  $("no-selection").hidden = false;
  $("req-workspace").classList.remove("inspecting");
  renderReqList();
}

async function loadReqDetail() {
  if (!reqSelected) return;
  try {
    let d = null;
    if (requestsApiSupported) {
      const r = await apiFetch("/api/requests?id=" + encodeURIComponent(reqSelected.id), { cache: "no-store" });
      if (r.ok) d = await r.json().catch(() => null);
    }
    if (!d) {
      const local = localRequests.find(x => x.id === reqSelected.id);
      if (local) {
        d = {
          id: local.id, path: local.path, model: local.model, stream: local.stream, started_at: local.started_at,
          state: local.state, http_status: local.http_status, wallclock_s: local.wallclock_s,
          usage: local.usage, timings: local.timings, error: local.error || null,
          input: local._input || "", output: local._output || "", reasoning: local._reasoning || "",
          response: local._response || "",
        };
      }
    }
    if (!d || d.id !== reqSelected.id) return;
    const prevOut = reqDetail ? reqDetail[reqPane] : null;
    reqDetail = d;
    renderReqHeader();
    if (prevOut !== d[reqPane] || !reqDetail._paintedPane || reqDetail._paintedPane !== reqPane) {
      renderReqDetailContent();
      reqDetail._paintedPane = reqPane;
    }
  } catch (_) {}
}

function renderReqHeader() {
  const d = reqDetail;
  $("detail-title").textContent = `POST ${d.path || ""} · #${d.id}`;
  $("detail-time").textContent = new Date(d.started_at * 1000).toLocaleString();
  $("detail-status").className = "tag " + (d.state || "");
  $("detail-status").textContent = d.state || "";
  $("detail-wall").textContent = fmtDur(d.wallclock_s);
  const ttft = (d.timings && d.timings.ttft_ms != null) ? d.timings.ttft_ms / 1000 : d.first_token_s;
  $("detail-first").textContent = ttft != null && ttft >= 0 ? fmtDur(ttft) : "—";
  const u = d.usage || {};
  const pt = u.prompt_tokens != null ? u.prompt_tokens : (u.input_tokens != null ? u.input_tokens : null);
  const ct = u.completion_tokens != null ? u.completion_tokens : (u.output_tokens != null ? u.output_tokens : null);
  $("detail-tokens").textContent = `${pt != null ? fmtInt(pt) : "—"} / ${ct != null ? fmtInt(ct) : "—"}`;
  const pps = (d.timings && d.timings.predicted_per_second) || (u.vx && u.vx.decode_tok_s);
  $("detail-speed").textContent = pps ? Number(pps).toFixed(1) + " tok/s" : "—";
  const errEl = $("detail-error");
  if (d.error) {
    errEl.style.display = "block";
    errEl.textContent = (d.error && d.error.message) || String(d.error);
  } else errEl.style.display = "none";
}

function renderReqDetailContent() {
  if (!reqDetail) return;
  const d = reqDetail;
  let raw = d[reqPane];
  let txt = "";
  if (reqPane === "output" && d.tool_calls && (!raw || String(raw).trim() === "")) {
    raw = d.tool_calls;
  }
  if (typeof raw === "string") {
    txt = raw;
    if ((reqPane === "input" || reqPane === "output" || reqPane === "response") && /^\s*[\[{]/.test(txt)) {
      try { txt = JSON.stringify(JSON.parse(txt), null, 2); } catch (_) {}
    }
  } else if (raw != null) {
    txt = JSON.stringify(raw, null, 2);
  }
  if (!txt && reqPane === "response" && d.stream) {
    txt = currentLang === "zh"
      ? "流式响应（SSE）。模型答案请查看 Output，原始统计见 usage/timings：\n\n" + JSON.stringify({ usage: d.usage, timings: d.timings, state: d.state }, null, 2)
      : "Streamed response. See Output for model answer, or usage/timings below:\n\n" + JSON.stringify({ usage: d.usage, timings: d.timings, state: d.state }, null, 2);
  }
  $("content").textContent = txt || (currentLang === "zh" ? "（无内容）" : "(No content)");
  const truncFlag = d[reqPane + "_truncated"];
  $("content-note").textContent = truncFlag
    ? (currentLang === "zh" ? "仅截取前部字符用于展示。" : "Only the leading characters were captured.")
    : ({ input: "Original request body.", output: "Model answer (JSON formatted for readability).", reasoning: "Reasoning content (when enabled).", response: "Raw API response body / stream summary." }[reqPane] || "");
  document.querySelectorAll(".pane-tabs [data-pane]").forEach(b => b.setAttribute("aria-selected", String(b.dataset.pane === reqPane)));
}

// ------------------------------------------------------------------ Models page
let modelOpBusy = false;
function renderModels() {
  const h = health || {};
  const loaded = modelsList.filter(m => m.loaded || loadedModels.has(m.id));
  const curModel = h.model || (loaded[0] && loaded[0].id) || (props && props.model_alias) || "—";
  const ctx = h.max_context || (props && props.default_generation_settings && props.default_generation_settings.n_ctx) || 0;
  const path = (props && props.model_path) || curModel;
  $("active-model-detail").innerHTML = `<div class="row wrap" style="margin-bottom:8px"><span class="model-card__name" style="font-size:18px">${escapeHtml(curModel)}</span>` +
    `<span class="st-badge ${h.loaded ? "st-badge--ok" : "st-badge--warn"}">${h.loaded ? t("model.loaded") : (needsLoad ? t("model.notLoaded") : "Loading")}</span>` +
    (h.vision ? '<span class="st-badge st-badge--info">Vision</span>' : "") +
    (h.drafter ? '<span class="st-badge st-badge--info">MTP</span>' : "") + `</div>` +
    `<div class="kv-list"><div class="kv-item"><span>Model path</span><b class="mono small" style="font-size:12.5px">${escapeHtml(path)}</b></div>` +
    `<div class="kv-item"><span>Context / KV / Slots</span><b>${fmtInt(ctx)} tok · ${escapeHtml(h.kv_mode || "—")} · ${h.active_slots || 0}/${h.max_slots || 0}</b></div></div>`;

  $("unload-btn").disabled = modelOpBusy || !h.loaded;
  $("sleep-btn").disabled = modelOpBusy || !h.loaded;
  $("wake-btn").disabled = modelOpBusy || !h.loaded;

  const box = $("models-list");
  const src = modelsList.length ? modelsList : (h.model ? [{ id: h.model, context_length: ctx, loaded: h.loaded }] : []);
  if (!src.length) {
    box.innerHTML = `<div class="st-card card-pad muted">${currentLang === "zh" ? "未发现模型目录（可用 --models-dir 启动 Router Mode）" : "No model catalog discovered (start with --models-dir for Router Mode)"}</div>`;
    return;
  }
  box.innerHTML = "";
  for (const m of src) {
    const isLoaded = !!m.loaded || loadedModels.has(m.id);
    const c = document.createElement("div");
    c.className = "st-card model-card";
    const ctxStr = m.context_length || m.max_model_len ? fmtInt(m.context_length || m.max_model_len) + " tok" : "—";
    c.innerHTML = `<div class="model-card__info"><div class="model-card__name">${escapeHtml(m.id)}</div>` +
      `<div class="model-card__sub">context ${ctxStr} · ${escapeHtml(m.owned_by || "voltaxceed")}</div></div>` +
      `<div class="row"><span class="st-badge ${isLoaded ? "st-badge--ok" : ""}">${isLoaded ? t("model.loaded") : t("model.notLoaded")}</span>` +
      (isLoaded ? `<button type="button" class="st-btn st-btn--secondary st-btn--sm" data-m-unload="1">${t("model.unload")}</button>`
                : `<button type="button" class="st-btn st-btn--primary st-btn--sm" data-m-load="1" ${modelOpBusy ? "disabled" : ""}>${loaded.length ? t("model.swap") : t("model.load")}</button>`) +
      `</div>`;
    const lb = c.querySelector("[data-m-load]");
    if (lb) lb.onclick = () => loadOrSwapModel(m.id);
    const ub = c.querySelector("[data-m-unload]");
    if (ub) ub.onclick = () => unloadModel();
    box.appendChild(c);
  }
}

async function loadOrSwapModel(id) {
  if (modelOpBusy || !id) return;
  if (health && (health.active_slots > 0 || sendingPending)) {
    toast("warn", "Model busy", currentLang === "zh" ? "当前正在生成回复，请等待完成或先停止。" : "Stop active generation before switching models.");
    renderModelSelect();
    return;
  }
  modelOpBusy = true;
  const statusEl = $("models-op-status");
  const t0 = performance.now();
  statusEl.textContent = (currentLang === "zh" ? "正在加载模型 " : "Loading model ") + id + " … 0s";
  const timer = setInterval(() => {
    statusEl.textContent = (currentLang === "zh" ? "正在加载模型 " : "Loading model ") + id + ` … ${Math.round((performance.now() - t0) / 1000)}s`;
  }, 1000);
  renderModels();
  try {
    const r = await apiFetch("/v1/models/load", { method: "POST", body: JSON.stringify({ model: id }) });
    const body = await r.json().catch(() => ({}));
    if (r.ok && (body.status === "loaded" || body.loaded === true || body.model)) {
      toast("success", t("toast.loadOk"), id, 5000);
      selectedModelId = id;
      statusEl.textContent = `${t("toast.loadOk")}: ${id}`;
    } else {
      const msg = (body.error && body.error.message) || body.message || ("HTTP " + r.status);
      toast("error", t("toast.loadFail"), msg, 9000);
      statusEl.textContent = t("toast.loadFail") + ": " + msg;
    }
  } catch (e) {
    toast("error", t("toast.loadFail"), String(e), 8000);
    statusEl.textContent = String(e);
  } finally {
    clearInterval(timer);
    modelOpBusy = false;
    loadedModels.clear();
    await loadHealth();
    await loadPropsAndModels(true);
    await pollDashboard(true);
    renderModelSelect();
    renderModels();
  }
}

async function unloadModel() {
  if (modelOpBusy) return;
  if (!confirm(currentLang === "zh" ? "卸载模型以释放显存？下次发消息或手动加载时会重新载入。" : "Unload the model to free GPU memory?")) return;
  modelOpBusy = true;
  renderModels();
  try {
    const r = await apiFetch("/v1/models/unload", { method: "POST", body: "{}" });
    const body = await r.json().catch(() => ({}));
    if (r.ok && (body.status === "unloaded" || body.status === "not loaded" || body.loaded === false || !body.error)) {
      toast("success", t("toast.unloadOk"), "");
      $("models-op-status").textContent = t("toast.unloadOk");
    } else {
      const msg = (body.error && body.error.message) || ("HTTP " + r.status);
      toast("error", t("toast.loadFail"), msg, 8000);
      $("models-op-status").textContent = msg;
    }
  } catch (e) {
    toast("error", "Unload failed", String(e));
  } finally {
    modelOpBusy = false;
    await loadHealth();
    await pollDashboard(true);
    renderModels();
  }
}

async function sleepOrWake(wake) {
  try {
    const r = await apiFetch(wake ? "/v1/wake" : "/v1/sleep", { method: "POST", body: "{}" });
    const body = await r.json().catch(() => ({}));
    if (r.ok) toast("success", wake ? "Wake requested" : "Sleep requested", JSON.stringify(body));
    else toast("error", "Sleep/Wake failed", JSON.stringify(body).slice(0, 200));
    setTimeout(() => pollDashboard(true), 600);
  } catch (e) { toast("error", "Sleep/Wake failed", String(e)); }
}

// ------------------------------------------------------------------ About page
function renderAbout() {
  $("about-api-key").value = apiKey;
  document.querySelectorAll("#theme-seg button").forEach(b => b.setAttribute("aria-checked", String(b.dataset.v === themePref)));
  document.querySelectorAll("#lang-seg button").forEach(b => b.setAttribute("aria-checked", String(b.dataset.v === currentLang)));
  $("s-show-reason").checked = !!uiPrefs.showReason;
  $("s-enter-send").checked = !!uiPrefs.enterSend;
  $("base-url-label").textContent = location.origin + "/v1";
  const p = props || {};
  const h = health || {};
  const back = (statusJson && statusJson.backend) || {};
  const items = [
    ["Model alias", h.model || p.model_alias || "—"],
    ["Model path", p.model_path || "—"],
    ["Context length", fmtInt(h.max_context || (p.default_generation_settings && p.default_generation_settings.n_ctx) || 0)],
    ["Backend", back.name || p.build_info || "—"],
    ["Mode / KV / Slots", `${back.mode || "—"} · ${h.kv_mode || back.kv_mode || "—"} · ${p.total_slots || h.max_slots || "—"} slots`],
    ["Vision / Drafter", `${h.vision ? "yes" : "no"} / ${h.drafter ? "yes" : "no"}`],
    ["Default max tokens", h.default_max_tokens || "—"],
    ["Endpoints", `${location.origin}/v1 · /api/tags · /v1/messages`],
  ];
  $("about-server-info").innerHTML = items.map(([k, v]) => `<div class="kv-item"><span>${escapeHtml(k)}</span><b style="overflow-wrap:anywhere;font-size:13.5px">${escapeHtml(String(v))}</b></div>`).join("");
  if (p.chat_template) $("template-box").textContent = p.chat_template;
}

// ------------------------------------------------------------------ Drawer (sampling settings)
function openDrawer() {
  fillDrawerFromSettings();
  $("drawer").hidden = false;
  $("scrim").hidden = false;
  $("sampling-btn").setAttribute("aria-expanded", "true");
}
function closeDrawer() {
  readSettingsFromDrawer();
  persistSettings();
  $("drawer").hidden = true;
  $("scrim").hidden = true;
  $("sampling-btn").setAttribute("aria-expanded", "false");
}
function fillDrawerFromSettings() {
  $("s-system").value = settings.system || "";
  $("s-temperature").value = settings.temperature;
  $("s-top-p").value = settings.top_p;
  $("s-top-k").value = settings.top_k;
  $("s-min-p").value = settings.min_p;
  $("s-repeat-penalty").value = settings.repeat_penalty;
  $("s-presence-penalty").value = settings.presence_penalty;
  $("s-frequency-penalty").value = settings.frequency_penalty;
  $("s-max-tokens").value = settings.max_tokens;
  $("s-seed").value = settings.seed || "";
  $("s-format").value = settings.format || "text";
  $("s-stream").checked = settings.stream !== false;
  $("s-keep-reasoning").checked = !!settings.keepReasoning;
  $("s-tools").value = settings.toolsText || "";
  syncThinkingSeg();
}
function syncThinkingSeg() {
  document.querySelectorAll("#s-thinking button").forEach(b => b.setAttribute("aria-checked", String(b.dataset.v === settings.thinking)));
}
function readSettingsFromDrawer() {
  const num = (id, fallback) => {
    const raw = $(id).value.trim();
    if (raw === "") return fallback;
    const n = Number(raw);
    return Number.isFinite(n) ? n : fallback;
  };
  settings.system = $("s-system").value;
  settings.toolsText = $("s-tools").value;
  settings.temperature = num("s-temperature", settings.temperature);
  settings.top_p = num("s-top-p", settings.top_p);
  settings.top_k = num("s-top-k", settings.top_k);
  settings.min_p = num("s-min-p", settings.min_p);
  settings.repeat_penalty = num("s-repeat-penalty", settings.repeat_penalty);
  settings.presence_penalty = num("s-presence-penalty", settings.presence_penalty);
  settings.frequency_penalty = num("s-frequency-penalty", settings.frequency_penalty);
  const mt = Number($("s-max-tokens").value);
  settings.max_tokens = (Number.isFinite(mt) && mt >= 1) ? Math.floor(mt) : settings.max_tokens;
  settings.seed = $("s-seed").value.trim();
  settings.format = $("s-format").value || "text";
  settings.stream = $("s-stream").checked;
  settings.keepReasoning = $("s-keep-reasoning").checked;
}

function resetDrawerToServerDefaults() {
  const defs = (props && props.default_generation_settings && props.default_generation_settings.params) || {};
  settings.temperature = Number.isFinite(defs.temperature) ? defs.temperature : 0.7;
  settings.top_p = Number.isFinite(defs.top_p) ? defs.top_p : 0.95;
  settings.top_k = Number.isFinite(defs.top_k) ? defs.top_k : 20;
  settings.min_p = Number.isFinite(defs.min_p) ? defs.min_p : 0;
  settings.repeat_penalty = Number.isFinite(defs.repeat_penalty) ? defs.repeat_penalty : 1.05;
  settings.presence_penalty = Number.isFinite(defs.presence_penalty) ? defs.presence_penalty : 0;
  settings.frequency_penalty = Number.isFinite(defs.frequency_penalty) ? defs.frequency_penalty : 0;
  const nc = (props && props.default_generation_settings && props.default_generation_settings.n_ctx) || 0;
  if (health && Number.isFinite(health.default_max_tokens) && health.default_max_tokens > 0) settings.max_tokens = health.default_max_tokens;
  else if (nc > 0) settings.max_tokens = Math.min(4096, nc);
  settings.seed = "";
  fillDrawerFromSettings();
  persistSettings();
}

// ------------------------------------------------------------------ Export / Import chats
function chatToMarkdown(c) {
  const lines = ["# " + chatTitle(c), "", `Model: ${c.model || (health && health.model) || ""} · ${new Date(c.updatedAt).toLocaleString()}`, ""];
  for (const m of effectiveMessages(c)) {
    if (m.role === "user") {
      lines.push("## User", "");
      lines.push(m.text || "");
      if (m.images && m.images.length) lines.push("", `(${m.images.length} image attachment(s))`);
    } else {
      lines.push("## Assistant", "");
      if (m.reasoning) lines.push("> Reasoning: " + m.reasoning.replace(/\n/g, "\n> "), "");
      if (m.tool_calls && m.tool_calls.length) lines.push("```json", JSON.stringify(m.tool_calls, null, 2), "```", "");
      lines.push(m.text || "");
    }
    lines.push("");
  }
  return lines.join("\n");
}

async function importChatsFromFiles(fileList) {
  const files = Array.from(fileList || []);
  for (const f of files) {
    try {
      const txt = await f.text();
      let toImport = [];
      if (f.name.toLowerCase().endsWith(".json") || /^\s*[\[{]/.test(txt)) {
        try {
          const j = JSON.parse(txt);
          if (Array.isArray(j)) toImport = j.filter(x => x && Array.isArray(x.messages));
          else if (j && Array.isArray(j.messages)) toImport = [j];
          else if (j && j.chat && Array.isArray(j.chat.messages)) toImport = [j.chat];
        } catch (_) {}
      }
      if (!toImport.length && txt.trim()) {
        const c = makeChat(f.name.replace(/\.[^.]+$/, ""));
        c.messages.push({ id: makeMsgId(), role: "user", text: txt.slice(0, 100000), ts: Date.now() });
        toImport = [c];
      }
      for (const raw of toImport) {
        const c = Object.assign(makeChat(raw.title || ""), raw);
        c.id = "c_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 7);
        c.messages = (c.messages || []).map(m => {
          const mm = Object.assign({}, m);
          // Accept OpenAI-exported content field too.
          if (typeof mm.text !== "string") mm.text = typeof mm.content === "string" ? mm.content : "";
          if (!mm.id) mm.id = makeMsgId();
          return mm;
        });
        ensureChatShape(c);
        c.updatedAt = Date.now(); c.rev = 1; c._baseRev = 0; c._dirty = true;
        await persistChat(c);
        chats.unshift(c);
      }
    } catch (e) { toast("error", "Import failed", f.name + ": " + e.message); }
  }
  renderSidebar();
  if (chats[0]) openChat(chats[0].id);
  toast("success", "Import", files.length + " file(s)");
}

// ------------------------------------------------------------------ Boot & event wiring
function wireEvents() {
  document.querySelectorAll(".st-tab[data-tab]").forEach(b => { b.onclick = () => setTab(b.dataset.tab); });
  $("open-api-monitor-btn").onclick = () => setTab("requests");
  $("req-back-monitor-btn").onclick = () => setTab("monitor");
  $("brand-link").onclick = e => { e.preventDefault(); setTab("chat"); };
  $("theme-seg").onclick = e => { const b = e.target.closest("button[data-v]"); if (b) { setTheme(b.dataset.v); renderAbout(); } };
  $("lang-seg").onclick = e => { const b = e.target.closest("button[data-v]"); if (b) setLang(b.dataset.v); };

  $("auth-save-btn").onclick = () => saveApiKey($("auth-key-input").value);
  $("auth-key-input").onkeydown = e => { if (e.key === "Enter") saveApiKey($("auth-key-input").value); };
  $("about-key-save").onclick = () => saveApiKey($("about-api-key").value);
  $("about-key-clear").onclick = () => saveApiKey("");
  $("ui-error-close").onclick = hideUiError;
  $("s-show-reason").onchange = e => { uiPrefs.showReason = e.target.checked; saveUiPrefs(); renderChat(); };
  $("s-enter-send").onchange = e => { uiPrefs.enterSend = e.target.checked; saveUiPrefs(); };

  // Chat
  $("new-chat-btn").onclick = newChat;
  $("sidebar-search").oninput = renderSidebar;
  $("sidebar-toggle").onclick = () => {
    const sb = $("sidebar");
    if (window.innerWidth <= 900) sb.classList.toggle("open");
    else sb.hidden = !sb.hidden;
  };
  $("sidebar-collapse-btn").onclick = () => {
    const sb = $("sidebar");
    if (window.innerWidth <= 900) sb.classList.remove("open");
    else sb.hidden = true;
  };
  $("delete-chat-btn").onclick = () => { if (activeChatId) removeChat(activeChatId); };
  $("export-md-btn").onclick = () => {
    const c = currentChat();
    if (!c) return toast("info", "Export", currentLang === "zh" ? "当前会话为空" : "Current chat is empty");
    downloadText(chatTitle(c).replace(/[\\/:*?"<>|]/g, "_") + ".md", chatToMarkdown(c), "text/markdown;charset=utf-8");
  };
  $("import-chat-btn").onclick = () => $("import-chat-file").click();
  $("import-chat-file").onchange = async e => { await importChatsFromFiles(e.target.files); e.target.value = ""; };

  $("composer").onsubmit = e => { e.preventDefault(); sendMessage({}); };
  $("stop-btn").onclick = () => { stopGeneration(); };
  $("input").addEventListener("input", () => {
    autoGrowInput(); updateSendButton();
    if (activeChatId) {
      clearTimeout(window._draftTimer);
      window._draftTimer = setTimeout(() => saveChatDraft(activeChatId, $("input").value), 350);
    }
  });
  $("input").addEventListener("keydown", e => {
    if (e.key === "Enter") {
      const isComposing = e.isComposing || e.keyCode === 229;
      if (isComposing) return;
      const shouldSend = uiPrefs.enterSend ? !e.shiftKey : (e.ctrlKey || e.metaKey);
      if (shouldSend) { e.preventDefault(); sendMessage({}); }
    } else if (e.key === "Escape" && sendingPending) {
      stopGeneration();
    }
  });
  $("input").addEventListener("paste", e => {
    const items = e.clipboardData && e.clipboardData.items;
    if (!items) return;
    const imgs = [];
    for (const it of items) if (it.kind === "file" && it.type.startsWith("image/")) { const f = it.getAsFile(); if (f) imgs.push(f); }
    if (imgs.length) { e.preventDefault(); addImagesFromFiles(imgs); }
  });
  const cm = document.querySelector(".chat-main");
  cm.addEventListener("dragover", e => { e.preventDefault(); });
  cm.addEventListener("drop", e => { e.preventDefault(); if (e.dataTransfer && e.dataTransfer.files) addImagesFromFiles(e.dataTransfer.files); });
  $("attach-btn").onclick = () => $("file").click();
  $("file").onchange = e => { addImagesFromFiles(e.target.files); e.target.value = ""; };

  // Cancel edit banner button -> clearEditMode
  $("cancel-edit-btn").onclick = () => { clearEditMode(); };

  $("chat-model-select").onchange = e => {
    const next = e.target.value;
    if (next === selectedModelId) return;
    const isLoaded = loadedModels.has(next) || (modelsList.find(m => m.id === next) || {}).loaded;
    if (isLoaded) { selectedModelId = next; }
    else loadOrSwapModel(next);
  };

  // Drawer
  $("sampling-btn").onclick = openDrawer;
  $("drawer-close").onclick = closeDrawer;
  $("drawer-ok").onclick = closeDrawer;
  $("scrim").onclick = closeDrawer;
  $("s-reset").onclick = resetDrawerToServerDefaults;
  $("s-thinking").onclick = e => {
    const b = e.target.closest("button[data-v]");
    if (!b) return;
    settings.thinking = b.dataset.v;
    syncThinkingSeg();
    persistSettings();
  };
  $("s-tools-example").onclick = () => {
    settings.toolsText = JSON.stringify([{
      type: "function",
      function: {
        name: "get_weather",
        description: "查询指定城市当前天气",
        parameters: { type: "object", properties: { city: { type: "string" }, unit: { type: "string" } }, required: ["city"] },
      },
    }], null, 2);
    $("s-tools").value = settings.toolsText;
    persistSettings();
  };
  document.querySelectorAll(".md-body").forEach(el => {
    el.addEventListener("click", e => {
      const btn = e.target.closest(".code-copy");
      if (btn && btn.dataset.code) { copyText(decodeURIComponent(btn.dataset.code)); btn.textContent = "Copied"; setTimeout(() => { btn.textContent = "Copy"; }, 1200); }
    });
  });
  // Delegate code copy on #chat (containers are re-created).
  $("chat").addEventListener("click", e => {
    const btn = e.target.closest(".code-copy");
    if (btn && btn.dataset.code) {
      copyText(decodeURIComponent(btn.dataset.code));
      btn.textContent = t("common.copied");
      setTimeout(() => { btn.textContent = "Copy"; }, 1200);
    }
  });

  // Monitor
  $("monitor-refresh-btn").onclick = () => pollDashboard(true);
  $("monitor-share-btn").onclick = () => {
    const snap = lastDash || { health, status: statusJson, slots: slotsArr };
    const json = JSON.stringify(snap, null, 2);
    copyText(json);
    downloadText("voltaxceed-monitor-" + Date.now() + ".json", json, "application/json");
  };

  // Requests
  $("req-filter").onchange = renderReqList;
  $("req-search").oninput = renderReqList;
  $("close-detail").onclick = closeReqDetail;
  $("req-back-btn").onclick = closeReqDetail;
  document.querySelectorAll(".pane-tabs [data-pane]").forEach(b => {
    b.onclick = () => { reqPane = b.dataset.pane; renderReqDetailContent(); };
  });
  $("copy-detail-btn").onclick = () => copyText($("content").textContent);
  $("req-clear-btn").onclick = async () => {
    if (requestsApiSupported) {
      try { await apiFetch("/api/requests/clear", { method: "POST", body: "{}" }); } catch (_) {}
    } else {
      for (let i = localRequests.length - 1; i >= 0; i--) if (!activeReq(localRequests[i])) localRequests.splice(i, 1);
    }
    closeReqDetail();
    refreshRequests();
  };

  // Models
  $("models-refresh-btn").onclick = async () => { await loadPropsAndModels(true); await pollDashboard(true); renderModels(); };
  $("unload-btn").onclick = unloadModel;
  $("sleep-btn").onclick = () => sleepOrWake(false);
  $("wake-btn").onclick = () => sleepOrWake(true);

  // About
  $("view-template-btn").onclick = () => { $("template-box").hidden = !$("template-box").hidden; };
  $("copy-curl-btn").onclick = () => {
    const model = (health && health.model) || "model";
    const keyLine = apiKey ? `  -H "Authorization: Bearer ${apiKey}" \\\n` : "";
    const cmd = `curl ${location.origin}/v1/chat/completions \\\n  -H "Content-Type: application/json" \\\n${keyLine}  -d '{"model":"${model}","messages":[{"role":"user","content":"Hello"}],"max_tokens":256,"stream":true,"stream_options":{"include_usage":true}}'`;
    copyText(cmd);
  };

  window.addEventListener("hashchange", () => {
    const h = (location.hash || "").replace(/^#/, "");
    if (["chat", "monitor", "requests", "models", "about"].includes(h) && h !== currentTab) setTab(h, false);
  });
  document.addEventListener("keydown", e => {
    if (e.key === "Escape" && !$("drawer").hidden) closeDrawer();
  });
  window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => { if (themePref === "system") applyTheme(); });
  document.addEventListener("visibilitychange", () => { if (!document.hidden) pollDashboard(true); });
}

function scheduleDashboardLoop() {
  const tick = () => {
    pollDashboard(false);
    const interval = (currentTab === "monitor" || sendingPending) ? 1000 : 1800;
    setTimeout(tick, interval);
  };
  setTimeout(tick, 1200);
}
function scheduleRequestsLoop() {
  const tick = () => {
    if ((currentTab === "requests" || sendingPending) && !document.hidden) refreshRequests();
    setTimeout(tick, 2000);
  };
  setTimeout(tick, 2500);
}

async function initApp() {
  currentLang = detectDefaultLang();
  applyI18n();
  applyTheme();
  wireEvents();

  // Extra sidebar JSON backup button (backup all chats).
  const sideFoot = document.createElement("div");
  sideFoot.className = "row";
  sideFoot.style.cssText = "gap:6px";
  sideFoot.innerHTML = `<button type="button" class="st-btn st-btn--ghost st-btn--sm" id="export-json-btn" style="flex:1;font-size:12px" title="Backup all chats as JSON">Backup JSON</button>`;
  $("sidebar-list").parentNode.appendChild(sideFoot);
  $("export-json-btn").onclick = () => {
    downloadText("voltaxceed-chats-" + new Date().toISOString().slice(0, 10) + ".json",
      JSON.stringify(chats.map(c => sanitizeChatForDisk(c, { keepModel: true })), null, 2), "application/json;charset=utf-8");
  };

  await migrateLegacyIfNeeded();
  chats = loadChatsFromStorage();
  // Persist any legacy chats merged from cx_chats fallback.
  for (const c of chats) if (c._dirty) persistChat(c);
  let startId = (pinnedChatId && chats.some(c => c.id === pinnedChatId)) ? pinnedChatId : (chats[0] ? chats[0].id : null);
  if (startId) {
    activeChatId = startId;
    const d = loadChatDraft(startId);
    if (d) $("input").value = d;
    showRecoveredDraftBannerIfNeeded(startId);
  } else {
    const c = makeChat("");
    chats.unshift(c);
    activeChatId = c.id;
  }
  renderSidebar();
  renderChat();
  renderAttachments();

  setTab(initialRoute(), false);
  updateSendButton();
  focusComposer();
  if (apiKey) $("auth-key-input").value = apiKey;

  loadHealth();
  loadPropsAndModels(false);
  pollDashboard(true);
  scheduleDashboardLoop();
  scheduleRequestsLoop();
  setInterval(loadHealth, 3500);
  setInterval(() => { if (currentTab === "monitor") drawRateChart(); }, 2000);
}

initApp();
