import { clearCookie, jsonResponse, requirePanelPost } from "../../_lib/panel-auth.js";

export async function onRequestPost({ request, env }) {
  const session = await requirePanelPost(request, env);
  if (!session.ok) return session.response;
  await env.PANEL_DB.prepare("DELETE FROM panel_sessions WHERE token_hash = ?").bind(session.tokenHash).run();
  return jsonResponse({ ok: true }, 200, { "Set-Cookie": clearCookie() });
}
