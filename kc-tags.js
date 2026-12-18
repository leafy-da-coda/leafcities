/* kc-tags.js - pulls the allowed message HTML tags from Firebase and makes the chat use them.
   Include ONCE, at the very end of <body>, after the last <script>. ES5 only.

   Source of truth:
     https://kobochat-28760-default-rtdb.firebaseio.com/formattingConfig/allowedTags.json
   (that is where the admin panel's Format tab writes). Fetched on load and every 2 minutes;
   the last good copy is remembered in localStorage so tags work instantly on the next page load.

   Why this is more than a fetch: the new interface wraps applyMessageFormatting and blanks
   formattingConfig.allowedTags while it runs, so tags were always ignored, and loadFormattingConfig
   replaces the whole formattingConfig object every few minutes. This script makes allowedTags a
   read-only property that always returns the Firebase list, and re-applies it if the object is
   replaced. Nothing inside the app's integrity-checked regions is edited. */
(function () {
  var FIREBASE_TAGS_URL = "https://kobochat-28760-default-rtdb.firebaseio.com/formattingConfig/allowedTags.json";
  var REFRESH_MS = 120000;
  var LS_KEY = "kc_allowed_tags";

  /* Client-side allow-list. Whatever the database says, only these can ever be switched on, so a
     bad or tampered entry (script, style, img, iframe, form...) can never reach the page. */
  var SAFE = { b: 1, i: 1, u: 1, s: 1, em: 1, strong: 1, mark: 1, small: 1, big: 1, sup: 1, sub: 1, code: 1, center: 1, h1: 1, h2: 1, h3: 1, a: 1, span: 1, font: 1 };

  var tags = {};          /* what the message renderer sees */
  var pinnedObj = null;   /* the formattingConfig object we last pinned */

  function hasOwn(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }

  function clamp(d) {
    var out = {}, k, name;
    if (d && typeof d === "object" && !(d instanceof Array)) {
      for (k in d) {
        if (hasOwn(d, k) && d[k] === true) {
          name = String(k).toLowerCase();
          if (hasOwn(SAFE, name)) { out[name] = true; }
        }
      }
    }
    return out;
  }

  function sig(o) {
    var k, a = [];
    for (k in o) { if (hasOwn(o, k)) { a.push(k); } }
    a.sort();
    return a.join(",");
  }

  function redraw() {
    try { if (typeof bumpRender === "function") { bumpRender(); } } catch (e) {}
    try { if (typeof renderMessagePage === "function") { renderMessagePage(); } } catch (e2) {}
  }

  function remember() { try { window.localStorage.setItem(LS_KEY, JSON.stringify(tags)); } catch (e) {} }

  function setTags(next) {
    var changed = (sig(next) !== sig(tags));
    tags = next;
    remember();
    if (changed) { redraw(); }
  }

  /* make formattingConfig.allowedTags always return `tags`; ignores anyone assigning to it */
  function pin(cfg) {
    if (!cfg || typeof cfg !== "object") { return; }
    try {
      Object.defineProperty(cfg, "allowedTags", {
        get: function () { return tags; },
        set: function () {},
        enumerable: true,
        configurable: true
      });
    } catch (e) {
      try { cfg.allowedTags = tags; } catch (e2) {}
    }
    pinnedObj = cfg;
  }

  function isPinned(cfg) {
    var d;
    if (cfg !== pinnedObj) { return false; }
    try { d = Object.getOwnPropertyDescriptor(cfg, "allowedTags"); return !!(d && d.get); } catch (e) { return false; }
  }

  /* if the app swapped in a brand-new formattingConfig, pin that one too */
  function enforce() {
    var cfg;
    try { cfg = formattingConfig; } catch (e) { return; }
    if (cfg && !isPinned(cfg)) { pin(cfg); redraw(); }
  }

  function fetchTags() {
    var x;
    if (document.hidden) { return; }
    x = new XMLHttpRequest();
    x.onreadystatechange = function () {
      var d;
      if (x.readyState !== 4 || x.status !== 200) { return; }   /* any failure: keep what we have */
      try { d = JSON.parse(x.responseText); } catch (e) { return; }
      setTags(clamp(d));                                         /* null (nothing set) turns all tags off */
    };
    try {
      x.open("GET", FIREBASE_TAGS_URL + "?ts=" + new Date().getTime(), true);
      x.send();
    } catch (e2) {}
  }

  /* start from the last known good list so the very first render already has tags */
  try { tags = clamp(JSON.parse(window.localStorage.getItem(LS_KEY) || "null")); } catch (e3) { tags = {}; }
  try { pin(formattingConfig); } catch (e4) {}

  fetchTags();
  setInterval(fetchTags, REFRESH_MS);
  setInterval(enforce, 2000);

  window.__kcTags = { fetch: fetchTags, enforce: enforce, get: function () { return tags; } };
})();
