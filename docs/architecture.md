# Architecture and extraction decisions

## Reference implementation

The internal reference currently lives in Continuum:

- `scripts/maintenance/edit-sessions.mjs`
- `scripts/maintenance/edit-sessions.md`
- `scripts/startup.mjs`
- `scripts/.dev/tests/edit-sessions.test.mjs`
- `scripts/.dev/tests/edit-sessions-runtime.test.mjs`

The helper, synthetic tests and behavior specification were extracted into this repository. `extraction-source.json` records hashes of the source inputs. No personal notes, vault settings, recovery state or journals were copied. The internal implementation remains in place until an explicitly authorized, validated migration.

## Module responsibilities

The entry point exports a normal top-level Obsidian plugin class. There is no class factory or whole-API injection around the plugin and settings screen.

| Module | Responsibility |
| --- | --- |
| `src/main.mjs` | Export the plugin class for bundling into `main.js`. |
| `src/plugin.mjs` | Own plugin lifecycle, commands, persisted settings and serialized runtime restarts. |
| `src/settings-tab.mjs` | Define native setting groups and validate a draft through the declarative Obsidian settings API. |
| `src/obsidian-runtime.mjs` | Connect editor/vault/window events to the session tracker; coordinate safe desktop quit. |
| `src/session-tracker.mjs` | Maintain sessions, fingerprints, baselines and write-ahead intentions; decide whether a revision is due. |
| `src/note-access.mjs` | Await existing native saves, validate current views and metadata, then write properties through `processFrontMatter`. Never invoke a view save. |
| `src/save-command.mjs` | Wrap the native explicit-save command while preserving its bindings, return values and availability checks. Restore only callbacks still owned by the plugin. |
| `src/note-content.mjs` | Compare semantic content, extract managed metadata and hash fingerprints. |
| `src/note-paths.mjs` | Define eligible Markdown paths and the default excluded folders. |
| `src/settings.mjs`, `src/properties.mjs` | Normalize settings and configured property names. |
| `src/storage.mjs` | Choose device-local namespaces and copy compatible previous-preview state without deleting originals. |
| `src/frontmatter-order.mjs` | Complete enabled property blocks locally while preserving unrelated order and complete manual arrangements. |

The runtime returns `{ stop, complete, pendingPaths }`. `stop()` invalidates writes and detaches listeners synchronously, then returns its checkpoint promise. `complete(path?)` completes safe saved sessions; `pendingPaths()` reports work that must remain journaled. The plugin stops the previous runtime before starting another one.

The session tracker remains a state-owning factory with injected file access, hashing and storage. Its closure keeps queues and recovery state private without requiring Obsidian in the core. The adapter likewise owns its event/timer state per runtime instance. No global singleton owns note sessions.

## Persistence and compatibility

Obsidian's `loadData()` / `saveData()` read and write `<vault>/.obsidian/plugins/revision-marks/data.json`. Obsidian renders and indexes `getSettingDefinitions()`. The tab binds controls to a draft through `getControlValue()` and `setControlValue()`. On `hide()` it calls `applySettings()` once if the normalized settings changed. The runtime completes pending sessions under the previous rules before saving.

Device-local state uses `revision-marks.v2:<vault identity>:<property mapping>` and its `:baselines` companion, isolated from the prototype and synced settings. Timestamp-only mode adds `:off` to its namespace. The refactor retains these keys, comparison versions and journal shapes; it does not migrate notes or reinterpret pending sessions.

Exclusions and all three property names are configurable. Defaults are `created`, `updated`, `revision`. An absent creation value is filled from the final updated value; existing creation metadata is preserved. Native setting groups let Obsidian and themes control layout spacing.

## Test and formatting boundaries

- Session/content tests import the core directly and supply synthetic files, local storage and clocks.
- Runtime and shutdown tests exercise the real adapter and writer with synthetic Obsidian surfaces, including the cleared-view regression and native quit-task ordering.
- Plugin lifecycle/settings tests load the actual bundle with replacement Obsidian APIs. Only `createRuntime()` is replaced for isolated lifecycle checks; production classes stay top-level.
- Save-command tests verify callback ownership, native failure handling, original return identity and side-effect-free availability checks.
- dprint and its JavaScript formatter plugin are pinned as development dependencies, with the plugin loaded locally from `node_modules`. `dprint.json` enforces Allman braces for functions, methods and classes while leaving control-flow braces on the same line. `npm run check` checks formatting, builds the bundle and runs tests. Only the three deployable artifacts enter the vault.

Static tests do not establish live desktop/mobile event behavior. No runtime dependency or new save mechanism was introduced by separating these modules.

## Decisions to retain

- Hash semantic content; do not put note text into recovery storage.
- Preserve the existing meaning of unchanged content and complete undo.
- Treat explicit save differently from autosave.
- Use local file mtime only after content comparison and managed-field checks.
- Establish initial fingerprints without mass-stamping the vault.
- Pace initial indexing and subsequently inspect only missing/changed file stats.
- Serialize completion and handle duplicate lifecycle events idempotently.

## Decisions requiring validation

- The prototype wraps the internal `editor:save-file` command because no public post-save event was identified. Confirm compatibility and a safe failure mode.
- Retained localStorage has explicit namespacing and format versions. Size limits, recovery UI and an explicit internal-helper-state migration remain future work; do not silently import that state.
- Validate multiple windows, dirty editor buffers, Properties/Bases changes and mobile activity transitions on real clients.
- Define conflict visibility and recovery commands before exposing unresolved journal entries to general users.
- Establish supported Obsidian versions and acceptable mobile startup overhead.
- Design completion actions only after the core is stable; a generic action system is not part of the initial extraction.

## File renames

Sessions and baselines move synchronously with vault rename events. In-flight observations retain a location reference; journal serialization takes the current map key, so an older hash result cannot restore the previous path. Completion rechecks the location after asynchronous reads and hashes before writing metadata.

Optional rename counting records a small pending marker (path, event time and generation) even before a content baseline exists. It contains no note text. The write-ahead intent includes that generation, allowing recovery to distinguish an already applied rename from a later rename. File renames and moves join the editing session; folder renames relocate existing work without creating revisions.

## Reading view and link-update attribution

Reading views do not keep an editing session active. Workspace layout events schedule normal, cancellable completion; an active source view of the same note still defers completion. Guarded IO waits for native persistence and ignores hidden editor text in reading mode, while retaining dirty/detached-view checks. Native Properties writes in reading view are observed like other file changes.

`link-updates.mjs` is used only when automatic link revisions are disabled. It uses public metadata-cache references and rename events, validates reference offsets against the observed text, then compares a content hash with link targets normalized plus ordered hashes of the resolved target paths. A known rename must explain every target change; aliases, headings, prose and unrelated properties remain meaningful. Cached metadata catches up before normal link-update completion. Only fingerprints are persisted; note text and link text are not journaled. Transient attribution expires after 60 seconds and is not recovered across app restarts. If proof is incomplete, completion counts conservatively rather than suppressing an unknown edit. Enabling automatic-link revision counting bypasses this additional fingerprint work. Default timestamp-only decisions are stored with the session and write intention; genuine edits joining a pending session supersede that policy. The note-access adapter preserves the counter property (including its absence) during such writes.
