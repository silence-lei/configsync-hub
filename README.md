# ConfigSync Hub

English | [中文](README.zh.md)

Configure once, apply everywhere. ConfigSync Hub keeps one authoritative copy of your `.obsidian` configuration in a central **Hub** and distributes it to any number of vaults.

> Repository: <https://github.com/silence-lei/configsync-hub> | Download: [Releases](https://github.com/silence-lei/configsync-hub/releases)

---

## Installation

**Option 1: Community plugin directory** (after approval)

`Settings → Community plugins → Browse → search "ConfigSync Hub" → Install → Enable`.

**Option 2: Manual install**

Download `main.js`, `manifest.json` and `styles.css` from the latest [Release](https://github.com/silence-lei/configsync-hub/releases), put them into `<vault>/.obsidian/plugins/configsync-hub/`, restart Obsidian and enable the plugin.

**Option 3: BRAT**

Install [BRAT](https://github.com/TfTHacker/obsidian42-brat), choose `Add beta plugin` and enter `silence-lei/configsync-hub`.

> Note: an unrelated plugin named `config-sync` also exists in the community directory. This plugin's id is `configsync-hub`.

---

## Quick start (3 minutes)

1. **Set the Hub**: `Settings → ConfigSync → Hub`, pick an empty directory **outside every vault** (a cloud drive or Syncthing folder works well).
2. **Initialize the Hub**: click "Initialize Hub from this vault" to push this vault's plugins, themes, CSS snippets, hotkeys and settings into the Hub.
3. **Add target vaults**: open the `Targets` tab, click "Add" for a discovered vault or enter a path manually, then enable the toggle on that row.
4. **Sync**: run `ConfigSync: Sync configuration to all target vaults` from the command palette.

To onboard a new vault: install the plugin, set the Hub path, run `ConfigSync: Pull from Hub to this vault`, then restart Obsidian.

---

## Sync model

```
        ┌─────────────┐
        │  Hub         │  manifest.json + config/ + backups/
        └──────┬───────┘
       push ↙   ↘ pull
   ┌────────┐  ┌────────┐  ┌────────┐
   │ Vault A│  │ Vault B│  │ Vault C│
   └────────┘  └────────┘  └────────┘
```

- The Hub is the single source of truth; vaults never sync to each other directly.
- **One-way distribution**: Hub → vault. Two-way sync and conflict resolution are not part of v0.1.
- **Incremental**: files are compared by SHA-256 fingerprints, so only changed files are copied. Each vault caches fingerprints in `state.json`, so unchanged files are not re-read.

---

## What gets synced (defaults)

| Content | Default | Notes |
| --- | --- | --- |
| Community plugin files `plugins/*/` | ✅ | Includes `main.js`, `manifest.json`, `styles.css` |
| Plugin settings `plugins/*/data.json` | ✅ | Can be disabled per category or per plugin |
| Themes `themes/*/` | ✅ | |
| CSS snippets `snippets/*/` | ✅ | |
| Appearance `appearance.json` | ✅ | |
| Enabled plugin list `community-plugins.json` | ✅ | |
| Core plugin toggles `core-plugins.json` | ✅ | |
| Core plugin data (other root `*.json`) | ✅ | Templates, daily notes, bookmarks, etc. |
| Hotkeys `hotkeys.json` | ✅ | |
| App settings `app.json` | ⬜ | Attachment folders often differ per vault |
| Graph settings `graph.json` | ⬜ | |
| Workspace layout `workspace*.json` | ❌ never | Would overwrite each vault's layout |
| This plugin's own `plugins/configsync-hub/` | ❌ never | Each vault needs different targets |

Exclusion rules (Content tab):

- **Plugin list**: every plugin found in the Hub and the current vault, with per-plugin toggles, search and select all/none (everything is synced by default).
- **Excluded plugins**: plugin ids such as `dataview`; equivalent to switching the plugin off in the list.
- **Excluded paths**: glob patterns with `*` / `**`, for example `plugins/*/data.json` or `themes/**/*.css`.
- **Delete target files missing from the Hub**: off by default, so the plugin only adds and overwrites.
- **Per-vault rules** (Targets tab → Rules): override category toggles and add extra excluded plugins/paths for a single vault; the Content tab also offers one-click presets (exclude all data.json / plugins + themes / appearance + snippets).
- **Plugin version checks**: when a target vault has a newer plugin version than the Hub, the sync preview warns about the downgrade; enable "Skip plugins that would be downgraded" in Advanced to leave such plugins untouched.

---

## Cloud sync (cross-device)

The Hub is a local directory. To keep several devices in sync, it is packed into a snapshot zip and stored in the cloud:

```
Device A: vault → Hub → cloud snapshot      Device B: cloud snapshot → Hub → vaults
```

A snapshot is just two files: `configsync-hub.zip` (the Hub's `config/` plus `manifest.json`) and a matching `.meta.json` with version, timestamp and size. Pulling compares the meta file first, so an identical version is a no-op.

| Provider | Credentials | Notes |
| --- | --- | --- |
| GitHub | Personal Access Token (repo scope) | Writes to a private repository; no local git needed |
| GitLab | Access Token (api scope) | Self-hosted instances supported |
| Gitea | Access Token | Self-hosted instances supported |
| Google Drive | OAuth (your own Client ID) | Uses the hidden app data folder by default |
| OneDrive | OAuth (Azure app registration) | Stored in the OneDrive app root |
| WebDAV | Account + app password | Nextcloud, ownCloud, etc. |
| Local folder / sync drive | None | The desktop client handles uploading |

Usage: `Settings → ConfigSync Hub → Cloud sync` → add a remote → enter credentials → "Test connection" → "Push to cloud". On other devices, configure the same remote and click "Pull from cloud".

- Multiple remotes can be configured; enable only the ones you need.
- "Check cloud on startup" and "Push to cloud after pushing to Hub" are both off by default.
- Before pulling, the local Hub is archived to `<Hub>/remote-backups/` (latest 5 kept).
- If the version matches, pulling does nothing. Use "Force pull (ignore version)" when the local Hub was damaged without a version bump.
- ⚠️ Credentials are encrypted with the OS secure storage (Electron `safeStorage`) before being written to the plugin's `data.json`; if unavailable they are encrypted with a machine-bound key (re-authorize after moving machines). Do not configure them on a shared or untrusted machine.

---

## Permissions and privacy

### Filesystem access (outside the current vault)

Cross-vault sync is the core feature, which means this plugin **reads and writes paths outside the current vault**:

| Location | Access |
| --- | --- |
| Hub directory (chosen by you, usually outside any vault) | Read + write: `config/`, `backups/`, `exports/`, `remote-cache/`, `remote-backups/`, log |
| Other vaults' `.obsidian/` | Read + write, overwritten from the Hub (backed up first) |
| Each vault's `.obsidian/configsync-hub-backups/` | Write: backup zips |
| Each vault's `.obsidian/configsync-hub/state.json` | Write: incremental fingerprints |
| Obsidian's global registry `obsidian.json` | **Read only**, used to discover registered vaults |

- **Your notes are never read, copied or uploaded.** Only configuration files under `.obsidian` are handled.
- Every target vault is backed up before it is overwritten.
- The directory picker may invoke a native system dialog (macOS `osascript`, Windows PowerShell, Linux `zenity`), only when you click "Browse".

### Network access

**Fully offline by default.** Without a configured cloud remote, the plugin makes no network requests and every feature works.

Requests are made only after you add and enable a remote in the Cloud sync tab:

| Remote | Endpoints | Data sent |
| --- | --- | --- |
| GitHub | `api.github.com` | PAT (Bearer), snapshot zip (base64), meta |
| GitLab | `gitlab.com` or your self-hosted instance | Access token, snapshot zip, meta |
| Gitea | `gitea.com` or your self-hosted instance | Access token, snapshot zip, meta |
| Google Drive | `accounts.google.com`, `oauth2.googleapis.com`, `www.googleapis.com` | OAuth code/token, snapshot zip, meta |
| OneDrive | `login.microsoftonline.com`, `graph.microsoft.com` | OAuth code/token, snapshot zip, meta |
| WebDAV | The server address you enter | Account + app password (Basic), snapshot zip, meta |
| Local folder / sync drive | No network requests | Local file writes only |

- Only two files are uploaded: `configsync-hub.zip` and `configsync-hub.meta.json`. **No note content.**
- Google Drive and OneDrive authorization starts a **temporary** HTTP listener on `127.0.0.1:53682` with callback path `/callback` (port configurable; register `http://127.0.0.1:<port>/callback` as the redirect URI) and closes it as soon as the token is received.
- Credentials are encrypted with the OS secure storage (Electron `safeStorage`) before being stored in `data.json`; if unavailable a machine-bound key is used (re-authorize after moving machines). Avoid configuring them on shared machines.
- **No telemetry, no analytics, no crash reporting.**
- To go fully offline, disable or remove every cloud remote.

---

## Backup and restore

- Before a target vault is overwritten, its `.obsidian` is archived to `<vault>/.obsidian/configsync-hub-backups/`.
- The latest 10 backups are kept by default; this is configurable.
- One-click restore also backs up the current state first.
- Restore is overwrite-style by default. Enable `Backup & restore → Delete files added after the backup` for a point-in-time restore.
- Export / import zip is available for sharing a configuration or bootstrapping a new vault, even without a Hub.

---

## Commands

| Command | Action |
| --- | --- |
| ConfigSync: Sync configuration to all target vaults | Hub → every enabled target vault |
| ConfigSync: Pull from Hub to this vault | Hub → the currently open vault |
| ConfigSync: Push this vault to Hub | Current vault → Hub, config version +1 |
| ConfigSync: Preview diff with Hub | Dry run listing files that would be written |
| ConfigSync: Back up this vault | Backup only, no sync |
| ConfigSync: Restore this vault from backup | Pick a historical backup zip |
| ConfigSync: Push Hub to all clouds | Upload the snapshot to every enabled remote |
| ConfigSync: Pull Hub from all clouds | Replace the local Hub from a remote snapshot |
| ConfigSync: Open settings | |

---

## Directory layout

**Hub**

```
<Hub>/
├── manifest.json      # File list (path / sha256 / size / mtime / plugin version)
├── config/            # Authoritative copy of .obsidian
├── backups/           # Historical manifest archives
├── exports/           # Exported configuration zips
├── remote-cache/      # Meta from the last cloud sync
├── remote-backups/    # Hub backups taken before pulling from cloud
└── configsync-hub.log # Sync log
```

**Each vault**

```
<vault>/.obsidian/
├── configsync-hub/state.json          # Last synced version and file fingerprints
└── configsync-hub-backups/            # Timestamped backup zips
```

---

## Development

```bash
npm install
npm run dev        # esbuild watch, writes main.js
npm run build      # Type check + production build (minified)
npm run typecheck  # Type check only
npm run lint       # Publish compliance checks (Obsidian rules, layering, manifest)
npm test           # Compile and run unit tests (33 cases)
```

Release (GitHub Actions is configured in `.github/workflows/release.yml`):

```bash
# 1. Keep the version in sync across manifest.json / package.json / versions.json
npm run lint && npm test && npm run build
git tag 0.2.7 && git push origin 0.2.7   # tag must equal manifest.json version exactly, no leading v
```

A release must contain three separate files: `main.js`, `manifest.json` and `styles.css` (a source zip does not count). For the first community submission the repository must be public, include README.md and LICENSE, and have a published (non-draft) release.

Install into a vault for testing:

```bash
npm run build && npm run install:vault -- "/path/to/vault"
# Running without arguments lists the vaults registered on this machine
```

Code layering:

| Directory | Responsibility | Depends on Obsidian |
| --- | --- | --- |
| `src/core/` | Manifest, rules, planner, engine, backup, zip, hashing | ❌ Fully decoupled and unit-testable |
| `src/platform/` | Node fs, vault registry, logging, timers, adapters | Adapter only |
| `src/ui/` | Six settings tabs, modals, directory picker | ✅ |
| `scripts/` | `install:vault` installer and `lint` checks | ❌ |
| `src/i18n/` | Chinese and English strings | ❌ |

Every platform-specific or internal API (`FileSystemAdapter.getBasePath()`, the `obsidian.json` registry, Electron dialogs) lives in `src/platform/`, so a breaking internal API only needs a change in one place.

**Tests** cover path classification and exclusion rules, the incremental planner, SHA-256 (pure TS implementation checked against Node crypto), the built-in zip round trip, and the full sync flow against an in-memory filesystem plus the real filesystem (acceptance cases AC-01 to AC-06).

---

## Scope

### Implemented

- **FR-101~105** Hub management: any directory as Hub, initialize from the current vault, manifest with plugin versions, atomic writes, health check.
- **FR-201~202/204** Vault discovery (cross-platform registry plus manual paths), status display (consistent / behind / unavailable).
- **FR-301~303/308** Full and single-vault sync, incremental updates, failure isolation and summary report.
- **FR-307** Dry-run preview before syncing.
- **FR-501~505** Automatic backups, retention, one-click restore, export/import zip.
- **FR-601~603** Category toggles, whole-plugin exclusion, glob path exclusion, quick presets.
- **FR-604** Per-vault override rules (categories, excluded plugins and paths), plugin version diff warnings and optional skip on downgrade.
- **FR-701~704** Six-tab settings UI, nine commands, result notices with details, sync log.
- **Cloud sync** Hub snapshot packing/unpacking, GitHub/GitLab/Gitea/Google Drive/OneDrive/WebDAV/local folder, OAuth PKCE, startup check.
- **FR-304/305/306** Startup check, automatic push (polling plus debounce), scheduled sync.
- **NFR** Atomic writes, fully offline by default, i18n (Chinese/English), unit-testable core.

### Not implemented (prioritized in the requirements document)

- **FR-203** Target vault groups (P1).
- **FR-401~403** Two-way sync and conflict resolution (v1.x).
- Full mobile support (v2.0): the mobile sandbox cannot read or write other vaults, so only export/import zip or a Hub inside a synced folder works.
- Hub version tree and arbitrary version rollback (open question 3).

### Known limitations

1. If a target vault is open in another Obsidian window, Obsidian may keep old configuration cached. Restart that vault after syncing; the plugin shows a reminder.
2. Some plugins store absolute machine paths in `data.json`, which break across vaults. Use exclusion rules for those.
3. Auto-discovered vaults are disabled by default to avoid accidental writes.
4. Synced plugin files (`main.js`) bypass Obsidian's own update verification. Prefer Obsidian's plugin update mechanism where possible.
5. Cloud sync replaces the whole snapshot rather than merging per file: if both sides changed, the later pull overwrites the local Hub. A simple "edit on one device → push → pull on the others" flow is recommended.

---

## License

[MIT](LICENSE) © silence-lei
