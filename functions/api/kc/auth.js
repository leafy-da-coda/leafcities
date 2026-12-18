// Cloudflare Pages Function: /api/kc/auth
// Transitional login bridge for the legacy Kobo Chat account records.
// Required Cloudflare Pages environment variables:
//   SUPABASE_URL
//   SUPABASE_SERVICE_ROLE_KEY
//
// IMPORTANT: This is not a replacement for Supabase Auth. Legacy password
// hashes are retained for compatibility and should be migrated to Supabase
// Auth before this endpoint is treated as a long-term authentication system.

const JSON_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store, no-cache, must-revalidate",
  "pragma": "no-cache",
  "x-content-type-options": "nosniff"
};

function reply(status, data) {
  return new Response(JSON.stringify(data), {
    status,
    headers: JSON_HEADERS
  });
}

function clean(value) {
  return String(value || "").replace(/[.#$\[\]]/g, "_");
}

function hashToIpId(str) {
  function fnv1a(s, seed) {
    let hash = seed >>> 0;
    for (let i = 0; i < s.length; i++) {
      hash ^= s.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    return hash >>> 0;
  }

  const h1 = fnv1a(str, 0x811c9dc5);
  const h2 = fnv1a(str + "_salt2", 0x01000193);
  return "ip_" + h1.toString(16) + h2.toString(16);
}

function passwordHash(password, email) {
  return hashToIpId(
    "pw_" + clean(String(email).toLowerCase()) + "_" + String(password)
  );
}

function constantTimeEqual(a, b) {
  a = String(a || "");
  b = String(b || "");
  let diff = a.length ^ b.length;
  const length = Math.max(a.length, b.length);
  for (let i = 0; i < length; i++) {
    diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  }
  return diff === 0;
}

async function supabaseRpc(env, name, args) {
  const base = String(env.SUPABASE_URL || "").replace(/\/+$/, "");
  const key = env.SUPABASE_SERVICE_ROLE_KEY;
  if (!base || !key) throw new Error("Missing Supabase server configuration");

  const response = await fetch(base + "/rest/v1/rpc/" + name, {
    method: "POST",
    headers: {
      "apikey": key,
      "authorization": "Bearer " + key,
      "content-type": "application/json",
      "accept": "application/json"
    },
    body: JSON.stringify(args)
  });

  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    throw new Error("Supabase RPC " + name + " failed (" +
      response.status + "): " + detail.slice(0, 300));
  }
  return response.json();
}

async function readAccount(env, key) {
  const rows = await supabaseRpc(env, "rtdb_get", { p_path: "users/" + key });
  if (!Array.isArray(rows)) throw new Error("Unexpected account data response");

  const record = {};
  const prefix = "users/" + key + "/";
  for (const row of rows) {
    if (!row || typeof row.path !== "string") continue;
    if (row.path === "users/" + key && row.value &&
        typeof row.value === "object" && !Array.isArray(row.value)) {
      Object.assign(record, row.value);
      continue;
    }
    if (!row.path.startsWith(prefix)) continue;
    const remainder = row.path.slice(prefix.length);
    if (!remainder || remainder.includes("/")) continue;
    record[remainder] = row.value;
  }
  return Object.keys(record).length ? record : null;
}

function flattenRecord(record, prefix, output) {
  for (const [key, value] of Object.entries(record)) {
    const path = prefix + "/" + key;
    if (value && typeof value === "object" && !Array.isArray(value)) {
      flattenRecord(value, path, output);
    } else {
      output.push({ path, value });
    }
  }
}

async function writeAccount(env, key, record) {
  const rows = [];
  flattenRecord(record, "users/" + key, rows);
  await supabaseRpc(env, "rtdb_write", {
    p_deletes: ["users/" + key],
    p_rows: rows
  });
}


function b64url(bytes) {
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

async function issueSession(env, email, username) {
  const secret = String(env.KC_SESSION_SECRET || "");
  if (secret.length < 32) throw new Error("Missing KC_SESSION_SECRET (minimum 32 characters)");
  const payload = { sub: email, username: username || email.split("@")[0], exp: Math.floor(Date.now()/1000) + 900 };
  const encoded = b64url(new TextEncoder().encode(JSON.stringify(payload)));
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), {name:"HMAC", hash:"SHA-256"}, false, ["sign"]);
  const signature = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(encoded)));
  return encoded + "." + b64url(signature);
}


function b64url(bytes) {
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

async function issueSession(env, email, username) {
  const secret = String(env.KC_SESSION_SECRET || "");
  if (secret.length < 32) throw new Error("Missing KC_SESSION_SECRET (minimum 32 characters)");
  const payload = { sub: email, username: username || email.split("@")[0], exp: Math.floor(Date.now()/1000) + 900 };
  const encoded = b64url(new TextEncoder().encode(JSON.stringify(payload)));
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), {name:"HMAC", hash:"SHA-256"}, false, ["sign"]);
  const signature = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(encoded)));
  return encoded + "." + b64url(signature);
}

function validOrigin(request) {
  const origin = request.headers.get("Origin");
  // Browsers normally send Origin for this same-origin POST. Requests without
  // Origin are allowed for compatibility with non-browser clients.
  if (!origin) return true;
  try {
    const url = new URL(origin);
    const host = url.hostname.toLowerCase();
    return host === "leafcities.pages.dev" ||
      host.endsWith(".leafcities.pages.dev");
  } catch {
    return false;
  }
}

export async function onRequestGet() {
  return reply(405, { ok: false, error: "POST required" });
}

export async function onRequestPost({ request, env }) {
  if (!validOrigin(request)) {
    return reply(403, { ok: false, error: "Forbidden origin" });
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return reply(400, { ok: false, error: "Invalid request" });
  }

  const action = String(body.action || "");
  const email = String(body.email || "").trim().toLowerCase();
  const username = String(body.username || "").trim();
  const deviceID = String(body.deviceID || "");
  const network = String(body.network || "");

  if (!email || email.length > 200 || !/^[^@\s]+@chat\.com$/.test(email)) {
    return reply(400, { ok: false, error: "Invalid account" });
  }
  if (username.length > 80 || deviceID.length > 200 || network.length > 200) {
    return reply(400, { ok: false, error: "Invalid request" });
  }
  if (action !== "login" && action !== "auto" && action !== "session") {
    return reply(400, { ok: false, error: "Unknown action" });
  }

  const key = clean(email);
  try {
    let account = await readAccount(env, key);

    if (action === "session") {
      const suppliedHash = String(body.passHash || "");
      if (!account || !account.passHash || !constantTimeEqual(account.passHash, suppliedHash)) {
        return reply(401, { ok: false, error: "Sign-in expired" });
      }
      const sessionToken = await issueSession(env, email, account.username || username);
      return reply(200, { ok: true, email, username: account.username || username || email.split("@")[0], sessionToken });
    }

    if (action === "login") {
      const password = String(body.password || "");
      if (!password || password.length > 2000) {
        return reply(400, { ok: false, error: "Enter your password" });
      }

      const suppliedHash = passwordHash(password, email);

      if (!account) {
        account = {
          email,
          username: username || email.split("@")[0],
          passHash: suppliedHash,
          deviceID,
          network,
          online: true,
          lastLogin: Date.now()
        };
      } else if (account.passHash) {
        if (!constantTimeEqual(account.passHash, suppliedHash)) {
          return reply(401, { ok: false, error: "Incorrect password" });
        }
      } else {
        // Legacy account without a password hash: first successful password
        // entry claims the account. This compatibility path should be removed
        // after accounts are migrated to a proper identity provider.
        account.passHash = suppliedHash;
      }
    } else {
      const suppliedHash = String(body.passHash || "");
      if (!account || !account.passHash ||
          !constantTimeEqual(account.passHash, suppliedHash)) {
        return reply(401, { ok: false, error: "Sign-in expired" });
      }
    }

    account.email = account.email || email;
    if (username) account.username = account.username || username;
    if (deviceID) account.deviceID = deviceID;
    if (network) account.network = network;
    account.online = true;
    account.lastLogin = Date.now();

    await writeAccount(env, key, account);
    const finalUsername = account.username || username || email.split("@")[0];
    const sessionToken = await issueSession(env, email, finalUsername);

    return reply(200, {
      ok: true,
      email,
      username: finalUsername,
      passHash: account.passHash,
      sessionToken
    });
  } catch (error) {
    console.error("Kobo Chat auth failure:", error);
    return reply(502, { ok: false, error: "Authentication service unavailable" });
  }
}
