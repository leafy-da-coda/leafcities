KOBO CHAT ADMIN PANEL — SUPABASE-ONLY SECURE BUILD

WHAT THIS PACKAGE DOES
- Replaces the client-side hard-coded panel passcode and localStorage login bypass with a server-verified password.
- Uses a Secure, HttpOnly, SameSite=Strict __Host-kc_panel cookie.
- Stores only a SHA-256 hash of the random session token in Cloudflare D1.
- Expires panel sessions after 8 hours and supports individual logout.
- Includes a global “Sign EVERYONE out” action that invalidates every panel session.
- Sends every panel database operation through authenticated Cloudflare Pages Functions.
- Uses only your Supabase database through the server-side SUPABASE_SECRET_KEY or SUPABASE_SERVICE_ROLE_KEY.
- Does not contact Firebase. There is no Firebase URL setting, Firebase request function, Firebase credential, or dual-write fallback in this package.
- Provides a Chat Database tab with a single “Reconnect /kc to Supabase only” action.

FILES
- panel.html: replacement admin panel.
- functions/api/panel/login.js: validates PANEL_PASSWORD and creates a session cookie.
- functions/api/panel/session.js: checks the cookie on page load.
- functions/api/panel/logout.js: revokes the current session.
- functions/api/panel/logout-all.js: invalidates every panel session.
- functions/api/panel/db.js: authenticated Supabase-only database proxy.
- functions/_lib/panel-auth.js: shared session validation.
- functions/_lib/panel-db.js: Supabase-only adapter using rtdb_get, rtdb_query, and rtdb_write.
- schema.sql: D1 session tables.
- _headers: browser security headers.

CLOUDFLARE SETUP
1. Upload the CONTENTS of this package to the ROOT of your GitHub repository. Keep the functions folder exactly as shown. Replace the existing panel.html and existing functions/api/panel/* files with these versions.
2. In Cloudflare Pages > your Pages project > Settings > Bindings, confirm that a D1 database is bound with the exact binding name PANEL_DB. The database you previously named kc-panel-sessions can be used.
3. In that D1 database Console, run schema.sql if you have not already created panel_state, panel_sessions, and panel_login_attempts. It is safe to run more than once.
4. In Cloudflare Pages > Settings > Variables and Secrets, configure these Production values:
   - PANEL_PASSWORD (SECRET): set a new, unique long password.
   - SUPABASE_URL (VARIABLE): your Supabase project URL, e.g. https://YOUR-PROJECT.supabase.co.
   - SUPABASE_SECRET_KEY (SECRET): current sb_secret_ key; OR SUPABASE_SERVICE_ROLE_KEY (SECRET): legacy service_role JWT beginning eyJ.
5. Do not add FIREBASE_DATABASE_URL for this build. It is not used. Do not put any secret in GitHub or browser JavaScript.
6. Save settings and redeploy the Pages project. Open /panel and sign in using the new PANEL_PASSWORD.

IMPORTANT
- Keep the Supabase secret/service-role key server-side only. The browser receives only the panel session cookie.
- The API fails closed if PANEL_DB, PANEL_PASSWORD, SUPABASE_URL, or the server key is missing.
- The server key must be able to execute the Supabase RPC functions rtdb_get, rtdb_query, and rtdb_write. Do not restore EXECUTE or table permissions to anon or authenticated.
- This panel proxy is for trusted administrators. Normal /kc users still require a separate authenticated chat API migration; this package does not repair /kc account login or ordinary chat writes.
- The panel's Supabase-only proxy does not alter the separate Firebase project. It never sends requests to it. The server also refuses any attempt through this panel API to set the shared chat mode to Firebase or Both.
- Configure Cloudflare rate limiting for POST /api/panel/login as an extra protection. The D1 login throttle is also enabled.

RECONNECTING /KC
Open the Chat Database tab and press “Reconnect /kc to Supabase only”. This saves adminSettings/chatDatabaseMode.mode = "supabase" in your Supabase database. The current shared-mode shim should then switch /kc clients to Supabase; reload /kc to apply immediately. The Supabase shim itself should also be patched so routedDbRequest always calls dbRequest and never routes to Firebase.

TROUBLESHOOTING
- 503 on login: check PANEL_DB binding name, PANEL_PASSWORD Secret, D1 schema, and that the project has been redeployed.
- 503 on database actions: check SUPABASE_URL and that the configured server key is a Supabase secret/service_role key.
- 403 from Supabase RPC: check EXECUTE permission for service_role on rtdb_get, rtdb_query, and rtdb_write, and check the service key variable is not accidentally the publishable key. Do not grant the functions to anon or PUBLIC to work around this.
- This package intentionally never attempts a Firebase request, so a missing Firebase configuration cannot break panel access.
