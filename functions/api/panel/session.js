import { getValidPanelSession, jsonResponse } from "../../_lib/panel-auth.js";

export async function onRequestGet({ request, env }) {
  const session = await getValidPanelSession(request, env);
  if (!session.ok) return session.response;
  return jsonResponse({ ok: true });
}
