const PUSH_CHARS = "-0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ_abcdefghijklmnopqrstuvwxyz";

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
  // Prefer the current Supabase secret-key name. Keep the legacy variable as
  // a backwards-compatible fallback for existing Cloudflare deployments.
  const apiKey = env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY;
  if (!env.SUPABASE_URL || !apiKey) {
    throw new Error("Supabase server credentials are not configured. Set SUPABASE_SECRET_KEY (recommended) or the legacy SUPABASE_SERVICE_ROLE_KEY.");
  }

  const base = String(env.SUPABASE_URL).replace(/\/+$/, "");
  const headers = {
    "Content-Type": "application/json",
    // Both current secret keys (sb_secret_...) and legacy service_role keys
    // belong in apikey. A current secret key is NOT a JWT and must not be sent
    // as an Authorization Bearer token.
    apikey: apiKey
  };

  // The legacy service_role key is a JWT. PostgREST also accepts it as the
  // Authorization token. Current sb_secret keys are opaque API keys, so omit
  // Authorization and let Supabase map the apikey to service_role.
  if (/^eyJ[A-Za-z0-9_-]+\./.test(apiKey)) {
    headers.Authorization = `Bearer ${apiKey}`;
  }

  const response = await fetch(`${base}/rest/v1/rpc/${name}`, {
    method: "POST",
    headers,
    body: JSON.stringify(args)
  });
  const text = await response.text();
  if (!response.ok) {
    let detail = "";
    try {
      const parsed = JSON.parse(text);
      if (parsed && typeof parsed.code === "string") detail = ` [${parsed.code}]`;
    } catch (_) {}
    const error = new Error(`Supabase RPC ${name} failed (${response.status})${detail}. Check that the configured key is a server secret/service_role key and that this function grants EXECUTE to service_role.`);
    error.status = response.status;
    // Keep raw provider response and SQL details server-side only.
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

function makePushId() {
  const now = Date.now();
  let value = now;
  const timeChars = new Array(8);
  for (let i = 7; i >= 0; i--) { timeChars[i] = PUSH_CHARS.charAt(value % 64); value = Math.floor(value / 64); }
  const random = new Uint8Array(12);
  crypto.getRandomValues(random);
  return timeChars.join("") + Array.from(random, n => PUSH_CHARS.charAt(n & 63)).join("");
}


// Supabase-only panel adapter. This module intentionally contains no Firebase
// URL, fetch call, credential, or dual-write fallback. Every admin DB operation
// goes to the Supabase RPC functions using a server-side secret key.
export async function handlePanelDatabaseRequest(env, method, rawPath, body) {
  method = String(method || "GET").toUpperCase();
  if (!["GET", "PUT", "PATCH", "POST", "DELETE"].includes(method)) {
    throw Object.assign(new Error("Unsupported method."), { status: 405 });
  }
  const parsed = parsePath(rawPath);

  // This build must not let the panel switch chat routing back to Firebase.
  // The only supported write to the shared database selector is mode=supabase.
  if (method !== "GET") {
    if (parsed.path === "adminSettings") {
      throw Object.assign(new Error("Writing the adminSettings root is disabled in this Supabase-only build."), { status: 403 });
    }
    if (parsed.path === "adminSettings/chatDatabaseMode") {
      if (method !== "PUT" || !body || body.mode !== "supabase") {
        throw Object.assign(new Error("Only the Supabase-only chat mode is permitted."), { status: 403 });
      }
    }
    if (parsed.path.startsWith("adminSettings/chatDatabaseMode/")) {
      throw Object.assign(new Error("Editing individual chat database mode fields is disabled."), { status: 403 });
    }
  }

  if (method === "GET") {
    return await supabaseRead(env, parsed);
  }

  if (method === "POST") {
    const id = makePushId();
    parsed.path = joinPath(parsed.path, id);
    await supabaseWrite(env, "PUT", parsed, body);
    return { name: id };
  }

  return await supabaseWrite(env, method, parsed, body);
}
