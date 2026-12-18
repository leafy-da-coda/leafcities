import { clearCookie, isSameOrigin, jsonResponse, makeCookie, randomToken, sha256Hex } from "../../_lib/panel-auth.js";

function constantTimeEqual(a, b) {
  const x = new TextEncoder().encode(String(a));
  const y = new TextEncoder().encode(String(b));
  let diff = x.length ^ y.length;
  const n = Math.max(x.length, y.length);
  for (let i = 0; i < n; i++) diff |= (x[i] || 0) ^ (y[i] || 0);
  return diff === 0;
}

async function recordFailure(db, ipHash, now) {
  await db.prepare(`INSERT INTO panel_login_attempts (ip_hash, attempts, window_started_at)
    VALUES (?, 1, ?)
    ON CONFLICT(ip_hash) DO UPDATE SET
      attempts = CASE WHEN panel_login_attempts.window_started_at < ? THEN 1 ELSE panel_login_attempts.attempts + 1 END,
      window_started_at = CASE WHEN panel_login_attempts.window_started_at < ? THEN ? ELSE panel_login_attempts.window_started_at END`)
    .bind(ipHash, now, now - 15 * 60 * 1000, now - 15 * 60 * 1000, now).run();
}

export async function onRequestPost({ request, env }) {
  if (!isSameOrigin(request) || request.headers.get("X-Panel-Request") !== "1")
    return jsonResponse({ error: "Invalid request origin." }, 403);
  if (!env.PANEL_DB || !env.PANEL_PASSWORD)
    return jsonResponse({ error: "Panel authentication is not configured. Ask the site owner to finish Cloudflare setup." }, 503);

  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  const ipHash = await sha256Hex(ip);
  const now = Date.now();
  const attempts = await env.PANEL_DB.prepare("SELECT attempts, window_started_at FROM panel_login_attempts WHERE ip_hash = ?").bind(ipHash).first();
  if (attempts && attempts.window_started_at > now - 15 * 60 * 1000 && attempts.attempts >= 8)
    return jsonResponse({ error: "Too many sign-in attempts. Try again in 15 minutes." }, 429);

  let body;
  try { body = await request.json(); }
  catch { return jsonResponse({ error: "Invalid request." }, 400); }
  const entered = typeof body.password === "string" ? body.password : "";
  if (!entered || entered.length > 256 || !constantTimeEqual(entered, env.PANEL_PASSWORD)) {
    await recordFailure(env.PANEL_DB, ipHash, now);
    return jsonResponse({ error: "Sign-in failed." }, 401);
  }

  await env.PANEL_DB.prepare("DELETE FROM panel_login_attempts WHERE ip_hash = ?").bind(ipHash).run();
  const state = await env.PANEL_DB.prepare("SELECT epoch FROM panel_state WHERE id = 'main'").first();
  if (!state) return jsonResponse({ error: "Panel database schema is missing. Run schema.sql first." }, 503);

  const token = randomToken(32);
  const tokenHash = await sha256Hex(token);
  const expiresAt = now + 8 * 60 * 60 * 1000;
  await env.PANEL_DB.prepare("INSERT INTO panel_sessions (token_hash, epoch, created_at, expires_at) VALUES (?, ?, ?, ?)")
    .bind(tokenHash, state.epoch, now, expiresAt).run();

  return jsonResponse({ ok: true, expiresAt }, 200, { "Set-Cookie": makeCookie(token) });
}
