# Independent API connections implementation plan

**Goal:** Preset switching keeps the current connection, while creating a connection snapshots current API fields under a new identity without generation-preset links.

**Architecture:** Migrate the old bind-preset default once and preserve later explicit opt-in. Add a default-off connection-manager preset-switch option, and use a pure snapshot helper for all new profiles. Preserve existing profiles and stored secret IDs; secret values remain on the server.

**Tech stack:** Existing 1.19.0 connection-manager extension, native slash-command callbacks, settings persistence, node:test, isolated browser.

## Tasks

- [x] Inspect `onSettingsPresetChange`, `settingsToUpdate`, `readProfileFromCommands`, `applyConnectionProfile`, and secret-ID persistence in the version-matched source.
- [x] Add one-time unbind migration and new independent snapshot helper.
- [x] Add a visible “从当前配置新增” button and explicit overwrite confirmation; enable selected-profile controls after creation.
- [x] Add behavioral fixtures for one-time migration, opt-in retention, independent identity/value mutation and default-off preset application.
- [x] Verify live UI creates two independent profiles and switching presets preserves API URL/model.
- [x] Run custom tests, relevant upstream tests, lint, and record verification results.

## Source/API receipt

- Runtime: SillyTavern core 1.19.0, base commit `de09c3c18020e3069c5fc25fe3977f7675bea5b4`.
- Native core commands: `SlashCommandParser.commands[command].callback(getNamedArguments(), '')` reads values; the same callback with a value applies them.
- Native events: `CONNECTION_PROFILE_CREATED(profile)`, `CONNECTION_PROFILE_UPDATED(oldProfile, profile)`, and `CONNECTION_PROFILE_LOADED(profile.name)` retain their existing payloads.
- Authority: matching local `public/scripts/extensions/connection-manager/index.js`, `public/scripts/openai.js`, `public/scripts/secrets.js`, and `src/endpoints/secrets.js`.
- Library route: sillytavern-api-reference; snapshot 2026-08-18; read A0 and relevant B2 guidance only. No card/helper/runtime extension dependency is added. Local source takes precedence over the older guide baseline.
- Known original cause: presets can override connection fields because `bind_preset_to_connection` defaults to true; old connection profiles record a generation preset and apply it when selected.
- No evidence of a shared object identity between original newly created profiles was found. The new snapshot path and overwrite confirmation prevent accidental updates to a previously selected profile.
