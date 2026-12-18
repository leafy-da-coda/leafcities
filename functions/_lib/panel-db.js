const PUSH_CHARS = "-0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ_abcdefghijklmnopqrstuvwxyz";
let firebaseTokenCache = null;

function hasOwn(object, key) { return Object.prototype.hasOwnProperty.call(object, key); }
function joinPath(a, b) { return a ? a + "/" + b : b; }
function isServerTimestamp(value) {
  return value && typeof value === "object" && !Array.isArray(value) && value[".sv"] === "timestamp";
}

function flatten(path, value, out) {
  if (value === null || value === undefined) return;
  if (typeof value === "object") {
    if (isServerTimestamp(value)) { out.push({ path, value: "__SV_TS__" }); return; }
    for (const key of Object.keys(value)) flatten(joinPath(path, key), value[key], out);
    return;
  }
  out.push({ path, value });
}

function arrayify(node) {
  if (node === null || typeof node !== "object") return node;
  const keys = Object.keys(node);
  if (!keys.length) return node;
  let max = -1;
  for (const key of keys) {
    if (!/^(0|[1-9]\d*)$/.test(key)) return node;
    max = Math.max(max, Number(key));
  }
  if (keys.length * 2 < max + 1 || max > 50000) return node;
  const result = [];
  for (let i = 0; i <= max; i++) result.push(hasOwn(node, String(i)) ? node[String(i)] : null);
  return result;
}

function buildTree(rows, prefix) {
  if (!Array.isArray(rows)) throw new Error("Unexpected Supabase RPC response format.");
  const root = {};
  let found = false;
  for (const row of rows) {
    if (!row || typeof row.path !== "string") continue;
    let relative = prefix ? row.path.substring(prefix.length) : row.path;
    if (prefix && relative === "") return row.value;
    if (prefix) relative = relative.substring(1);
    const parts = relative.split("/");
    let node = root;
    for (let i = 0; i < parts.length - 1; i++) {
      const part = parts[i];
      if (!hasOwn(node, part) || node[part] === null || typeof node[part] !== "object") node[part] = {};
      node = node[part];
    }
    node[parts[parts.length - 1]] = row.value;
    found = true;
  }
  return found ? arrayify(root) : null;
}

function parsePath(input) {
  if (typeof input !== "string" || input.length > 1800) throw new Error("Invalid database path.");
  const url = new URL(input, "https://panel.invalid");
  if (url.origin !== "https://panel.invalid") throw new Error("Invalid database path.");
  let path;
  try { path = decodeURIComponent(url.pathname).replace(/^\/+|\/+$/g, "").replace(/\.json$/i, ""); }
  catch { throw new Error("Invalid database path encoding."); }
  if (!path || path.split("/").some(part => !part || part === "." || part === ".." || !/^[A-Za-z0-9_@:+-]{1,180}$/.test(part))) {
    throw new Error("Invalid database path.");
  }
  const root = path.split("/")[0];
  const allowed = new Set([
    "adminSettings", "alerts", "bannedDevices", "bannedEmails", "bannedIPs", "bannedUsernames",
    "chatinfo", "featureBans", "formattingConfig", "imposterFlags", "ipLinks",
    "messageRateLimitsConfig", "messages", "moderationConfig", "panelAccess", "presence",
    "recoveryRequests", "systemStatus", "users", "words"
  ]);
  if (!allowed.has(root)) throw new Error("This panel is not allowed to access that database path.");
  const params = Object.fromEntries(url.searchParams.entries());
  const allowedQuery = new Set(["ts", "orderBy", "limitToLast", "endAt", "shallow"]);
  for (const key of Object.keys(params)) if (!allowedQuery.has(key)) throw new Error("Unsupported database query option.");
  return { path, query: params, original: url.pathname.replace(/^\/+/, "") + url.search };
}

async function supabaseRpc(env, name, args) {
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) throw new Error("Supabase server credentials are not configured.");
  const base = String(env.SUPABASE_URL).replace(/\/+$/, "");
  const response = await fetch(`${base}/rest/v1/rpc/${name}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      apikey: env.SUPABASE_SERVICE_ROLE_KEY,
      Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`
    },
    body: JSON.stringify(args)
  });
  const text = await response.text();
  if (!response.ok) {
    const error = new Error(`Supabase RPC ${name} failed (${response.status}).`);
    error.status = response.status;
    error.details = text.slice(0, 500);
    throw error;
  }
  return text;
}

async function supabaseRead(env, parsed) {
  const q = parsed.query;
  const useQuery = q.limitToLast && q.orderBy === '"$key"';
  const raw = useQuery
    ? await supabaseRpc(env, "rtdb_query", {
        p_path: parsed.path,
        p_limit: Math.max(1, Math.min(1000, parseInt(q.limitToLast, 10) || 30)),
        p_end: q.endAt ? String(q.endAt).replace(/^"|"$/g, "") : null
      })
    : await supabaseRpc(env, "rtdb_get", { p_path: parsed.path });
  const rows = raw ? JSON.parse(raw) : [];
  let tree = buildTree(rows, parsed.path);
  if (q.shallow === "true" && tree && typeof tree === "object") {
    const shallow = {};
    for (const key of Object.keys(tree)) shallow[key] = true;
    tree = shallow;
  }
  return tree;
}

async function supabaseWrite(env, method, parsed, body) {
  if (!parsed.path) throw new Error("Refusing to write at database root.");
  const deletes = [];
  const rows = [];
  if (method === "PUT") {
    deletes.push(parsed.path);
    flatten(parsed.path, body, rows);
  } else if (method === "PATCH") {
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("PATCH body must be an object.");
    for (const key of Object.keys(body)) {
      const child = joinPath(parsed.path, key);
      deletes.push(child);
      flatten(child, body[key], rows);
    }
  } else if (method === "DELETE") {
    deletes.push(parsed.path);
  } else {
    throw new Error("Unsupported write method.");
  }
  const response = await supabaseRpc(env, "rtdb_write", { p_deletes: deletes, p_rows: rows });
  if (method === "PUT") return isServerTimestamp(body) ? String(response) : (body === undefined ? null : body);
  if (method === "PATCH") return body;
  return null;
}

function base64url(input) {
  const bytes = input instanceof Uint8Array ? input : new TextEncoder().encode(String(input));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function pemToArrayBuffer(pem) {
  const clean = String(pem).replace(/-----BEGIN PRIVATE KEY-----/g, "").replace(/-----END PRIVATE KEY-----/g, "").replace(/\s+/g, "");
  const binary = atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

async function getFirebaseAccessToken(env) {
  if (firebaseTokenCache && firebaseTokenCache.expiresAt > Date.now() + 60000) return firebaseTokenCache.token;
  if (!env.FIREBASE_SERVICE_ACCOUNT) throw new Error("Firebase service-account secret is not configured.");
  let account;
  try { account = JSON.parse(env.FIREBASE_SERVICE_ACCOUNT); }
  catch { throw new Error("FIREBASE_SERVICE_ACCOUNT must contain valid service-account JSON."); }
  if (!account.client_email || !account.private_key) throw new Error("Firebase service account is missing client_email or private_key.");

  const now = Math.floor(Date.now() / 1000);
  const header = base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claim = base64url(JSON.stringify({
    iss: account.client_email,
    scope: "https://www.googleapis.com/auth/firebase.database https://www.googleapis.com/auth/userinfo.email",
    aud: "https://oauth2.googleapis.com/token",
    iat: now,
    exp: now + 3600
  }));
  const unsigned = `${header}.${claim}`;
  const key = await crypto.subtle.importKey("pkcs8", pemToArrayBuffer(account.private_key), {
    name: "RSASSA-PKCS1-v1_5", hash: "SHA-256"
  }, false, ["sign"]);
  const signature = new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(unsigned)));
  const assertion = `${unsigned}.${base64url(signature)}`;
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion })
  });
  const data = await response.json();
  if (!response.ok || !data.access_token) throw new Error("Firebase service-account authentication failed.");
  firebaseTokenCache = { token: data.access_token, expiresAt: Date.now() + (Number(data.expires_in) || 3600) * 1000 };
  return data.access_token;
}

function firebaseUrl(env, parsed) {
  if (!env.FIREBASE_DATABASE_URL) throw new Error("Firebase database URL is not configured.");
  const base = String(env.FIREBASE_DATABASE_URL).replace(/\/+$/, "");
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(parsed.query)) if (key !== "ts") query.set(key, value);
  return `${base}/${parsed.path}.json${query.toString() ? `?${query.toString()}` : ""}`;
}

async function firebaseRequest(env, method, parsed, body) {
  const accessToken = await getFirebaseAccessToken(env);
  const response = await fetch(firebaseUrl(env, parsed), {
    method,
    headers: { Authorization: `Bearer ${accessToken}`, ...(method === "GET" || method === "DELETE" ? {} : { "Content-Type": "application/json" }) },
    body: method === "GET" || method === "DELETE" ? undefined : JSON.stringify(body)
  });
  const text = await response.text();
  if (!response.ok) {
    const error = new Error(`Firebase request failed (${response.status}).`);
    error.status = response.status;
    error.details = text.slice(0, 500);
    throw error;
  }
  if (!text) return null;
  try { return JSON.parse(text); } catch { return text; }
}

function mergeTrees(preferred, fallback) {
  if (preferred === null || preferred === undefined) return fallback;
  if (fallback === null || fallback === undefined) return preferred;
  if (typeof preferred !== "object" || typeof fallback !== "object") return preferred;
  if (Array.isArray(preferred) !== Array.isArray(fallback)) return preferred;
  const out = Array.isArray(fallback) ? fallback.slice() : { ...fallback };
  for (const key of Object.keys(preferred)) {
    const a = preferred[key], b = hasOwn(fallback, key) ? fallback[key] : undefined;
    out[key] = a && b && typeof a === "object" && typeof b === "object" ? mergeTrees(a, b) : a;
  }
  return out;
}

function makePushId() {
  const now = Date.now();
  let value = now;
  const timeChars = new Array(8);
  for (let i = 7; i >= 0; i--) { timeChars[i] = PUSH_CHARS.charAt(value % 64); value = Math.floor(value / 64); }
  const random = new Uint8Array(12);
  crypto.getRandomValues(random);
  return timeChars.join("") + Array.from(random, n => PUSH_CHARS.charAt(n & 63)).join("");
}

export async function handlePanelDatabaseRequest(env, method, rawPath, body) {
  method = String(method || "GET").toUpperCase();
  if (!["GET", "PUT", "PATCH", "POST", "DELETE"].includes(method)) throw Object.assign(new Error("Unsupported method."), { status: 405 });
  const parsed = parsePath(rawPath);

  if (method === "GET") {
    const results = await Promise.allSettled([
      supabaseRead(env, parsed),
      firebaseRequest(env, "GET", parsed)
    ]);
    const supa = results[0], fire = results[1];
    if (supa.status !== "fulfilled" && fire.status !== "fulfilled") throw new Error("Both databases rejected the read. Verify server secrets, Firebase rules, and the Supabase RPC functions.");
    if (supa.status === "fulfilled" && fire.status === "fulfilled") return mergeTrees(supa.value, fire.value);
    return supa.status === "fulfilled" ? supa.value : fire.value;
  }

  if (method === "POST") {
    const id = makePushId();
    parsed.path = joinPath(parsed.path, id);
    method = "PUT";
    const results = await Promise.allSettled([
      supabaseWrite(env, "PUT", parsed, body),
      firebaseRequest(env, "PUT", parsed, body)
    ]);
    if (results.some(result => result.status !== "fulfilled")) throw Object.assign(new Error("The write did not succeed in both databases. Check both backend logs before retrying."), { status: 503 });
    return { name: id };
  }

  const results = await Promise.allSettled([
    supabaseWrite(env, method, parsed, body),
    firebaseRequest(env, method, parsed, body)
  ]);
  if (results.some(result => result.status !== "fulfilled")) throw Object.assign(new Error("The write did not succeed in both databases. Check both backend logs before retrying."), { status: 503 });
  return method === "DELETE" ? null : body;
}
