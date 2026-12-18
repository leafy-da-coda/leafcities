/* supabase-shim.js
   Lets the Kobo Chat page keep its Firebase-style calls (GET/PUT/PATCH/POST/DELETE on
   DATABASE + "/path.json") while the data actually lives in Supabase (see supabase_setup.sql).
   Load this BEFORE everything else (first thing in <head>). ES5 only.
   Requests to any other host (ipify, LLM7, fonts, the page itself...) pass straight through. */
(function () {
  var SB_URL = "https://resewcsxtppdriefjfsb.supabase.co";
  var SB_KEY = "PASTE_YOUR_SUPABASE_ANON_KEY_HERE";   /* Project Settings > API: anon / publishable key */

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
  function rpc(name, args, timeout, cb) {
    var x = new NativeXHR(), done = false, timedOut = false;
    function fin(s, t, k) { if (done) { return; } done = true; cb(s, t, k); }
    x.open("POST", SB_URL + "/rest/v1/rpc/" + name, true);
    x.setRequestHeader("Content-Type", "application/json");
    x.setRequestHeader("apikey", SB_KEY);
    if (/^eyJ/.test(SB_KEY)) { x.setRequestHeader("Authorization", "Bearer " + SB_KEY); }
    try { x.timeout = timeout || 15000; } catch (e) {}
    x.ontimeout = function () { timedOut = true; fin(0, "", "timeout"); };
    x.onerror = function () { fin(0, "", timedOut ? "timeout" : "error"); };
    x.onreadystatechange = function () {
      if (x.readyState !== 4) { return; }
      if (x.status === 0) { setTimeout(function () { fin(0, "", timedOut ? "timeout" : "error"); }, 0); }
      else { fin(x.status, x.responseText, ""); }
    };
    x.send(JSON.stringify(args));
  }

  /* ---------- load reduction: cache, de-duplicate, cheap "anything new?" probe ---------- */
  var CACHE_TTL = {
    "presence": 30000, "gameSessions": 8000, "chatinfo": 15000, "upgrades/users": 60000,
    "systemStatus/messagesPaused": 10000, "users": 60000, "imposterFlags": 60000, "alerts/everyone": 30000
  };
  var cache = {}, inflight = {}, chatCache = {}, writeGen = 0, useFast = true;
  function nowMs() { return new Date().getTime(); }
  function related(a, b) { return a === b || a.indexOf(b + "/") === 0 || b.indexOf(a + "/") === 0; }
  function invalidate(p) {
    var k;
    writeGen++;
    for (k in cache) { if (hasOwn(cache, k) && related(cache[k].path, p)) { delete cache[k]; } }
    for (k in chatCache) { if (hasOwn(chatCache, k) && related(k, p)) { delete chatCache[k]; } }
    inflight = {};
  }
  function cacheKey(p, q) {
    var k, keys = [], i, s = p + "?";
    for (k in q) { if (hasOwn(q, k) && k !== "ts") { keys.push(k); } }
    keys.sort();
    for (i = 0; i < keys.length; i++) { s += keys[i] + "=" + q[keys[i]] + "&"; }
    return s;
  }
  function newestKey(rows, p) {
    var i, rel, k, max = "";
    for (i = 0; i < rows.length; i++) {
      rel = rows[i].path.substring(p.length + 1); k = rel.split("/")[0];
      if (k > max) { max = k; }
    }
    return max;
  }
  /* newest-N children: tries the fast SQL function first, falls back to the original if it is missing or errors */
  function queryRpc(p, lim, end, timeout, cb) {
    var args = { p_path: p, p_limit: lim, p_end: end };
    if (useFast) {
      rpc("rtdb_query_fast", args, timeout, function (s, t, kind) {
        if (s >= 400) { useFast = false; rpc("rtdb_query", args, timeout, cb); }
        else { cb(s, t, kind); }
      });
    } else { rpc("rtdb_query", args, timeout, cb); }
  }
  function onRows(p, q, cb) {
    return function (s, t, kind) {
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
  }
  /* page-0 poll of a chat: ask for just the newest message first; only download the full page when it changed */
  function pollChat(p, lim, timeout, q, cb) {
    var cc = chatCache[p], gen = writeGen;
    queryRpc(p, 1, null, timeout, function (s, t, kind) {
      var rows = null, nk = "";
      if (s < 200 || s >= 300) { cb(s, t, kind); return; }
      try { rows = JSON.parse(t); nk = newestKey(rows, p); } catch (e) { rows = null; }
      if (rows && cc && cc.lim === lim && cc.newest === nk && nowMs() - cc.t < 30000) { cb(200, cc.text, ""); return; }
      queryRpc(p, lim, null, timeout, onRows(p, q, function (s2, t2, k2) {
        if (s2 === 200 && rows && gen === writeGen) { chatCache[p] = { t: nowMs(), newest: nk, text: t2, lim: lim }; }
        cb(s2, t2, k2);
      }));
    });
  }
  function fetchGet(p, q, timeout, cb) {
    var useQuery = q.limitToLast && q.orderBy === '"$key"', lim = parseInt(q.limitToLast, 10) || 30,
      endAt = q.endAt ? q.endAt.replace(/^"|"$/g, "") : null;
    if (!useQuery) { rpc("rtdb_get", { p_path: p }, timeout, onRows(p, q, cb)); return; }
    if (!endAt && lim > 1) { pollChat(p, lim, timeout, q, cb); return; }
    queryRpc(p, lim, endAt, timeout, onRows(p, q, cb));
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
      var ckey = cacheKey(p, q), ttl = 0, ent, waiting, gen = writeGen;
      if (q.limitToLast === "1" && p.indexOf("messages/") === 0) { ttl = 90000; }
      else if (ckey === p + "?" && CACHE_TTL[p]) { ttl = CACHE_TTL[p]; }
      ent = cache[ckey];
      if (ttl && ent && nowMs() - ent.t < ttl) { cb(200, ent.text, ""); return; }
      if (inflight[ckey]) { inflight[ckey].push(cb); return; }
      waiting = inflight[ckey] = [cb];
      fetchGet(p, q, timeout, function (s, t, kind) {
        var i;
        if (inflight[ckey] === waiting) { delete inflight[ckey]; }
        if (ttl && s === 200 && gen === writeGen) { cache[ckey] = { t: nowMs(), text: t, path: p }; }
        for (i = 0; i < waiting.length; i++) { waiting[i](s, t, kind); }
      });
      return;
    }

    if (!p) { cb(400, '{"error":"refusing to write at the database root"}', ""); return; }
    invalidate(p);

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
    dbRequest(this._method, this._url, body, this.timeout, function (status, text, kind) {
      if (self._aborted) { return; }
      self.status = status; self.statusText = status === 200 ? "OK" : "";
      self.responseText = text || ""; self.response = self.responseText;
      self.readyState = 4;
      self._fire("readystatechange");
      if (status === 0) { self._fire(kind === "timeout" ? "timeout" : "error"); }
      else { self._fire("load"); }
    });
  };

  window.XMLHttpRequest = FakeXHR;
  window.__sbShim = { flatten: flatten, build: build, pushId: pushId, dbRequest: dbRequest, _state: function () { return { cache: cache, chatCache: chatCache, useFast: useFast }; } };
})();
