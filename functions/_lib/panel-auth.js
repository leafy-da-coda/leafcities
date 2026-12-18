const COOKIE_NAME = "__Host-kc_panel";
const SESSION_SECONDS = 8 * 60 * 60;

function json(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...extraHeaders }
  });
}

export function jsonResponse(data, status = 200, headers = {}) {
  return json(data, status, headers);
}

export function isSameOrigin(request) {
  const origin = request.headers.get("Origin");
  if (!origin) return false;
  try { return new URL(origin).origin === new URL(request.url).origin; }
  catch { return false; }
}

function readCookie(request, name) {
  const header = request.headers.get("Cookie") || "";
  for (const part of header.split(";")) {
    const at = part.indexOf("=");
    if (at < 0) continue;
    if (part.slice(0, at).trim() === name) return part.slice(at + 1).trim();
  }
  return "";
}

export function makeCookie(token) {
  return `${COOKIE_NAME}=${token}; Path=/; Max-Age=${SESSION_SECONDS}; Secure; HttpOnly; SameSite=Strict`;
}

export function clearCookie() {
  return `${COOKIE_NAME}=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Strict`;
}

export async function sha256Hex(value) {
  const bytes = new TextEncoder().encode(String(value));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
}

export function randomToken(bytes = 32) {
  const data = new Uint8Array(bytes);
  crypto.getRandomValues(data);
  let binary = "";
  for (const b of data) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export async function getValidPanelSession(request, env) {
  if (!env.PANEL_DB) return { ok: false, response: json({ error: "Panel session database is not configured." }, 503) };
  const token = readCookie(request, COOKIE_NAME);
  if (!token || token.length > 200) return { ok: false, response: json({ error: "Panel login required." }, 401) };

  const tokenHash = await sha256Hex(token);
  const now = Date.now();
  const row = await env.PANEL_DB.prepare(
    "SELECT s.token_hash FROM panel_sessions s JOIN panel_state p ON p.id = 'main' AND p.epoch = s.epoch WHERE s.token_hash = ? AND s.expires_at > ? LIMIT 1"
  ).bind(tokenHash, now).first();

  if (!row) return { ok: false, response: json({ error: "Panel session expired. Please sign in again." }, 401) };
  return { ok: true, tokenHash };
}

export async function requirePanelPost(request, env) {
  if (request.method !== "POST") return { ok: false, response: json({ error: "Method not allowed." }, 405, { Allow: "POST" }) };
  if (!isSameOrigin(request) || request.headers.get("X-Panel-Request") !== "1") {
    return { ok: false, response: json({ error: "Invalid request origin." }, 403) };
  }
  const session = await getValidPanelSession(request, env);
  return session.ok ? session : { ok: false, response: session.response };
}

export { json };
