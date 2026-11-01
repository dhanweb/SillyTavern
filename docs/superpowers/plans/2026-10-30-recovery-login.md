# Connection recovery and form login implementation plan

**Goal:** Preserve generation for a configurable disconnected interval and replace the shared Basic Auth prompt with an autofill-friendly HTML login whose session expires only after browser contact stops.

**Architecture:** Port the version-matched recovery broker into the full source tree. Retain legacy cache/message compatibility. Add an optional HTML access gate using the existing Basic Auth credentials and server-side opaque sessions; a browser heartbeat keeps connected sessions alive. Keep native account authentication and CSRF underneath the access gate.

**Tech stack:** Express, Node crypto, cookie HTTP headers, native HTML form, browser fetch/ReadableStream, node:test.

## Constraints

- Work on `feat/reconnect-form-login`; do not change production or its data without deployment authorization.
- Recovery and login disconnected timeouts are separate settings, each defaults to 300 seconds.
- Connected browsers stay logged in indefinitely; the timeout is not measured from login.
- Manual stop cancels immediately. Recovery must never issue a second model generation.
- Retain old cached jobs and markers; do not execute paid model requests in tests.
- Tasks 3/4 (preset association and independent connection creation) follow completion of 1/2.

## Task 1: Generic configurable generation recovery

- [x] Verify all three core source files match the old patch baseline.
- [x] Port broker, transport, shared state, core hooks and existing behavioral tests into the complete repo.
- [x] Read `generationRecovery.enabled` and `generationRecovery.disconnectedTimeoutSeconds` from server configuration; return the actual timeout to the browser rather than hard-coding browser retry limits.
- [x] Add fixtures for configurable timeout, keepalive/read renewal, legacy caches, duplicate suppression, and conflicting chat edits.
- [x] Run `node --test tests/custom/*.test.mjs` and syntax/lint checks on changed files.

## Task 2: HTML access login with disconnection expiry

- [x] Share existing Basic Auth credential checks and rate limiting with a form gate.
- [x] Add `/access/login`, `/access/session` heartbeat and `/access/logout`; use opaque server-side sessions, HttpOnly/SameSite cookies, login CSRF tokens, credential-change invalidation and safe local redirects.
- [x] Add a semantic username/current-password HTML form and responsive styles; keep authentication secrets out of HTML and logs.
- [x] Add a browser heartbeat and redirect expired sessions back to the form; preserve cached generation for recovery after re-login.
- [x] Add HTTP fixtures for login failure/success, cookie replay/expiry, connected keepalive beyond timeout, stopped contact expiry, logout, invalidation, CSRF and API unauthorized responses.
- [x] Validate in an isolated local instance with synthetic credentials and mock generation; record actual results and remaining real-device/password-manager acceptance.

Execute inline, following the user's requested order. Build/publication and production deployment remain separate from implementation verification.
