KOBO CHAT PANEL — COOKIE-SESSION SECURITY PACKAGE

WHAT THIS DOES
- Removes the hard-coded panel passcode and localStorage.admok bypass.
- Uses a server-created __Host-kc_panel cookie with Secure, HttpOnly, SameSite=Strict, Path=/.
- Stores only a SHA-256 hash of the session token in Cloudflare D1.
- Expires panel sessions after 8 hours.
- Supports immediate revocation of one session on logout.
- Adds a global "Sign EVERYONE out" action available to any authenticated panel user. It rotates a shared D1 session epoch, deletes all session rows, clears the caller cookie, and makes idle tabs notice revocation within about 20 seconds.
- Sends every admin database operation through a Cloudflare Pages Function that checks the cookie and same-origin request header.
- The server proxy reads/writes to BOTH Supabase and Firebase, matching the previous panel's dual-database behavior. Firebase is accessed through unauthenticated REST only; no Firebase service account, OAuth token, or privileged Firebase identity is used.
- Keeps the Supabase service-role key server-side; Firebase receives no privileged credential and is evaluated under your existing Realtime Database rules.

FILES
- panel.html: replacement admin panel.
- functions/api/panel/login.js: creates the secure cookie.
- functions/api/panel/session.js: verifies the cookie on page load.
- functions/api/panel/logout.js: revokes the current session.
- functions/api/panel/logout-all.js: revokes every panel session at once.
- functions/api/panel/db.js: authenticated admin database proxy.
- functions/_lib/panel-auth.js: shared session validation.
- functions/_lib/panel-db.js: Supabase + Firebase adapter.
- schema.sql: create the D1 session tables.
- _headers: baseline browser security headers.

CLOUDFLARE SETUP (REQUIRED BEFORE DEPLOYMENT)
1. In your GitHub repository, keep panel.html and _headers in the repository root.
2. Add the folder named functions at the repository root. Do not rename it. Cloudflare Pages detects this folder automatically.
3. In Cloudflare Dashboard > Workers & Pages > your Pages project > Settings > Bindings, create a D1 database binding named PANEL_DB. Create a D1 database first if you do not have one.
4. Open that D1 database's console and run schema.sql.
5. Add these Variables/Secrets to the Pages project (Settings > Variables and Secrets):
   - PANEL_PASSWORD (SECRET): a new, unique, long admin password. Do not reuse the old passcode.
   - SUPABASE_URL (VARIABLE): https://YOUR-PROJECT.supabase.co
   - SUPABASE_SECRET_KEY (SECRET): your current Supabase secret key (sb_secret_...). This is recommended.
     OR, for an older project, SUPABASE_SERVICE_ROLE_KEY (SECRET): the legacy service_role JWT (eyJ...).
     Do not use a publishable/anon key for either server-only variable.
   - FIREBASE_DATABASE_URL (VARIABLE): https://YOUR-PROJECT-default-rtdb.firebaseio.com (use your actual RTDB URL).
6. Save the settings and redeploy the Pages project.
7. Open /panel and sign in using the PANEL_PASSWORD value you set in Cloudflare.

IMPORTANT
- Never put PANEL_PASSWORD or SUPABASE_SERVICE_ROLE_KEY into GitHub files or browser JavaScript. Add them only as Cloudflare Secrets. Do not create a FIREBASE_SERVICE_ACCOUNT secret; this build does not use one.
- Do not publish this package until the Cloudflare D1 binding, PANEL_PASSWORD, SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, and FIREBASE_DATABASE_URL are configured. The API fails closed when they are missing.
- Configure a Cloudflare WAF rate-limit rule for POST /api/panel/login. The code also has per-IP D1 throttling, but an edge rate-limit rule is an additional layer.
- This secures the admin panel's own routes. It does not by itself repair insecure /kc account authentication or public database policies used by ordinary chat clients. Supabase RLS and Firebase rules still need a separate least-privilege review.
- If your current project does not already use the rtdb_get, rtdb_query, and rtdb_write Supabase RPC functions from the existing shim, the database proxy will report a backend error. Do not add service-role keys to the browser to work around that.

TROUBLESHOOTING: PANEL SHOWS 503 WHEN SAVING CHANGES
- This panel intentionally writes admin changes to BOTH Supabase and Firebase. A 503 means at least one backend did not confirm the write. A change may already have reached the other backend, so check both before retrying.
- This diagnostic build displays which backend failed and the safe error reason in the panel message.
- In Cloudflare Pages > Settings > Variables and Secrets, confirm these exact names exist in the Production environment:
  SUPABASE_URL (the project's https://...supabase.co URL)
  SUPABASE_SECRET_KEY (current sb_secret_ key) OR SUPABASE_SERVICE_ROLE_KEY (legacy service_role JWT; NOT the publishable/anon key)
  FIREBASE_DATABASE_URL (the project's Realtime Database URL)
- Confirm the Supabase project has the RPC functions rtdb_get, rtdb_query, and rtdb_write available to the service_role role (including EXECUTE permission). The code sends current sb_secret keys only as `apikey`; it sends legacy JWT service_role keys as both `apikey` and `Authorization`.
- Firebase requests are unauthenticated and are evaluated by your existing Realtime Database rules. If rules require `auth != null`, Firebase will return 401/403 and writes to both databases will report a partial failure. Do not make the whole database publicly readable or writable just to make the panel work.
- After changing variables, secrets, or bindings, redeploy the Pages project.
- Never paste secret values into chat, GitHub, panel.html, or supabase-shim.js.


FIREBASE AUTHENTICATION MODE (IMPORTANT)
- This build intentionally does NOT use Firebase service-account credentials or privileged Firebase authentication.
- The Cloudflare Function sends ordinary unauthenticated Firebase REST requests. Firebase evaluates them as `auth == null`.
- Keep your existing Firebase rules restrictive. If they deny unauthenticated access, the Firebase half of dual-database reads/writes will fail; the panel will report the failure instead of weakening your rules.
- Do NOT add `.read: true` or `.write: true` for the entire database as a workaround. That would let anyone on the internet read or modify the data directly, bypassing the panel cookie.
- To use Firebase safely with authenticated-only rules, a non-privileged Firebase user token flow would need to be implemented separately.

CLOUDFLARE CLEANUP
- If you previously created a FIREBASE_SERVICE_ACCOUNT secret for an earlier version of this package, this version does not read it. You may delete that unused secret from the Cloudflare project settings. Keep FIREBASE_DATABASE_URL.


SUPABASE 403 KEY-HEADER FIX
- This version supports current `sb_secret_...` keys and legacy `service_role` JWTs.
- Current `sb_secret_...` keys are sent in the `apikey` header only; they are not JWTs and must not be sent as `Authorization: Bearer`.
- Legacy `service_role` JWTs (usually beginning `eyJ`) are sent in both `apikey` and `Authorization`.
- If a correct server key still receives HTTP 403, inspect the `rtdb_write` function's EXECUTE grants for the `service_role` database role. A service key bypasses RLS, but PostgreSQL function/table grants are still relevant. Do not grant execution to `anon` or `public` just to make this panel work.
