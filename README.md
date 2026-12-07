<img src="assets/icon.svg" width="64" height="64" alt="">

# GitSync

Keep two or more Git server profiles — such as **GitHub**, **Tangled.org**, **Forgejo / Gitea / Codeberg**, and **GitLab** — compared, monitored, and synced from a clean local web workbench.

![GitSync Repository Comparison Matrix (Light)](assets/screenshots/compare-light.png)

<details>
<summary>More screenshots (Dark Mode, Multi-Server Profiles, Telegram Alerts, Sync Activity)</summary>

#### Dark Mode — Comparison Matrix
![GitSync Repository Comparison Matrix (Dark)](assets/screenshots/compare-dark.png)

#### Multi-Server Profiles (GitHub, Tangled.org, Forgejo/Gitea, GitLab)
![GitSync Profiles](assets/screenshots/profiles.png)

#### Telegram Alerts, Drift Monitor & Webhooks
![GitSync Alerts and Settings](assets/screenshots/settings.png)

#### Sync Activity & Ref-Level Logs
![GitSync Sync Activity](assets/screenshots/activity.png)

</details>

## Features

- **Multi-Server Comparison Matrix**: Connect 2, 3, or more git accounts and immediately see repositories that exist on one server but are missing on another, plus branch-level SHA drift across servers (accurately flagging repositories that are simultaneously diverged across two servers and missing on a third).
- **Bulk Rule Assignment & Per-Repository Sync Preferences**:
  - **Bulk Selection**: Select multiple repositories in the matrix and apply a sync rule template in one click.
  - **Direction**: One-way (`A → B`, `B → A`) or **Bidirectional** (`A ↔ B`, fast-forwarding whichever side is behind and safely flagging true divergence conflicts without clobbering).
  - **Branch Scope**: **All branches**, **Main / default branch only**, or **Selected branches** (plus optional tag syncing).
  - **One-Way Mirror Options**: Optional **Prune deleted branches on target** (target default branch is always protected), **Sync default branch** (via GitHub API and Tangled's `org.tangled.git.setDefaultBranch`), and **Force-push** for history rewrites or moved tags.
  - **Auto-Create Missing Repos & Safety Guards**: Automatically provision missing target repositories via each provider's API, warn and block accidental mirroring of private repos onto public-only ATProto hosts like Tangled unless explicitly allowed, detect Git LFS pointers, handle empty repositories gracefully, and classify push errors (protected branches, SSH auth, non-fast-forward, rate limits) into actionable hints.
  - **Dry Run, Live SSE Logs & Scheduling**: Preview planned ref pushes before writing, watch live git output stream in real time, and schedule periodic background syncs.
- **Telegram Alerts & Drift Monitor**: Get notified in Telegram when repositories drift out of sync, hit a branch conflict, fail to sync, or recover back in sync — with 1-click Chat ID auto-detection (`getUpdates`), forum topic support, and anti-spam cooldown deduplication.
- **Incoming Push Webhooks & Portable Config**: Trigger immediate syncs from GitHub/Forgejo/Gitea (`X-Hub-Signature-256`), GitLab (`X-Gitlab-Token`), or custom Tangled webhooks (`POST /api/webhooks/trigger`), and export/import sync rules as portable JSON.
- **Encrypted Local Credential Store**: Tokens, OAuth credentials, ATProto App Passwords, Telegram Bot Tokens, and webhook secrets are stored locally in SQLite encrypted with AES-256-GCM (`0600` local key in `.gitsync/master.key`), and git commands authenticate via ephemeral `GIT_ASKPASS` / per-command headers — never writing secrets into `.git/config`.

## Supported Providers & Authentication

### GitHub (and GitHub Enterprise)
1. **1-Click `gh` CLI Import**: Automatically detects if `gh` is signed in on your machine and imports your session.
2. **Personal Access Token (PAT)**: Classic (`repo`, `read:user`) or Fine-grained token over HTTPS or SSH.
3. **OAuth Device Flow**: Browser device login using a GitHub OAuth Client ID (or `GITHUB_CLIENT_ID` env var).
4. **Read-Only Public**: Inspect and diff public repositories using just a username.

### Tangled.org (ATProto + Knots)
1. **1-Click `tg` CLI Import** ([tgcli.wisp.place](https://tgcli.wisp.place/)): Automatically detects if `tg` is signed in on the host where GitSync runs (supporting both OAuth and app-password `tg` logins, refreshing short-lived access JWTs on demand via `tg auth token`).
2. **ATProto Handle + App Password (Full Sync)**:
   - Resolves your handle (`you.bsky.social`, `you.tngl.sh`, or custom domain) to your DID and Personal Data Server (PDS).
   - Lists repositories via `org.tangled.repo.declaration` (plus legacy `sh.tangled.repo` fallback), resolves each repository's Knot server, and reads `org.tangled.repo.manifest` and `org.tangled.git.refs`.
   - Creates missing repos on your chosen Knot (`org.tangled.repo.createRepo` + `org.tangled.repo.declaration`) and updates default branches via `org.tangled.git.setDefaultBranch`.
   - Pushes over **HTTPS automatically** using short-lived ATProto Service-Auth JWTs (`org.tangled.git.receivePack`), **or over SSH** with a built-in `org.tangled.key.sshKey` manager to register local `~/.ssh/*.pub` keys in one click.
3. **Read-Only Public Handle**: Inspect any public Tangled profile and compare its repos/branches without credentials.

### Forgejo / Gitea / Codeberg & GitLab
- Connect `codeberg.org`, `gitlab.com`, or any self-hosted instance via API token (HTTPS or SSH) or read-only username.

## Quick Start

```bash
npm install
npm run dev
```

- Web UI: `http://localhost:5173`
- API server: `http://127.0.0.1:4170`

### Production Build

```bash
npm run build
npm start
```

### Tests

```bash
npm test
```

## Configuration

| Environment Variable | Default | Description |
| --- | --- | --- |
| `PORT` | `4170` | HTTP server port |
| `HOST` | `127.0.0.1` | Bind address (localhost-only by default for safety) |
| `GITSYNC_DATA_DIR` | `./.gitsync` | Directory for SQLite DB, `master.key`, and bare git mirror cache |
| `GITHUB_CLIENT_ID` | _(unset)_ | Optional default GitHub OAuth App Client ID for Device Flow login |
