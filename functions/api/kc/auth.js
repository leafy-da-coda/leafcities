function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" }
  });
}
function clean(s) { return String(s || "").replace(/[.#$\[\]]/g, "_"); }
function titleCase(s) { return String(s || "").replace(/\b\w/g, c => c.toUpperCase()); }
function legacyHash(password, email) {
  function fnv1a(s, seed) {
    let h = seed >>> 0;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = (h + (h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24)) >>> 0;
    }
    return h >>> 0;
  }
  const str = "pw_" + clean(String(email).toLowerCase()) + "_" + String(password);
  return "ip_" + fnv1a(str, 0x811c9dc5).toString(16) + fnv1a(str + "_salt2", 0x01000193).toString(16);
}
function constantTimeEqual(a, b) {
  a = String(a || ""); b = String(b || "");
  let diff = a.length ^ b.length;
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) diff |= (a.charCodeAt(i % (a.length || 1)) || 0) ^ (b.charCodeAt(i % (b.length || 1)) || 0);
  return diff === 0;
}
async function rpc(env, name, args) {
  const base = String(env.SUPABASE_URL || "").replace(/\/$/, "");
  const key = env.SUPABASE_SERVICE_ROLE_KEY;
  if (!base || !key) throw new Error("Server is missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY.");
  const res = await fetch(base + "/rest/v1/rpc/" + name, {
    method: "POST",
    headers: { "content-type": "application/json", "apikey": key, "authorization": "Bearer " + key },
    body: JSON.stringify(args)
  });
  const txt = await res.text();
  if (!res.ok) throw new Error("Supabase RPC " + name + " returned " + res.status + ": " + txt.slice(0, 240));
  try { return JSON.parse(txt); } catch { return txt; }
}
function treeFromRows(rows) {
  const root = {};
  for (const row of (Array.isArray(rows) ? rows : [])) {
    const parts = String(row.path || "").split("/").filter(Boolean);
    if (!parts.length) continue;
    let node = root;
    for (let i = 0; i < parts.length - 1; i++) {
      if (!node[parts[i]] || typeof node[parts[i]] !== "object" || Array.isArray(node[parts[i]])) node[parts[i]] = {};
      node = node[parts[i]];
    }
    node[parts[parts.length - 1]] = row.value;
  }
  return root;
}
async function readAccount(env, key) {
  const rows = await rpc(env, "rtdb_get", { p_path: "users/" + key });
  const tree = treeFromRows(rows);
  return tree.users && tree.users[key] ? tree.users[key] : null;
}
function flatten(path, value, out) {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    for (const [k, v] of Object.entries(value)) flatten(path + "/" + k, v, out);
  } else out.push({ path, value });
}
async function writeAccount(env, key, account) {
  const rows = [];
  flatten("users/" + key, account, rows);
  await rpc(env, "rtdb_write", { p_deletes: ["users/" + key], p_rows: rows });
}
export async function onRequestPost({ request, env }) {
  if (request.headers.get("origin") && request.headers.get("origin") !== new URL(request.url).origin) return json({ error: "Cross-origin request blocked." }, 403);
  let body;
  try { body = await request.json(); } catch { return json({ error: "Invalid request." }, 400); }
  const action = String(body.action || "");
  const email = String(body.email || "").trim().toLowerCase();
  const username = titleCase(String(body.username || "").trim());
  if (!email.endsWith("@chat.com") || email.length > 180 || !/^[a-z0-9_@.-]+$/.test(email)) return json({ error: "Invalid account name." }, 400);
  if (!username || username.length > 32) return json({ error: "Invalid username." }, 400);
  const key = clean(email);
  try {
    if (action === "auto") {
      const account = await readAccount(env, key);
      if (!account || titleCase(account.username) !== username || !constantTimeEqual(account.passHash, body.passHash)) return json({ error: "Saved sign-in no longer matches this account." }, 401);
      account.deviceID = String(body.deviceID || "").slice(0, 160);
      account.ip = String(body.network || "unknown").slice(0, 100);
      account.network = account.ip;
      account.online = true;
      account.lastLogin = Date.now();
      await writeAccount(env, key, account);
      return json({ account: { username: account.username, passHash: account.passHash } });
    }
    if (action !== "login") return json({ error: "Unknown action." }, 400);
    const password = String(body.password || "");
    if (password.length < 12 || password.length > 128) return json({ error: "Password must be 12 to 128 characters." }, 400);
    const account = await readAccount(env, key);
    if (!account) {
      const passHash = legacyHash(password, email);
      const created = {
        email, username, deviceID: String(body.deviceID || "").slice(0, 160), passHash,
        ip: String(body.network || "unknown").slice(0, 100), network: String(body.network || "unknown").slice(0, 100),
        online: true, createdAt: Date.now(), lastLogin: Date.now()
      };
      await writeAccount(env, key, created);
      return json({ account: { username, passHash }, created: true });
    }
    if (titleCase(account.username) !== username) return json({ error: "That account is registered under a different username." }, 409);
    if (account.passHash && !constantTimeEqual(account.passHash, legacyHash(password, email))) return json({ error: "Wrong password." }, 401);
    // Older accounts without a password are claimed once, preserving the existing account.
    account.passHash = legacyHash(password, email);
    account.deviceID = String(body.deviceID || "").slice(0, 160);
    account.ip = String(body.network || "unknown").slice(0, 100);
    account.network = account.ip;
    account.online = true;
    account.lastLogin = Date.now();
    await writeAccount(env, key, account);
    return json({ account: { username: account.username, passHash: account.passHash }, created: false });
  } catch (e) {
    console.error("Kobo Chat sign-in backend error:", e);
    return json({ error: "Sign-in server error. Check the Cloudflare Function secrets and Supabase RPC access." }, 502);
  }
}
