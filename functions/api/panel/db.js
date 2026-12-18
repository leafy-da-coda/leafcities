import { jsonResponse, requirePanelPost } from "../../_lib/panel-auth.js";
import { handlePanelDatabaseRequest } from "../../_lib/panel-db.js";

export async function onRequestPost({ request, env }) {
  const session = await requirePanelPost(request, env);
  if (!session.ok) return session.response;

  const length = Number(request.headers.get("Content-Length") || 0);
  if (length > 1024 * 1024) return jsonResponse({ error: "Request is too large." }, 413);

  let payload;
  try { payload = await request.json(); }
  catch { return jsonResponse({ error: "Invalid request body." }, 400); }
  if (!payload || typeof payload !== "object" || Array.isArray(payload))
    return jsonResponse({ error: "Invalid request body." }, 400);

  try {
    const data = await handlePanelDatabaseRequest(env, payload.method, payload.path, payload.body);
    return jsonResponse({ data }, 200);
  } catch (error) {
    const status = Number(error && error.status);
    const safeStatus = status >= 400 && status < 600 ? status : 502;
    // Do not return provider credentials, SQL, or raw upstream response bodies to the browser.
    return jsonResponse({ error: error && error.message ? error.message : "Database request failed." }, safeStatus);
  }
}
