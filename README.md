# Revision Marks

**Requires Obsidian 1.15.0 or newer.**

Update timestamps and optional revision counts at the end of a meaningful editing session. Revision Marks compares actual content and waits until you leave a note, switch to reading view or explicitly save, keeping metadata writes out of your typing flow. Unchanged content and complete undo produce no update.

> [!IMPORTANT]
> **Sync can run before a session ends.** This applies to Obsidian Sync, folder sync tools and Git.
>
> - **While editing**, an automatic sync or commit can pick up the saved text before Revision Marks updates the properties.
> - **When switching apps on mobile**, the sync tool can start before Obsidian finishes writing the properties.
>
> With the default settings, a receiving device running Obsidian can count that intermediate version as another edit if both `updated` and `revision` still match its last known values. If either value has changed, Revision Marks normally accepts the incoming version without another increment. For manual sync, let Obsidian save the notes and run **Complete all sessions** before syncing.

## URL

https://obsidian.md/plugins?id=revision-marks

## Features

- Track editor, Properties, Bases and external changes to Markdown notes.
- Configure the `created`, `updated` and `revision` property names; turn counting off if preferred.
- Fill an absent creation timestamp without replacing an existing value.
- Complete saved sessions on desktop quit and when Obsidian loses focus on mobile. Recover unfinished work when the app returns or restarts.
- Preserve unrelated frontmatter and manually arranged complete property blocks.

## Installation

Manual installation:

1. Download `main.js`, `manifest.json` and `styles.css` from the [latest release](https://github.com/committed-sins/obsidian-plugin-revision-marks/releases/latest).
2. Place them in `<vault>/.obsidian/plugins/revision-marks/`.
3. Reload Obsidian and enable **Revision Marks** in Community plugins.

Disable other automatic writers of these properties first. Existing notes are not bulk-stamped or renamed. Test disposable notes before using a working vault. See the [manual test guide](docs/testing.md).

## Settings

**Revision tracking:** Counter is the default; Off updates timestamps only and leaves existing revision values untouched. Property names are configurable, including `updated_count` for an existing counter. “Count file renames as revisions” is on by default. “Count automatic link updates as revisions” is off by default: confirmed automatic link rewrites update the timestamp without changing or inserting a revision counter; uncertain attribution or additional content edits still count. Folder renames do not create revisions in the renamed notes themselves. New notes start at revision 0 by default; their first content edit becomes 1. Initialization waits for a safe session boundary. The starting value is configurable; missing counters on existing notes use that value at their next completed change. Existing counters continue with +1. Explicitly saved settings are preserved. Closing the settings tab saves changes after attempting to complete pending sessions under the previous settings.

Hidden/system folders (such as `.obsidian`, `.trash` and `.git`) and the configured Obsidian configuration folder are always ignored. During one-time setup, the configured attachment-folder rule is added if missing, including to existing exclusion lists: a fixed `attachments` folder excludes that root folder, while `./_assets` becomes `**/_assets` and matches that folder at any depth. Root/same-folder attachment locations add no exclusion. Each folder entry includes its descendants; a trailing `/` is optional. User-defined exclusions are retained. Setup completion is saved so a later deliberate removal is respected. Add your template folder if template source files should not be tracked; unrendered Templater expressions in frontmatter are deferred automatically.

**Complete current session**, **Complete all sessions** and explicit **Save current file / Ctrl+S** finish changed sessions. **Complete all sessions** reports how many notes were updated and lists pending paths. Autosave alone does not. On mobile, switching apps also triggers completion.

**External changes** is saved with the vault settings in the plugin data.json. Devices that sync this file use the same policy when the plugin loads. **Track only while Obsidian is open** (default) accepts changes already present at startup as the new baseline, leaving both fields untouched. Live file events include indirect edits from Tasks, Bases and Properties. Obsidian does not identify the writer, so a pull while Obsidian is running can also count. **Always track** also catches up at startup using the local file modification time, which can reflect a pull. **Never track** accepts file changes of unknown origin as the new baseline. Obsidian reports some Properties and Bases edits through the same file events as external programs. Already recorded editor sessions are still recovered in all modes.

Unattributed live file changes wait up to five seconds for incoming properties before automatic completion. Explicit saves, session commands and app exit or backgrounding can finish sooner. A slower sync can still cause an extra update. If both content and managed properties differ from a pending local edit, Revision Marks keeps the session pending. A new edit starts from the version now visible in the editor.

## Activity log

Click **Show activity log** in the plugin settings or run **Revision Marks: Show activity log** from the command palette to see the last 500 events on this device for this vault. The log shows metadata writes, waiting periods, accepted incoming changes and deferred sessions. Each entry lists the time, reason and note path with details indented below. The log stays in device storage outside the vault.

## Report a problem

Please [open an issue](https://github.com/committed-sins/obsidian-plugin-revision-marks/issues/new) with your Obsidian/plugin versions, platform and steps to reproduce.

## Development

Node.js 22+: run `npm ci`, then `npm run check` for formatting, build and tests. Use `npm run format` for the configured Allman style.

[Architecture](docs/architecture.md) · [Property rules](docs/properties.md) · [Development and compatibility](docs/development.md)

## License

[MIT](LICENSE) · Copyright © 2026 Michael J. Stallinger
