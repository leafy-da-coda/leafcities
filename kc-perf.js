/* kc-perf.js - Kobo performance patch for Kobo Chat. ES5 only.
   Include this file TWICE:
     1) in <head>, right after supabase-shim.js      (stage 1: timers + CSS, must run before the app)
     2) at the very end of <body>, after the last <script>   (stage 2: replaces a few polling functions)
   It changes nothing inside the app's integrity-checked regions. Every step is wrapped so that if
   a name it expects is missing it simply does nothing. */
(function () {
  /* ---- switches ---- */
  var KILL_ANIMATIONS = true;        /* e-ink repaints on every animation frame: /scream flashing, pulses, bar transitions */
  var HOLIDAY_BACKGROUNDS = false;   /* false = no tiled holiday patterns (hats, corners and lights stay) */

  var P = window.__kcPerf;

  /* =================== STAGE 1 (head) =================== */
  if (!P) {
    window.__kcPerf = { s1: true, s2: false };

    /* Slow down background timers. Matches on the function's source text, so it works for both
       named and anonymous callbacks; a timer is only ever made slower, never faster. */
    var RULES = [
      ["function loadModerationConfig", 300000],
      ["function loadAutomationConfig", 300000],
      ["function loadFormattingConfig", 300000],
      ["function checkDeviceBan", 600000],
      ["function checkSiteLock", 600000],
      ["function checkCodeIntegrity", 1800000],
      ["function scanAv", 3000],
      ["function autoRefreshTick", 5000],
      ["function writePresence", 30000],
      ["marathonTick()", 5000],
      ["ovPrev[ids[i]]", 1500],
      ["if (page === 0) { layout(); }", 6000],
      ["loadFriends()", 60000],
      ["pollFriends()", 60000],
      ["pollWhispers()", 10000],
      ["!loaded && !booting", 20000]
    ];
    var realSetInterval = window.setInterval;
    window.setInterval = function (fn, ms) {
      var i, src, rest = Array.prototype.slice.call(arguments, 2);
      try {
        if (typeof fn === "function") {
          src = String(fn);
          for (i = 0; i < RULES.length; i++) {
            if (src.indexOf(RULES[i][0]) >= 0) { if (ms < RULES[i][1]) { ms = RULES[i][1]; } break; }
          }
        }
      } catch (e) {}
      return realSetInterval.apply(window, [fn, ms].concat(rest));
    };

    /* repaint reducers */
    try {
      var css = "";
      if (KILL_ANIMATIONS) {
        css += "*{-webkit-animation:none !important;animation:none !important;-webkit-transition:none !important;transition:none !important;}";
      }
      if (!HOLIDAY_BACKGROUNDS) {
        css += "body.kcHol,body.kcHol #topbar,body.kcHol #bottombar,body.kcHol #lpane,body.kcHol #lfoot,body.kcHol #rhead,body.kcHol #composeBox,body.kcHol #info,body.kcHol #sres,body.kcHol #cmds,body.kcHol #games,body.kcHol #notifPanel,body.kcHol #overlay,body.kcHol #accountGateOverlay{background-image:none !important;}" +
          "html body.kcHol #messages{background-image:none;}";
      }
      if (css) {
        var st = document.createElement("style");
        st.id = "kcPerfCss";
        st.appendChild(document.createTextNode(css));
        document.getElementsByTagName("head")[0].appendChild(st);
      }
    } catch (e2) {}
    return;
  }

  /* =================== STAGE 2 (end of body) =================== */
  if (P.s2) { return; }
  P.s2 = true;

  /* Background poller: the original ran 4 things every 5 seconds. Now:
       message-pause status  every 15 s
       account-security poll every 60 s (it is 1 + N requests)
       game invites/sessions every 10 s while not in a game
       the live game itself  every 5 s (unchanged) */
  try {
    if (typeof window.backgroundTick === "function") {
      var n = 0;
      window.backgroundTick = function backgroundTick() {
        n++;
        if (document.hidden) { return; }
        if (n % 3 === 1 && typeof loadMessageStatus === "function") { loadMessageStatus(); }
        if (n % 12 === 1 && typeof pollAccountSecurityChallenges === "function") { pollAccountSecurityChallenges(); }
        if (typeof activeGameSession !== "undefined" && activeGameSession) {
          if (!activeGameSession.vsAI && typeof refreshActiveGameSession === "function") { refreshActiveGameSession(); }
        } else if (n % 2 === 0) {
          if (typeof pollGameInvites === "function") { pollGameInvites(); }
          if (typeof pollActiveGameSessions === "function") { pollActiveGameSessions(); }
        }
      };
    }
  } catch (e3) {}

  /* Presence: heartbeat every 30 s (was every refresh tick, i.e. 3 s). It now advertises
     refreshMs 30000 so everyone's "online" test (2x that) stays correct. */
  try {
    if (typeof window.writePresence === "function") {
      window.writePresence = function writePresence() {
        var xhr;
        if (typeof myEmail !== "function") { return; }
        xhr = new XMLHttpRequest();
        xhr.open("PUT", DATABASE + "/presence/" + clean(myEmail()) + ".json", true);
        xhr.setRequestHeader("Content-Type", "application/json");
        xhr.send(JSON.stringify({
          name: myUsername(),
          email: myEmail(),
          refreshMs: 30000,
          lastSeen: { ".sv": "timestamp" }
        }));
      };
    }
  } catch (e4) {}

  /* Presence list: at most every 40 s, and the message list is only redrawn when somebody's
     online/offline status actually changed (the original redrew every message each time). */
  try {
    if (typeof window.loadPresence === "function") {
      var lastFetch = 0, lastSig = "";
      var onlineSig = function () {
        var k, out = [], e;
        for (k in presenceMap) {
          if (presenceMap.hasOwnProperty(k)) {
            e = presenceMap[k];
            if (e && isEmailOnline(e.email || k)) { out.push(k); }
          }
        }
        out.sort();
        return out.join(",");
      };
      window.loadPresence = function loadPresence() {
        var t = new Date().getTime(), xhr;
        if (t - lastFetch < 40000) { return; }
        lastFetch = t;
        xhr = new XMLHttpRequest();
        xhr.onreadystatechange = function () {
          var d, sig;
          if (xhr.readyState !== 4 || xhr.status !== 200) { return; }
          d = safeParseJSON(xhr.responseText, {}) || {};
          presenceMap = d;
          sig = onlineSig();
          if (sig !== lastSig) { lastSig = sig; renderMessagePage(); }
        };
        xhr.open("GET", DATABASE + "/presence.json?ts=" + t, true);
        xhr.send();
      };
    }
  } catch (e5) {}
})();
