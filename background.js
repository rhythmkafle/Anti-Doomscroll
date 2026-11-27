/**
 * background.js — No Shorts v2.2
 *
 * Resets the custom feed when "Remember this" is unchecked and all YouTube
 * tabs have been closed (or on browser startup).
 * Works on Chromium (MV3 service worker) and Firefox (MV2 event page).
 */

"use strict";

const api = typeof browser !== "undefined" ? browser : chrome;

function getPrefs(defaults, cb) {
  try {
    const res = api.storage.local.get(defaults, cb);
    if (res && typeof res.then === "function") res.then(cb).catch(() => {});
  } catch (_) {
    cb(defaults);
  }
}

function queryYouTubeTabs(cb) {
  try {
    const res = api.tabs.query({ url: "*://*.youtube.com/*" }, cb);
    if (res && typeof res.then === "function") res.then(cb).catch(() => {});
  } catch (_) {
    cb([]);
  }
}

function resetFeedIfNotRemembered() {
  getPrefs({ rememberFeed: false, feedFilterEnabled: false }, (prefs) => {
    if (!prefs.rememberFeed && prefs.feedFilterEnabled) {
      api.storage.local.set({ feedFilterEnabled: false, feedKeywords: [] });
    }
  });
}

function checkYouTubeTabsAndReset() {
  queryYouTubeTabs((tabs) => {
    if (!tabs || tabs.length === 0) {
      resetFeedIfNotRemembered();
    }
  });
}

// Reset when the last YouTube tab is closed
api.tabs.onRemoved.addListener(() => {
  checkYouTubeTabsAndReset();
});

// Reset if the last YouTube tab navigates away from youtube.com
api.tabs.onUpdated.addListener((_tabId, changeInfo) => {
  if (changeInfo.url && !/^https?:\/\/([^/]+\.)?youtube\.com(\/|$)/i.test(changeInfo.url)) {
    checkYouTubeTabsAndReset();
  }
});

// Also reset on browser startup if Remember this was not checked
if (api.runtime && api.runtime.onStartup) {
  api.runtime.onStartup.addListener(() => {
    resetFeedIfNotRemembered();
  });
}
