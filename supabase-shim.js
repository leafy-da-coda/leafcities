/* supabase-shim.js
   Lets the Kobo Chat page keep its Firebase-style calls (GET/PUT/PATCH/POST/DELETE on
   DATABASE + "/path.json") while the data actually lives in Supabase (see supabase_setup.sql).
   Load this BEFORE everything else (first thing in <head>). ES5 only.
   Requests to any other host (ipify, LLM7, fonts, the page itself...) pass straight through. */
(function () {
  var SB_URL = "https://resewcsxtppdriefjfsb.supabase.co";
  var SB_KEY = "sb_publishable_jm47OE9Ccsg1qHVuMjHrxA_h-qDaZq8";   /* Project Settings > API: anon / publishable key */

  var NativeXHR = window.XMLHttpRequest;
  var SV = "__SV_TS__";
  var PUSH = "-0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ_abcdefghijklmnopqrstuvwxyz";

  if (SB_KEY.indexOf("PASTE_") === 0) {
    try { console.error("[supabase-shim] Set SB_KEY to your Supabase anon key."); } catch (e) {}
  }

  function hasOwn(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }
  function join(a, b) { return a ? a + "/" + b : b; }
  function isSv(v) { return v && typeof v === "object" && !(v instanceof Array) && v[".sv"] === "timestamp"; }

  /* ---------- tree <-> rows ---------- */
  function flatten(path, v, out) {
    var k;
    if (v === null || v === undefined) { return; }
    if (typeof v === "object") {
      if (isSv(v)) { out.push({ path: path, value: SV }); return; }
      for (k in v) { if (hasOwn(v, k)) { flatten(join(path, k), v[k], out); } }
      return;
    }
    out.push({ path: path, value: v });
  }

  function arrayify(node) {
    var keys = [], k, i, n, max = -1, numeric = true, arr;
    if (node === null || typeof node !== "object") { return node; }
    for (k in node) { if (hasOwn(node, k)) { keys.push(k); node[k] = arrayify(node[k]); } }
    if (!keys.length) { return node; }
    for (i = 0; i < keys.length; i++) {
      n = parseInt(keys[i], 10);
      if (isNaN(n) || String(n) !== keys[i] || n < 0) { numeric = false; break; }
      if (n > max) { max = n; }
    }
    if (numeric && keys.length * 2 >= max + 1) {   /* same "mostly dense" rule Firebase uses */
      arr = [];
      for (i = 0; i <= max; i++) { arr.push(hasOwn(node, String(i)) ? node[String(i)] : null); }
      return arr;
    }
    return node;
  }

  function build(rows, prefix) {
    var root = {}, found = false, i, j, r, rel, parts, node, p;
    for (i = 0; i < rows.length; i++) {
      r = rows[i];
      rel = prefix ? r.path.substring(prefix.length) : r.path;
      if (prefix && rel === "") { return r.value; }          /* the path itself is a leaf */
      if (prefix) { rel = rel.substring(1); }
      parts = rel.split("/"); node = root;
      for (j = 0; j < parts.length - 1; j++) {
        p = parts[j];
        if (!hasOwn(node, p) || node[p] === null || typeof node[p] !== "object") { node[p] = {}; }
        node = node[p];
      }
      node[parts[parts.length - 1]] = r.value; found = true;
    }
    return found ? arrayify(root) : null;
  }

  /* chronological push ids, like Firebase's POST */
  var lastT = 0, lastRand = [];
  function pushId() {
    var t = new Date().getTime(), dup = (t === lastT), ts = [], i, id;
    lastT = t;
    for (i = 7; i >= 0; i--) { ts[i] = PUSH.charAt(t % 64); t = Math.floor(t / 64); }
    id = ts.join("");
    if (!dup) { for (i = 0; i < 12; i++) { lastRand[i] = Math.floor(Math.random() * 64); } }
    else {
      for (i = 11; i >= 0 && lastRand[i] === 63; i--) { lastRand[i] = 0; }
      if (i >= 0) { lastRand[i]++; }
    }
    for (i = 0; i < 12; i++) { id += PUSH.charAt(lastRand[i]); }
    return id;
  }

  /* ---------- Supabase RPC call (uses the real XHR, never the fake one) ---------- */
  var cachedSessionToken = "";
  var sessionTokenUntil = 0;
  var sessionFetchBusy = false;
  var sessionWaiters = [];

  function getSessionToken(timeout, cb) {
    if (cachedSessionToken && Date.now() < sessionTokenUntil) { cb(200, cachedSessionToken); return; }
    sessionWaiters.push(cb);
    if (sessionFetchBusy) return;
    sessionFetchBusy = true;
    var email = "", username = "", passHash = "";
    try {
      email = localStorage.getItem("chattyEmail") || "";
      username = localStorage.getItem("chattyUsername") || "";
      passHash = localStorage.getItem("chattyPassHash") || "";
    } catch (e) {}
    if (!email || !passHash) { finish(401, ""); return; }
    var x = new NativeXHR();
    function finish(status, token) {
      sessionFetchBusy = false;
      if (status >= 200 && status < 300 && token) {
        cachedSessionToken = token;
        sessionTokenUntil = Date.now() + 12 * 60 * 1000;
      }
      var q = sessionWaiters.slice(0); sessionWaiters = [];
      for (var i = 0; i < q.length; i++) { try { q[i](status, token || ""); } catch (e2) {} }
    }
    x.open("POST", "/api/kc/auth", true);
    x.setRequestHeader("Content-Type", "application/json");
    x.timeout = timeout || 15000;
    x.onreadystatechange = function () {
      if (x.readyState !== 4) return;
      var data = null; try { data = JSON.parse(x.responseText || "{}"); } catch (e3) {}
      finish(x.status, data && data.ok ? data.sessionToken : "");
    };
    x.onerror = function () { finish(0, ""); };
    x.ontimeout = function () { finish(0, ""); };
    x.send(JSON.stringify({ action: "session", email: email, username: username, passHash: passHash }));
  }

  function rpc(name, args, timeout, cb) {
    var done = false;
    function fin(s, t, k) { if (done) return; done = true; cb(s, t, k); }
    getSessionToken(timeout, function (ss, token) {
      if (ss < 200 || ss >= 300 || !token) {
        fin(ss || 401, JSON.stringify({ error: "Sign-in required; please sign in again" }), "error");
        return;
      }
      var x = new NativeXHR();
      x.open("POST", "/api/kc/db", true);
      x.setRequestHeader("Content-Type", "application/json");
      x.setRequestHeader("Authorization", "Bearer " + token);
      try { x.timeout = timeout || 15000; } catch (e) {}
      x.ontimeout = function () { fin(0, "", "timeout"); };
      x.onerror = function () { fin(0, "", "error"); };
      x.onreadystatechange = function () {
        if (x.readyState === 4) fin(x.status, x.responseText || "", "");
      };
      x.send(JSON.stringify({ rpc: name, args: args }));
    });
  }

  /* ---------- one Firebase-style request -> Supabase ---------- */
  function dbRequest(method, url, bodyStr, timeout, cb) {
    var rest = url.substring(SB_URL.length + 1), qi = rest.indexOf("?"),
      p = qi < 0 ? rest : rest.substring(0, qi), qs = qi < 0 ? "" : rest.substring(qi + 1),
      q = {}, parts, i, kv, obj = null, rows = [], dels = [], k, c, id, pathOk;

    try { p = decodeURIComponent(p); } catch (e0) {}
    p = p.replace(/\.json$/, "").replace(/^\/+|\/+$/g, "");
    parts = qs ? qs.split("&") : [];
    for (i = 0; i < parts.length; i++) {
      kv = parts[i].split("=");
      try { q[decodeURIComponent(kv[0])] = decodeURIComponent(kv.slice(1).join("=")); } catch (e1) { q[kv[0]] = kv.slice(1).join("="); }
    }

    if (method === "GET") {
      var useQuery = q.limitToLast && q.orderBy === '"$key"';
      var onRows = function (s, t, kind) {
        var tree, shallow, key;
        if (s < 200 || s >= 300) { cb(s, t, kind); return; }
        try { tree = build(JSON.parse(t), p); } catch (e2) { cb(500, '{"error":"bad response"}', ""); return; }
        if (q.shallow === "true" && tree && typeof tree === "object") {
          shallow = {};
          for (key in tree) { if (hasOwn(tree, key)) { shallow[key] = true; } }
          tree = shallow;
        }
        cb(200, JSON.stringify(tree), "");
      };
      if (useQuery) {
        rpc("rtdb_query", { p_path: p, p_limit: parseInt(q.limitToLast, 10) || 30, p_end: q.endAt ? q.endAt.replace(/^"|"$/g, "") : null }, timeout, onRows);
      } else {
        rpc("rtdb_get", { p_path: p }, timeout, onRows);
      }
      return;
    }

    if (!p) { cb(400, '{"error":"refusing to write at the database root"}', ""); return; }

    if (method !== "DELETE" && bodyStr !== null && bodyStr !== undefined && bodyStr !== "") {
      try { obj = JSON.parse(bodyStr); } catch (e3) { cb(400, '{"error":"bad json"}', ""); return; }
    }

    if (method === "PUT") { dels.push(p); flatten(p, obj, rows); }
    else if (method === "PATCH") {
      if (obj && typeof obj === "object") {
        for (k in obj) { if (hasOwn(obj, k)) { c = join(p, k); dels.push(c); flatten(c, obj[k], rows); } }
      }
    }
    else if (method === "POST") { id = pushId(); flatten(join(p, id), obj, rows); }
    else if (method === "DELETE") { dels.push(p); }

    rpc("rtdb_write", { p_deletes: dels, p_rows: rows }, timeout, function (s, t, kind) {
      if (s < 200 || s >= 300) { cb(s, t, kind); return; }
      if (method === "PUT") { cb(200, isSv(obj) ? String(t) : (bodyStr || "null"), ""); }
      else if (method === "PATCH") { cb(200, bodyStr || "null", ""); }
      else if (method === "POST") { cb(200, '{"name":"' + id + '"}', ""); }
      else { cb(200, "null", ""); }
    });
  }

  /* ---------- chat database selector ----------
     The selector is read only on /kc. All other pages (especially /panel) stay on Supabase. */
  var FB_URL = "https://kobochat-28760-default-rtdb.firebaseio.com";
  var CHAT_DB_KEY = "leafsong_chat_db_mode";

  function isChatPage() {
    var path = "";
    try { path = String(window.location.pathname || "").toLowerCase(); } catch (e) {}
    return /^\/kc(?:\/|$)/.test(path);
  }

  /* The shared mode is fetched from Supabase and refreshed while /kc is open. */
  var currentChatMode = "supabase";

  function selectedMode() {
    return isChatPage() ? currentChatMode : "supabase";
  }

  function refreshSharedChatMode() {
    if (!isChatPage()) { return; }
    /* Read the control setting directly from Supabase, never through the router. */
    dbRequest("GET", SB_URL + "/adminSettings/chatDatabaseMode.json?ts=" + new Date().getTime(), undefined, 10000, function (status, responseText) {
      var data, mode;
      if (status < 200 || status >= 300) { return; }
      try { data = JSON.parse(responseText); } catch (e) { return; }
      mode = data && data.mode;
      if (mode === "supabase" || mode === "firebase" || mode === "both") {
        currentChatMode = mode;
      }
    });
  }

  function firebaseUrl(url) {
    var target = String(url || "").replace(SB_URL, FB_URL), qi, path, qs, bits = [], i, kv, key;
    qi = target.indexOf("?");
    if (qi < 0) { return target; }
    path = target.substring(0, qi);
    qs = target.substring(qi + 1).split("&");
    for (i = 0; i < qs.length; i++) {
      if (!qs[i]) { continue; }
      kv = qs[i].split("=");
      try { key = decodeURIComponent(kv[0].replace(/\+/g, " ")); } catch (e) { key = kv[0]; }
      /* The app adds this cache-buster for the Supabase shim; Firebase rejects unknown query parameters. */
      if (key !== "ts") { bits.push(qs[i]); }
    }
    return path + (bits.length ? "?" + bits.join("&") : "");
  }

  function firebaseRequest(method, url, bodyStr, timeout, cb) {
    var x = new NativeXHR(), done = false;
    function finish(status, responseText, kind) {
      if (done) { return; }
      done = true;
      cb(status, responseText || "", kind || "");
    }
    try {
      x.open(method, firebaseUrl(url), true);
      if (method !== "GET" && method !== "DELETE") { x.setRequestHeader("Content-Type", "application/json"); }
      try { x.timeout = timeout || 15000; } catch (e0) {}
      x.onreadystatechange = function () {
        if (x.readyState === 4) { finish(x.status, x.responseText, x.status === 0 ? "error" : ""); }
      };
      x.onerror = function () { finish(0, "", "error"); };
      x.ontimeout = function () { finish(0, "", "timeout"); };
      x.onabort = function () { finish(0, "", "abort"); };
      x.send(bodyStr === undefined ? null : bodyStr);
    } catch (err) {
      finish(0, String(err && err.message || err), "error");
    }
  }

  function mergeTrees(preferred, fallback) {
    var out, k, a, b;
    if (preferred === null || preferred === undefined) { return fallback; }
    if (fallback === null || fallback === undefined) { return preferred; }
    if (typeof preferred !== "object" || typeof fallback !== "object") { return preferred; }
    if ((preferred instanceof Array) !== (fallback instanceof Array)) { return preferred; }
    out = fallback instanceof Array ? fallback.slice(0) : {};
    for (k in fallback) { if (hasOwn(fallback, k)) { out[k] = fallback[k]; } }
    for (k in preferred) {
      if (hasOwn(preferred, k)) {
        a = preferred[k]; b = hasOwn(fallback, k) ? fallback[k] : undefined;
        out[k] = (a && b && typeof a === "object" && typeof b === "object") ? mergeTrees(a, b) : a;
      }
    }
    return out;
  }

  function withPushId(url, id) {
    var qi = String(url).indexOf("?"), base = qi < 0 ? String(url) : String(url).substring(0, qi), suffix = qi < 0 ? "" : String(url).substring(qi), at = base.lastIndexOf(".json");
    if (at < 0) { return base.replace(/\/$/, "") + "/" + id + suffix; }
    return base.substring(0, at).replace(/\/$/, "") + "/" + id + base.substring(at) + suffix;
  }

  function dualRead(url, timeout, cb) {
    var supa = null, fire = null, done = 0, ss = 0, fs = 0, st = "", ft = "";
    function finishOne(which, status, responseText) {
      if (which === "s") { ss = status; st = responseText; }
      else { fs = status; ft = responseText; }
      done++;
      if (done !== 2) { return; }
      var sok = ss >= 200 && ss < 300, fok = fs >= 200 && fs < 300, sd, fd, merged;
      if (!sok && !fok) { cb(ss || fs || 503, st || ft || '{"error":"both database reads failed"}', "error"); return; }
      if (sok && fok) {
        try { sd = JSON.parse(st); fd = JSON.parse(ft); merged = mergeTrees(sd, fd); cb(200, JSON.stringify(merged), ""); }
        catch (e) { cb(500, '{"error":"could not merge database results"}', ""); }
      } else {
        /* Keep chat usable when one backend is temporarily unavailable. */
        if (window.console && console.warn) { console.warn("[leafsong] Both mode: one database read failed", { supabase: ss, firebase: fs }); }
        cb(sok ? ss : fs, sok ? st : ft, "");
      }
    }
    dbRequest("GET", url, undefined, timeout, function (s, t) { finishOne("s", s, t); });
    firebaseRequest("GET", url, undefined, timeout, function (s, t) { finishOne("f", s, t); });
  }

  function dualWrite(method, url, bodyStr, timeout, cb) {
    var id = method === "POST" ? pushId() : null;
    var target = id ? withPushId(url, id) : url;
    var actualMethod = id ? "PUT" : method;
    var done = 0, ss = 0, fs = 0, st = "", ft = "";
    function finishOne(which, status, responseText) {
      if (which === "s") { ss = status; st = responseText; }
      else { fs = status; ft = responseText; }
      done++;
      if (done !== 2) { return; }
      if (ss >= 200 && ss < 300 && fs >= 200 && fs < 300) {
        cb(200, id ? '{"name":"' + id + '"}' : (st || ft || "null"), "");
      } else {
        if (window.console && console.warn) { console.warn("[leafsong] Both mode: partial database write", { supabase: ss, firebase: fs }); }
        cb(503, JSON.stringify({ error: "dual_write_partial", supabase_status: ss, firebase_status: fs }), "error");
      }
    }
    dbRequest(actualMethod, target, bodyStr, timeout, function (s, t) { finishOne("s", s, t); });
    firebaseRequest(actualMethod, target, bodyStr, timeout, function (s, t) { finishOne("f", s, t); });
  }

  function routedDbRequest(method, url, bodyStr, timeout, cb) {
    var mode = selectedMode();
    if (mode === "firebase") { firebaseRequest(method, url, bodyStr, timeout, cb); }
    else if (mode === "both") {
      if (method === "GET") { dualRead(url, timeout, cb); }
      else { dualWrite(method, url, bodyStr, timeout, cb); }
    }
    else { dbRequest(method, url, bodyStr, timeout, cb); }
  }

  /* ---------- drop-in XMLHttpRequest ---------- */
  function isDbUrl(u) {
    u = String(u || "");
    return u.indexOf(SB_URL + "/") === 0 && u.indexOf(SB_URL + "/rest/v1") !== 0 && u.indexOf(SB_URL + "/auth/") !== 0;
  }

  function FakeXHR() {
    this.readyState = 0; this.status = 0; this.statusText = ""; this.responseText = ""; this.response = "";
    this.timeout = 0; this.responseType = ""; this.withCredentials = false;
    this.onreadystatechange = null; this.onload = null; this.onerror = null; this.ontimeout = null; this.onabort = null;
    this._l = {}; this._n = null; this._db = false; this._method = "GET"; this._url = ""; this._aborted = false;
  }
  FakeXHR.UNSENT = 0; FakeXHR.OPENED = 1; FakeXHR.HEADERS_RECEIVED = 2; FakeXHR.LOADING = 3; FakeXHR.DONE = 4;

  FakeXHR.prototype._fire = function (type) {
    var self = this, h = this["on" + type], ls = this._l[type], i, ev = { type: type, target: this, currentTarget: this };
    function run(fn) { try { fn.call(self, ev); } catch (err) { setTimeout(function () { throw err; }, 0); } }
    if (typeof h === "function") { run(h); }
    if (ls) { for (i = 0; i < ls.length; i++) { run(ls[i]); } }
  };
  FakeXHR.prototype.addEventListener = function (type, fn) { (this._l[type] = this._l[type] || []).push(fn); };
  FakeXHR.prototype.removeEventListener = function (type, fn) {
    var ls = this._l[type], i;
    if (!ls) { return; }
    for (i = 0; i < ls.length; i++) { if (ls[i] === fn) { ls.splice(i, 1); break; } }
  };

  FakeXHR.prototype.open = function (method, url, async, user, pass) {
    var self = this, n;
    this._method = String(method || "GET").toUpperCase(); this._url = String(url || ""); this._db = isDbUrl(this._url);
    if (this._db) { this.readyState = 1; return; }
    n = this._n = new NativeXHR();
    n.onreadystatechange = function () {
      self.readyState = n.readyState;
      try { self.status = n.status; self.statusText = n.statusText; } catch (e) {}
      if (n.readyState === 4) { try { self.responseText = n.responseText; self.response = n.response; } catch (e2) {} }
      self._fire("readystatechange");
    };
    n.onload = function () { self._fire("load"); };
    n.onerror = function () { self._fire("error"); };
    n.ontimeout = function () { self._fire("timeout"); };
    n.onabort = function () { self._fire("abort"); };
    if (arguments.length >= 5) { n.open(method, url, async !== false, user, pass); }
    else { n.open(method, url, async !== false); }
    this.readyState = n.readyState;
  };
  FakeXHR.prototype.setRequestHeader = function (k, v) { if (this._n) { this._n.setRequestHeader(k, v); } };
  FakeXHR.prototype.getResponseHeader = function (k) { return this._n ? this._n.getResponseHeader(k) : null; };
  FakeXHR.prototype.getAllResponseHeaders = function () { return this._n ? this._n.getAllResponseHeaders() : ""; };
  FakeXHR.prototype.overrideMimeType = function (m) { if (this._n && this._n.overrideMimeType) { this._n.overrideMimeType(m); } };
  FakeXHR.prototype.abort = function () { this._aborted = true; if (this._n) { this._n.abort(); } };

  FakeXHR.prototype.send = function (body) {
    var self = this;
    if (!this._db) {
      try { if (this.timeout) { this._n.timeout = this.timeout; } } catch (e) {}
      try { if (this.responseType) { this._n.responseType = this.responseType; } } catch (e2) {}
      try { this._n.withCredentials = this.withCredentials; } catch (e3) {}
      this._n.send(body === undefined ? null : body);
      return;
    }
    routedDbRequest(this._method, this._url, body, this.timeout, function (status, text, kind) {
      if (self._aborted) { return; }
      self.status = status; self.statusText = status === 200 ? "OK" : "";
      self.responseText = text || ""; self.response = self.responseText;
      self.readyState = 4;
      self._fire("readystatechange");
      if (status === 0) { self._fire(kind === "timeout" ? "timeout" : "error"); }
      else { self._fire("load"); }
    });
  };

  /* Check the shared setting immediately and then every 15 seconds. New chat
     database requests use the latest mode without requiring a page reload. */
  /* Database traffic is always routed through the authenticated Pages bridge.
     No Firebase or dual-write path is called from this shim. */

  window.XMLHttpRequest = FakeXHR;
  window.__sbShim = { flatten: flatten, build: build, pushId: pushId, selectedMode: function(){return "supabase-proxy";} };
})();
