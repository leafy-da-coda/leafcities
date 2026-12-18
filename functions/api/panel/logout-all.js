import { clearCookie, jsonResponse, requirePanelPost } from "../../_lib/panel-auth.js";

export async function onRequestPost({ request, env }) {
  // Any currently authenticated panel session may trigger this action.
  const session = await requirePanelPost(request, env);
  if (!session.ok) return session.response;

  // Rotate the shared session epoch. Every existing cookie immediately
  // stops matching panel_state, including the caller's own session.
  // D1 batch runs both statements atomically.
  await env.PANEL_DB.batch([
    env.PANEL_DB.prepare(
      "UPDATE panel_state SET epoch = lower(hex(randomblob(16))) WHERE id = 'main'"
    ),
    env.PANEL_DB.prepare("DELETE FROM panel_sessions")
  ]);

  return jsonResponse(
    { ok: true, message: "All panel sessions have been revoked." },
    200,
    { "Set-Cookie": clearCookie() }
  );
}
