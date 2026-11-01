# Startup Loading Implementation Plan

> Execute inline in the current authorized task. Preserve extension execution order and server data.

**Goal:** Reduce initialization latency without removing user data or disabling extensions.

**Architecture:** Reuse Quick Reply presets during their parent settings load. Batch manifests and bounded public built-in HTML in an optional extension discovery response. Seed the existing template renderer so sanitation/localization and extension activation order remain intact. Fetch independent background metadata concurrently.

**Tech Stack:** Existing ES modules, Express, node:test, Jest and browser CDP. No new dependencies.

## Constraints

- Keep five-minute disconnect recovery, form login, CSRF, presets, chats and API credentials unchanged.
- Keep extension scripts/hooks in their original sequential order.
- Batch only public built-in HTML; skip symlinks and dot directories; maximum file 128 KiB, total 512 KiB, recursion depth 3.
- Preserve ordinary `/api/extensions/discover` array responses and fallback to individual manifest/template requests with older servers.
- Reuse Quick Reply data only within the active settings scope; release it on success or error.

## Implementation and evidence

- [x] Add failing cache-scope tests, implement `public/scripts/startup-data.js`, integrate `public/script.js` and Quick Reply `loadSets`.
- [x] Add failing bootstrap endpoint test, implement `src/extension-bootstrap.js` and optional `?include=bootstrap` in discovery; preserve local-over-global extension selection.
- [x] Seed `public/scripts/templates.js` under both relative and root-relative keys. Keep its sanitizer and locale calls; consume raw QR HTML once in `SettingsUi.js` and retain its fresh-fetch fallback.
- [x] Test HTML size limits and symlink exclusion in `tests/custom/extension-bootstrap.test.mjs`; test cache normalization and sanitizer/locale calls in `tests/template-bootstrap.test.js`.
- [x] Parallelize the three independent background reads, applying folder metadata after background images are available.
- [x] Validate actual browser: no console errors, settings fetch count 2 -> 1, per-extension manifest and built-in HTML requests -> 0.
- [x] Repeat local fixture measurement with 350 ms latency, 1,000,000 B/s each direction: baseline 41.590 s, final 32.785 s. The fixture uses HTTP/1.1 and excludes the production Tavern Helper extension; this is not a production speed guarantee.
- [x] Trial modulepreload: no meaningful total improvement (41.308 s). Remove that trial and keep the original activation code.
- [x] Confirm all final checks, commit and publish the verified tree.
- [x] Build the image on GitHub, back up current production, replace only the pinned tavern image, and verify login/bootstrap/CSRF plus real frontend initialization. Restore code/config on failed probes; never restore old data over new chats.

Production measurement after successful deployment: 32.237 -> 20.773 seconds in the same browser; one settings request, no separate manifests or built-in extension HTML. Container healthy, authentication/CSRF intact, 40 protected files unchanged, shared services unchanged. See `docs/custom-development.md` for immutable image digest and rollback backup.
