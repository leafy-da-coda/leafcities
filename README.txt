KOBO CHAT LOGIN PATCH

Contents:
- kc/index.html: patched login page calling /api/kc/auth
- functions/api/kc/auth.js: Cloudflare Pages login endpoint
- supabase-shim.js: forces shim database traffic to Supabase only (no Firebase routing)
- _headers: basic response headers

INSTALL:
1. Back up the current repository files first.
2. Replace the file currently serving /kc with kc/index.html. If /kc is served from kc/index.html, replace that exact file.
3. Replace the existing supabase-shim.js with this one, keeping its current repository path.
4. Add functions/api/kc/auth.js at the repository root.
5. Put _headers at the repository root.
6. Confirm Cloudflare Pages environment variables SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are configured as encrypted secrets, then deploy.

IMPORTANT:
- Do not place the service-role key in the repository or browser code.
- The auth endpoint is a transitional compatibility bridge using the legacy FNV-derived password hash. It is not a long-term secure authentication design and has no built-in rate limiting.
- This only patches login. Other legacy chat database calls may still fail because the public kv table permissions were revoked and the rest of the app has not yet been migrated behind authenticated server routes.
- Firebase routing through this shim is disabled. Do not switch the app back to Firebase or dual-write.
