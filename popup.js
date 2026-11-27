/**
 * popup.js — No Shorts v2.3
 *
 * Manages popup UI state, Recent Focuses (top 5), and storage persistence.
 * content.js listens to storage.onChanged and updates YouTube tabs live.
 */

"use strict";

const api = typeof browser !== "undefined" ? browser : chrome;
const storage = api.storage.local;
const MAX_RECENT_FOCUSES = 5;

function getPrefs(defaults, callback) {
  try {
    const res = storage.get(defaults, callback);
    if (res && typeof res.then === "function") {
      res.then(callback).catch(() => {});
    }
  } catch (_) {
    callback(defaults);
  }
}

/* ── DOM refs ──────────────────────────────────────────────────── */
const toggleHide = document.getElementById("toggle-hide");
const toggleFeed = document.getElementById("toggle-feed");
const toggleRemember = document.getElementById("toggle-remember");
const feedBody = document.getElementById("feed-body");
const kwInput = document.getElementById("kw-input");
const kwAddBtn = document.getElementById("kw-add");
const chipList = document.getElementById("chip-list");
const emptyHint = document.getElementById("empty-hint");
const recentSection = document.getElementById("recent-section");
const recentList = document.getElementById("recent-list");

/* ── State ─────────────────────────────────────────────────────── */
let keywords = [];
let recentFocuses = [];

/* ── Load saved preferences ────────────────────────────────────── */
getPrefs(
  {
    hideShorts: true,
    feedFilterEnabled: false,
    feedKeywords: [],
    rememberFeed: false,
    recentFocuses: [],
  },
  (prefs) => {
    toggleHide.checked = prefs.hideShorts !== false;
    toggleFeed.checked = !!prefs.feedFilterEnabled;
    toggleRemember.checked = !!prefs.rememberFeed;
    keywords = Array.isArray(prefs.feedKeywords) ? prefs.feedKeywords : [];
    recentFocuses = Array.isArray(prefs.recentFocuses)
      ? prefs.recentFocuses.slice(0, MAX_RECENT_FOCUSES)
      : [];

    renderChips();
    renderRecentFocuses();
    setFeedBodyVisible(toggleFeed.checked);
  }
);

/* ── Shorts toggle ─────────────────────────────────────────────── */
toggleHide.addEventListener("change", () => {
  storage.set({ hideShorts: toggleHide.checked });
});

/* ── Feed filter & Remember this toggles ───────────────────────── */
toggleFeed.addEventListener("change", () => {
  const enabled = toggleFeed.checked;
  setFeedBodyVisible(enabled);
  if (enabled && kwInput.value.trim()) {
    addKeyword();
  }
  storage.set({ feedFilterEnabled: enabled });
});

toggleRemember.addEventListener("change", () => {
  storage.set({ rememberFeed: toggleRemember.checked });
});

function setFeedBodyVisible(visible) {
  feedBody.classList.toggle("visible", visible);
}

/* ── Recent Focuses (5 most recent searches) ───────────────────── */
function recordRecentFocus(kw) {
  recentFocuses = [
    kw,
    ...recentFocuses.filter((r) => r.toLowerCase() !== kw.toLowerCase()),
  ].slice(0, MAX_RECENT_FOCUSES);
  storage.set({ recentFocuses });
  renderRecentFocuses();
}

function renderRecentFocuses() {
  recentList.textContent = "";
  recentSection.classList.toggle("visible", recentFocuses.length > 0);

  for (const focus of recentFocuses) {
    const pill = document.createElement("button");
    pill.type = "button";
    pill.className = "recent-pill";
    pill.textContent = focus;
    pill.title = "Add " + focus;
    pill.addEventListener("click", () => {
      addSingleKeyword(focus);
    });
    recentList.appendChild(pill);
  }
}

/* ── Keyword management ────────────────────────────────────────── */
function addSingleKeyword(kw) {
  const clean = kw.trim();
  if (!clean) return false;

  recordRecentFocus(clean);

  if (!keywords.some((k) => k.toLowerCase() === clean.toLowerCase())) {
    keywords.push(clean);
    saveKeywords();
    renderChips();
    return true;
  }
  return false;
}

function addKeyword() {
  const raw = kwInput.value.trim();
  if (!raw) return;

  const parts = raw.split(",").map((s) => s.trim()).filter(Boolean);
  for (const kw of parts) {
    addSingleKeyword(kw);
  }
  kwInput.value = "";
}

function removeKeyword(idx) {
  keywords.splice(idx, 1);
  saveKeywords();
  renderChips();
}

function saveKeywords() {
  storage.set({ feedKeywords: keywords });
}

function renderChips() {
  chipList.textContent = "";
  emptyHint.style.display = keywords.length ? "none" : "block";

  keywords.forEach((kw, i) => {
    const chip = document.createElement("div");
    chip.className = "chip";

    const label = document.createElement("span");
    label.title = kw;
    label.textContent = kw;

    const del = document.createElement("span");
    del.className = "del";
    del.textContent = "×";
    del.title = "Remove";
    del.addEventListener("click", () => removeKeyword(i));

    chip.appendChild(label);
    chip.appendChild(del);
    chipList.appendChild(chip);
  });
}

kwAddBtn.addEventListener("click", addKeyword);
kwInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") addKeyword();
});
