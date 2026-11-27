/**
 * No Shorts — content.js  v2.1
 *
 * Feature 1 — Hide Shorts & Redirect /shorts/
 *   Removes Shorts from every YouTube surface (feed, search, sidebar,
 *   channel tabs) and optionally redirects /shorts/<id> to /watch?v=<id>.
 *   Respects user toggles cleanly without leaking observers.
 *
 * Feature 2 — Toggle Feed (Keyword-based Custom Feed)
 *   Does NOT rearrange or hide individual cards in YouTube's existing feed.
 *   Instead, when enabled on the home page (/) with >= 1 keyword, it hides
 *   the original grid container as a whole, fetches real YouTube search
 *   results for the user's keyword(s), and renders a clean custom feed grid.
 *   Turning it off immediately restores the untouched original feed.
 *
 * Works on Chromium (MV3) and Firefox (MV2).
 */

(function () {
  "use strict";

  /* ═══════════════════════════════════════════════════════════════════
     §0 — Cross-browser API & Storage Helpers
  ═══════════════════════════════════════════════════════════════════ */
  const extAPI = typeof browser !== "undefined" ? browser : chrome;

  function getPrefs(defaults, callback) {
    try {
      const res = extAPI.storage.local.get(defaults, callback);
      // Firefox browser.storage.local.get returns a Promise when no cb is used,
      // or may ignore callback in some MV2/MV3 configurations.
      if (res && typeof res.then === "function") {
        res.then(callback).catch(() => {});
      }
    } catch (_) {
      callback(defaults);
    }
  }

  const DEFAULT_PREFS = {
    hideShorts: true,
    feedFilterEnabled: false,
    feedKeywords: [],
    rememberFeed: false,
  };

  const state = {
    prefsLoaded: false,
    hideShorts: true,
    feedFilterEnabled: false,
    feedKeywords: [],
  };

  /* ═══════════════════════════════════════════════════════════════════
     §1 — SHORTS: CSS Injection & DOM Hiding
  ═══════════════════════════════════════════════════════════════════ */
  const SHORTS_CSS = `
    ytd-rich-section-renderer[is-shorts],
    ytd-reel-shelf-renderer,
    ytd-reel-item-renderer,
    ytm-shorts-lockup-view-model,
    ytm-shorts-lockup-view-model-v2,
    tp-yt-paper-tab:has([title="Shorts"]),
    yt-tab-shape[tab-title="Shorts"],
    ytd-guide-entry-renderer:has(a[href="/shorts"]),
    ytd-mini-guide-entry-renderer:has(a[href="/shorts"]),
    ytd-video-renderer:has(a[href*="/shorts/"]),
    ytd-compact-video-renderer:has(a[href*="/shorts/"]),
    ytd-rich-item-renderer:has(a[href*="/shorts/"]),
    grid-shelf-view-model:has(a[href*="/shorts/"]) {
      display: none !important;
    }
  `;

  function injectShortsCSS() {
    if (document.getElementById("ns-shorts-style")) return;
    const s = document.createElement("style");
    s.id = "ns-shorts-style";
    s.textContent = SHORTS_CSS;
    (document.head || document.documentElement).appendChild(s);
  }

  function removeShortsCSS() {
    const s = document.getElementById("ns-shorts-style");
    if (s) s.remove();
    document.querySelectorAll("[data-ns-shorts]").forEach((el) => {
      el.style.removeProperty("display");
      el.removeAttribute("data-ns-shorts");
    });
  }

  const SHORTS_DIRECT = [
    "ytd-reel-shelf-renderer",
    "ytd-rich-section-renderer[is-shorts]",
    "ytd-reel-item-renderer",
    "ytm-shorts-lockup-view-model",
    "ytm-shorts-lockup-view-model-v2",
  ];

  const SHORTS_CONTAINERS = [
    "ytd-rich-item-renderer",
    "ytd-video-renderer",
    "ytd-compact-video-renderer",
    "ytd-grid-video-renderer",
    "ytd-guide-entry-renderer",
    "ytd-mini-guide-entry-renderer",
    "grid-shelf-view-model",
  ];

  function isShortsEl(el) {
    return !!el.querySelector('a[href*="/shorts/"], a[href="/shorts"]');
  }

  function markShorts(el) {
    if (el.closest("#ns-custom-feed")) return;
    el.style.setProperty("display", "none", "important");
    el.setAttribute("data-ns-shorts", "1");
  }

  function scanShorts(root) {
    if (!state.hideShorts) return;
    if (root.id === "ns-custom-feed" || (root.closest && root.closest("#ns-custom-feed"))) return;

    for (const sel of SHORTS_DIRECT) {
      try {
        root.querySelectorAll(sel).forEach(markShorts);
      } catch (_) {}
    }
    for (const sel of SHORTS_CONTAINERS) {
      try {
        root.querySelectorAll(sel).forEach((el) => {
          if (!el.hasAttribute("data-ns-shorts") && isShortsEl(el)) {
            markShorts(el);
          }
        });
      } catch (_) {}
    }
  }

  // Inject CSS immediately at document_start to prevent flash of Shorts;
  // if user has disabled hideShorts in storage, applyPrefs will remove it.
  injectShortsCSS();

  /* ═══════════════════════════════════════════════════════════════════
     §3 — CUSTOM FEED: Fetch & Parse YouTube Search Results
  ═══════════════════════════════════════════════════════════════════ */
  const INITIAL_PAGE_SIZE = 15;
  const SHOW_MORE_STEP = 10;

  // cacheKey (lowercase keyword) -> { videos, seenIds, continuation, apiKey, clientVersion }
  const categoryCache = new Map();
  let activeFetchId = 0;

  function isHomePage() {
    return location.pathname === "/" || location.pathname === "";
  }

  /**
   * Extract ytInitialData JSON from YouTube's /results HTML response.
   */
  function extractYtInitialData(html) {
    const markers = ["var ytInitialData = ", 'window["ytInitialData"] = '];
    for (const marker of markers) {
      const idx = html.indexOf(marker);
      if (idx === -1) continue;
      const start = html.indexOf("{", idx + marker.length);
      if (start === -1) continue;

      let depth = 0;
      let inStr = false;
      let escaped = false;
      for (let i = start; i < html.length; i++) {
        const ch = html[i];
        if (inStr) {
          if (escaped) {
            escaped = false;
          } else if (ch === "\\") {
            escaped = true;
          } else if (ch === '"') {
            inStr = false;
          }
        } else {
          if (ch === '"') {
            inStr = true;
          } else if (ch === "{") {
            depth++;
          } else if (ch === "}") {
            depth--;
            if (depth === 0) {
              try {
                return JSON.parse(html.slice(start, i + 1));
              } catch (_) {
                return null;
              }
            }
          }
        }
      }
    }
    return null;
  }

  function extractInnerTubeConfig(html) {
    const keyMatch = html.match(/"INNERTUBE_API_KEY":"([^"]+)"/);
    const verMatch = html.match(/"INNERTUBE_CLIENT_VERSION":"([^"]+)"/);
    return {
      apiKey: keyMatch ? keyMatch[1] : null,
      clientVersion: verMatch ? verMatch[1] : "2.20250101.00.00",
    };
  }

  function extractContinuationToken(node) {
    if (!node || typeof node !== "object") return null;
    if (node.continuationItemRenderer?.continuationEndpoint?.continuationCommand?.token) {
      return node.continuationItemRenderer.continuationEndpoint.continuationCommand.token;
    }
    if (Array.isArray(node)) {
      for (const item of node) {
        const tok = extractContinuationToken(item);
        if (tok) return tok;
      }
    } else {
      for (const key of Object.keys(node)) {
        const tok = extractContinuationToken(node[key]);
        if (tok) return tok;
      }
    }
    return null;
  }

  /**
   * Recursively collect videoRenderer objects from ytInitialData or continuation JSON.
   */
  function collectVideos(node, out = []) {
    if (!node || typeof node !== "object") return out;

    if (node.videoRenderer && node.videoRenderer.videoId) {
      const v = node.videoRenderer;
      const url = v.navigationEndpoint?.commandMetadata?.webCommandMetadata?.url || "";
      if (!url.startsWith("/shorts/")) {
        const title =
          v.title?.runs?.map((r) => r.text).join("") ||
          v.title?.simpleText ||
          "Untitled";
        const channel =
          v.ownerText?.runs?.[0]?.text ||
          v.longBylineText?.runs?.[0]?.text ||
          "";
        const lengthText = v.lengthText?.simpleText || "";
        const viewCount = v.shortViewCountText?.simpleText || v.viewCountText?.simpleText || "";
        const publishedTime = v.publishedTimeText?.simpleText || "";

        out.push({
          videoId: v.videoId,
          title,
          channel,
          lengthText,
          viewCount,
          publishedTime,
          thumbnail: `https://i.ytimg.com/vi/${v.videoId}/hqdefault.jpg`,
        });
      }
      return out;
    }

    if (Array.isArray(node)) {
      for (const item of node) collectVideos(item, out);
    } else {
      for (const key of Object.keys(node)) {
        collectVideos(node[key], out);
      }
    }
    return out;
  }

  async function fetchCategoryInitial(keyword, forceRefresh = false) {
    const key = keyword.toLowerCase();
    if (!forceRefresh && categoryCache.has(key)) {
      return categoryCache.get(key);
    }

    const url = "https://www.youtube.com/results?search_query=" + encodeURIComponent(keyword);
    const resp = await fetch(url, { credentials: "same-origin" });
    if (!resp.ok) throw new Error("HTTP " + resp.status);
    const html = await resp.text();
    const data = extractYtInitialData(html);
    const { apiKey, clientVersion } = extractInnerTubeConfig(html);

    const rawVideos = data ? collectVideos(data, []) : [];
    const seenIds = new Set();
    const videos = [];
    for (const v of rawVideos) {
      if (!seenIds.has(v.videoId)) {
        seenIds.add(v.videoId);
        videos.push(v);
      }
    }

    const entry = {
      keyword,
      videos,
      seenIds,
      visibleCount: INITIAL_PAGE_SIZE,
      continuation: data ? extractContinuationToken(data) : null,
      apiKey,
      clientVersion,
    };
    categoryCache.set(key, entry);
    return entry;
  }

  async function fetchCategoryMore(entry) {
    if (!entry.continuation || !entry.apiKey) return;
    const url = "https://www.youtube.com/youtubei/v1/search?key=" + encodeURIComponent(entry.apiKey);
    const resp = await fetch(url, {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        context: {
          client: {
            clientName: "WEB",
            clientVersion: entry.clientVersion,
          },
        },
        continuation: entry.continuation,
      }),
    });
    if (!resp.ok) {
      entry.continuation = null;
      return;
    }
    const data = await resp.json();
    const moreVideos = collectVideos(data, []);
    for (const v of moreVideos) {
      if (!entry.seenIds.has(v.videoId)) {
        entry.seenIds.add(v.videoId);
        entry.videos.push(v);
      }
    }
    entry.continuation = extractContinuationToken(data);
  }

  /* ═══════════════════════════════════════════════════════════════════
     §4 — CUSTOM FEED: Styles & Rendering (Never mutates original feed)
  ═══════════════════════════════════════════════════════════════════ */
  function injectCustomFeedCSS() {
    if (document.getElementById("ns-feed-style")) return;
    const style = document.createElement("style");
    style.id = "ns-feed-style";
    style.textContent = `
      #ns-custom-feed {
        width: 100%;
        padding: 16px 24px 48px;
        box-sizing: border-box;
        font-family: "Roboto", "Arial", sans-serif;
        color: var(--yt-spec-text-primary, #f1f1f1);
      }
      .ns-feed-bar {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        margin-bottom: 24px;
        padding: 12px 16px;
        border-radius: 12px;
        background: var(--yt-spec-badge-chip-background, rgba(255, 255, 255, 0.08));
      }
      .ns-feed-bar-left {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 8px;
        font-size: 14px;
        font-weight: 500;
      }
      .ns-kw-pill {
        display: inline-block;
        padding: 4px 10px;
        border-radius: 999px;
        font-size: 12px;
        font-weight: 600;
        background: #ff3333;
        color: #fff;
      }
      .ns-feed-bar-actions {
        display: flex;
        gap: 8px;
      }
      .ns-btn {
        border: none;
        border-radius: 8px;
        padding: 7px 14px;
        font-size: 12px;
        font-weight: 600;
        cursor: pointer;
        background: var(--yt-spec-button-chip-background-hover, rgba(255, 255, 255, 0.14));
        color: var(--yt-spec-text-primary, #f1f1f1);
        transition: opacity 0.15s;
      }
      .ns-btn:hover { opacity: 0.85; }
      .ns-btn:disabled { opacity: 0.5; cursor: wait; }
      .ns-category-section {
        margin-bottom: 42px;
      }
      .ns-category-heading {
        font-size: 28px;
        font-weight: 800;
        letter-spacing: -0.3px;
        line-height: 1.2;
        margin: 0 0 18px;
        padding: 4px 0 4px 14px;
        border-left: 5px solid #ff3333;
        color: var(--yt-spec-text-primary, #f1f1f1);
        display: flex;
        align-items: baseline;
        gap: 10px;
      }
      .ns-category-count {
        font-size: 14px;
        font-weight: 500;
        color: var(--yt-spec-text-secondary, #aaa);
      }
      .ns-grid {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(300px, 1fr));
        gap: 24px 16px;
      }
      .ns-show-more-wrap {
        display: flex;
        justify-content: center;
        margin-top: 20px;
      }
      .ns-show-more-btn {
        border: 1px solid var(--yt-spec-10-percent-layer, rgba(255, 255, 255, 0.2));
        border-radius: 999px;
        padding: 9px 24px;
        font-size: 13px;
        font-weight: 600;
        cursor: pointer;
        background: transparent;
        color: var(--yt-spec-text-primary, #f1f1f1);
        transition: background 0.15s;
      }
      .ns-show-more-btn:hover {
        background: var(--yt-spec-button-chip-background-hover, rgba(255, 255, 255, 0.1));
      }
      .ns-show-more-btn:disabled {
        opacity: 0.5;
        cursor: wait;
      }
      .ns-card {
        display: flex;
        flex-direction: column;
        text-decoration: none;
        color: inherit;
        cursor: pointer;
      }
      .ns-thumb-wrap {
        position: relative;
        width: 100%;
        aspect-ratio: 16 / 9;
        border-radius: 12px;
        overflow: hidden;
        background: #181818;
      }
      .ns-thumb-wrap img {
        width: 100%;
        height: 100%;
        object-fit: cover;
        display: block;
      }
      .ns-duration {
        position: absolute;
        right: 6px;
        bottom: 6px;
        background: rgba(0, 0, 0, 0.82);
        color: #fff;
        font-size: 12px;
        font-weight: 600;
        padding: 2px 6px;
        border-radius: 4px;
      }
      .ns-meta {
        padding-top: 10px;
      }
      .ns-title {
        font-size: 15px;
        font-weight: 600;
        line-height: 1.35;
        display: -webkit-box;
        -webkit-line-clamp: 2;
        -webkit-box-orient: vertical;
        overflow: hidden;
        margin-bottom: 4px;
        color: var(--yt-spec-text-primary, #f1f1f1);
      }
      .ns-sub {
        font-size: 13px;
        color: var(--yt-spec-text-secondary, #aaa);
        line-height: 1.4;
      }
      .ns-status {
        text-align: center;
        padding: 64px 16px;
        font-size: 15px;
        color: var(--yt-spec-text-secondary, #aaa);
      }
    `;
    (document.head || document.documentElement).appendChild(style);
  }

  function getHomeHost() {
    const browse = document.querySelector('ytd-browse[page-subtype="home"]');
    if (!browse) return null;
    const primary = browse.querySelector("#primary") || browse;
    const origGrid = primary.querySelector("ytd-rich-grid-renderer");
    return { browse, primary, origGrid };
  }

  function restoreOriginalFeed() {
    const existing = document.getElementById("ns-custom-feed");
    if (existing) existing.remove();

    document.querySelectorAll("[data-ns-orig-hidden]").forEach((el) => {
      el.style.removeProperty("display");
      el.removeAttribute("data-ns-orig-hidden");
    });
  }

  function hideOriginalGrid(origGrid) {
    if (origGrid && !origGrid.hasAttribute("data-ns-orig-hidden")) {
      origGrid.style.setProperty("display", "none", "important");
      origGrid.setAttribute("data-ns-orig-hidden", "1");
    }
  }

  function toTitleCase(str) {
    return str
      .trim()
      .split(/\s+/)
      .map((w) => (w ? w.charAt(0).toUpperCase() + w.slice(1) : ""))
      .join(" ");
  }

  function createEl(tag, className, text) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined) el.textContent = text;
    return el;
  }

  function buildVideoCard(v) {
    const card = createEl("a", "ns-card");
    card.href = "/watch?v=" + encodeURIComponent(v.videoId);

    const thumbWrap = createEl("div", "ns-thumb-wrap");
    const img = document.createElement("img");
    img.src = v.thumbnail;
    img.alt = v.title;
    img.loading = "lazy";
    thumbWrap.appendChild(img);

    if (v.lengthText) {
      thumbWrap.appendChild(createEl("span", "ns-duration", v.lengthText));
    }
    card.appendChild(thumbWrap);

    const meta = createEl("div", "ns-meta");
    meta.appendChild(createEl("div", "ns-title", v.title));

    const subParts = [v.channel, v.viewCount, v.publishedTime].filter(Boolean);
    meta.appendChild(createEl("div", "ns-sub", subParts.join(" • ")));
    card.appendChild(meta);

    return card;
  }

  function renderCategorySection(entry) {
    const section = createEl("section", "ns-category-section");

    const heading = createEl("h2", "ns-category-heading");
    heading.appendChild(createEl("span", "", toTitleCase(entry.keyword) + ":"));
    const countLabel = createEl("span", "ns-category-count");
    heading.appendChild(countLabel);
    section.appendChild(heading);

    const grid = createEl("div", "ns-grid");
    section.appendChild(grid);

    const moreWrap = createEl("div", "ns-show-more-wrap");
    const moreBtn = createEl("button", "ns-show-more-btn", "Show more");
    moreWrap.appendChild(moreBtn);
    section.appendChild(moreWrap);

    function syncSectionView() {
      grid.textContent = "";
      const slice = entry.videos.slice(0, entry.visibleCount);

      if (!slice.length) {
        grid.appendChild(createEl("div", "ns-status", `No videos found for "${entry.keyword}".`));
        countLabel.textContent = "(0)";
        moreWrap.style.display = "none";
        return;
      }

      for (const v of slice) {
        grid.appendChild(buildVideoCard(v));
      }

      countLabel.textContent = `(${slice.length} shown)`;
      const hasMore = entry.videos.length > entry.visibleCount || !!entry.continuation;
      moreWrap.style.display = hasMore ? "flex" : "none";
    }

    moreBtn.addEventListener("click", async () => {
      const targetCount = entry.visibleCount + SHOW_MORE_STEP;
      if (entry.videos.length < targetCount && entry.continuation) {
        moreBtn.disabled = true;
        moreBtn.textContent = "Loading…";
        try {
          await fetchCategoryMore(entry);
        } catch (_) {}
        moreBtn.disabled = false;
        moreBtn.textContent = "Show more";
      }
      entry.visibleCount = Math.min(targetCount, entry.videos.length);
      syncSectionView();
    });

    syncSectionView();
    return section;
  }

  function renderCustomFeedUI(container, categories, keywords, statusText) {
    container.textContent = "";

    // Header bar
    const bar = createEl("div", "ns-feed-bar");
    const left = createEl("div", "ns-feed-bar-left");
    left.appendChild(createEl("span", "", "Custom Feed:"));
    for (const kw of keywords) {
      left.appendChild(createEl("span", "ns-kw-pill", toTitleCase(kw)));
    }
    bar.appendChild(left);

    const actions = createEl("div", "ns-feed-bar-actions");
    const refreshBtn = createEl("button", "ns-btn", "Refresh");
    refreshBtn.addEventListener("click", () => updateCustomFeed(true));
    const offBtn = createEl("button", "ns-btn", "Show Default Feed");
    offBtn.addEventListener("click", () => {
      extAPI.storage.local.set({ feedFilterEnabled: false });
    });
    actions.appendChild(refreshBtn);
    actions.appendChild(offBtn);
    bar.appendChild(actions);
    container.appendChild(bar);

    if (statusText) {
      container.appendChild(createEl("div", "ns-status", statusText));
      return;
    }

    for (const entry of categories) {
      container.appendChild(renderCategorySection(entry));
    }
  }

  let homeRetryTimer = null;

  async function updateCustomFeed(forceRefresh = false) {
    if (homeRetryTimer) {
      clearTimeout(homeRetryTimer);
      homeRetryTimer = null;
    }

    if (!state.feedFilterEnabled || !state.feedKeywords.length || !isHomePage()) {
      restoreOriginalFeed();
      return;
    }

    const host = getHomeHost();
    if (!host || !host.origGrid) {
      homeRetryTimer = setTimeout(() => updateCustomFeed(forceRefresh), 250);
      return;
    }

    injectCustomFeedCSS();
    hideOriginalGrid(host.origGrid);

    let container = document.getElementById("ns-custom-feed");
    if (!container) {
      container = createEl("div");
      container.id = "ns-custom-feed";
      host.primary.insertBefore(container, host.origGrid);
    }

    const fetchId = ++activeFetchId;
    renderCustomFeedUI(
      container,
      [],
      state.feedKeywords,
      `Loading videos for "${state.feedKeywords.join('", "')}"…`
    );

    try {
      const categories = await Promise.all(
        state.feedKeywords.map((kw) =>
          fetchCategoryInitial(kw, forceRefresh).catch(() => ({
            keyword: kw,
            videos: [],
            seenIds: new Set(),
            visibleCount: INITIAL_PAGE_SIZE,
            continuation: null,
          }))
        )
      );
      if (fetchId !== activeFetchId) return;
      if (!state.feedFilterEnabled || !isHomePage()) return;
      renderCustomFeedUI(container, categories, state.feedKeywords, null);
    } catch (_) {
      if (fetchId !== activeFetchId) return;
      renderCustomFeedUI(
        container,
        [],
        state.feedKeywords,
        "Could not load videos. Check your connection and click Refresh."
      );
    }
  }

  /* ═══════════════════════════════════════════════════════════════════
     §5 — STORAGE: Load & React in Real-Time
  ═══════════════════════════════════════════════════════════════════ */
  function applyPrefs(prefs) {
    const prevFeedEnabled = state.feedFilterEnabled;
    const prevKeywords = state.feedKeywords.join("\n");

    state.prefsLoaded = true;
    state.hideShorts = prefs.hideShorts !== false;
    state.feedFilterEnabled = !!prefs.feedFilterEnabled;
    state.feedKeywords = Array.isArray(prefs.feedKeywords)
      ? prefs.feedKeywords.map((k) => String(k).trim()).filter(Boolean)
      : [];

    if (state.hideShorts) {
      injectShortsCSS();
      scanShorts(document);
    } else {
      removeShortsCSS();
    }

    const feedChanged =
      prevFeedEnabled !== state.feedFilterEnabled ||
      prevKeywords !== state.feedKeywords.join("\n");

    if (feedChanged || (state.feedFilterEnabled && isHomePage() && !document.getElementById("ns-custom-feed"))) {
      updateCustomFeed(false);
    }
  }

  getPrefs(DEFAULT_PREFS, (prefs) => {
    // On a fresh page load or reload, if "Remember this" is unchecked, reset the feed.
    if (!prefs.rememberFeed && (prefs.feedFilterEnabled || (prefs.feedKeywords && prefs.feedKeywords.length))) {
      const resetPrefs = { ...prefs, feedFilterEnabled: false, feedKeywords: [] };
      extAPI.storage.local.set({ feedFilterEnabled: false, feedKeywords: [] });
      applyPrefs(resetPrefs);
      return;
    }
    applyPrefs(prefs);
  });

  extAPI.storage.onChanged.addListener(() => {
    getPrefs(DEFAULT_PREFS, applyPrefs);
  });

  /* ═══════════════════════════════════════════════════════════════════
     §6 — MutationObserver & SPA Navigation
  ═══════════════════════════════════════════════════════════════════ */
  const observer = new MutationObserver((mutations) => {
    if (!state.hideShorts) return;
    for (const { addedNodes } of mutations) {
      for (const node of addedNodes) {
        if (node.nodeType !== Node.ELEMENT_NODE) continue;
        if (node.id === "ns-custom-feed" || (node.closest && node.closest("#ns-custom-feed"))) {
          continue;
        }
        for (const sel of SHORTS_DIRECT) {
          try {
            if (node.matches(sel)) markShorts(node);
          } catch (_) {}
        }
        for (const sel of SHORTS_CONTAINERS) {
          try {
            if (node.matches(sel) && !node.hasAttribute("data-ns-shorts") && isShortsEl(node)) {
              markShorts(node);
            }
          } catch (_) {}
        }
        scanShorts(node);
      }
    }
  });

  observer.observe(document.documentElement, { childList: true, subtree: true });

  function onPageReady() {
    if (state.hideShorts) scanShorts(document);
    if (state.prefsLoaded) updateCustomFeed(false);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", onPageReady);
  } else {
    onPageReady();
  }

  window.addEventListener("yt-navigate-finish", () => {
    if (state.prefsLoaded) updateCustomFeed(false);
  });
})();
