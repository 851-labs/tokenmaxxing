<div align="center">
  <a href="https://tokenmaxxing.sh"><img src="apps/www/public/apple-touch-icon.png" width="96" height="96" alt="tokenmaxxing.sh"></a>
  <h1><b><a href="https://tokenmaxxing.sh">tokenmaxxing.sh</a></b></h1>
  <p>
    The best place to track token usage<br>
    A local CLI, built on ccusage, that syncs your token usage with everyone else.
  </p>
</div>

<div align="center">
  <a href="https://tokenmaxxing.sh">
    <img src="https://img.shields.io/website?url=https%3A%2F%2Ftokenmaxxing.sh&label=tokenmaxxing.sh&style=flat" alt="tokenmaxxing.sh">
  </a>
  <a href="https://www.npmjs.com/package/@851-labs/tokenmaxxing">
    <img src="https://img.shields.io/npm/v/%40851-labs%2Ftokenmaxxing?label=npm&style=flat" alt="npm version">
  </a>
  <a href="https://www.npmjs.com/package/@851-labs/tokenmaxxing">
    <img src="https://img.shields.io/npm/dm/%40851-labs%2Ftokenmaxxing?label=downloads&style=flat" alt="npm downloads">
  </a>
  <a href="https://github.com/851-labs/tokenmaxxing">
    <img src="https://img.shields.io/github/stars/851-labs/tokenmaxxing?style=flat" alt="GitHub stars">
  </a>
  <a href="https://discord.gg/4UXtXAfHrn">
    <img src="https://img.shields.io/badge/Discord-5865F2?logo=discord&logoColor=white&style=flat" alt="Join the tokenmaxxing Discord">
  </a>
  <a href="LICENSE">
    <img src="https://img.shields.io/badge/License-MIT-blue?style=flat" alt="MIT License">
  </a>
</div>

<br>

<div align="center">
  <a href="https://tokenmaxxing.sh">
    <img src="docs/screenshots/profile.png" alt="tokenmaxxing profile dashboard with usage stats and daily spend">
  </a>
</div>

## Installation

```bash
npm install -g @851-labs/tokenmaxxing@latest
tokenmaxxing bootstrap
```

`bootstrap` signs you in, syncs the usage already on your machine, optionally
installs automatic syncing, and opens your public profile. On Linux without
a systemd user manager, decline automatic syncing during setup and follow
[Linux without systemd](#linux-without-systemd).

## How it works

tokenmaxxing uses [ccusage](https://ccusage.com/) to read local coding-agent
usage, turn it into daily token and API-equivalent spend totals, and sync those
aggregates to your public profile. The leaderboard lets you compare spend or
tokens over the last 7 days, 30 days, or all time.

Sync is idempotent and profiles aggregate across devices, so you can run
`tokenmaxxing bootstrap` on every machine and sync as often as you like.

## Supported agents

- Claude Code
- OpenAI Codex
- OpenCode
- Gemini CLI
- GitHub Copilot CLI
- Hermes
- Pi
- Oh My Pi
- Grok Build CLI
- Antigravity
- ZCode
- Amp
- Qwen Code
- Kimi CLI
- Kilo Code
- Goose
- Droid
- Codebuff
- OpenClaw
- Capy

Agents stored outside their default location are found through the same
environment variables ccusage reads (for example `CODEX_HOME`, `GROK_HOME`, or
`AMP_DATA_DIR`; see ccusage's
[environment variables](https://ccusage.com/guide/environment-variables)).

Oh My Pi is read with ccusage's Pi parser, pointed at OMP's own sessions:
`~/.omp/agent/sessions` and every named profile under `~/.omp/profiles/`,
following `PI_CONFIG_DIR` and an existing `$XDG_DATA_HOME/omp` like OMP does.
Pi and Oh My Pi never count each other's sessions: OMP ignores `PI_AGENT_DIR`,
and Pi skips any `PI_AGENT_DIR` entry that points at OMP's sessions.

Capy usage is not stored in local logs, so the CLI reads it from Capy's usage
API. Create an API key in Capy under **Settings → API** and set `CAPY_API_KEY`
before syncing. `CAPY_USER_ID` optionally limits a shared organization's usage
to one member, and `CAPY_API_URL` overrides the API base URL. Capy reports usage
in UTC day buckets. Without `CAPY_API_KEY`, the Capy source is skipped unless
you name it explicitly with `--sources capy`.

## Usage

```bash
tokenmaxxing sync                         # Sync all local usage
tokenmaxxing sync --dry-run               # Preview exactly what would be sent
tokenmaxxing sync --since 2026-01-01      # Only sync usage on or after a date
tokenmaxxing sync --sources claude,codex  # Only sync selected agents

tokenmaxxing service install              # Sync automatically every 5 minutes
tokenmaxxing service status               # Show service health and the last run
tokenmaxxing service doctor               # Check auth, scheduler, locks, and logs (exit 1 on a problem)

tokenmaxxing whoami                        # Show the signed-in account
tokenmaxxing upgrade                       # Upgrade the CLI and refresh the service
tokenmaxxing logout                        # Revoke this device's CLI token
```

The background service schedules a self-updating runner every five minutes
with launchd on macOS, a systemd user timer on Linux, or Task Scheduler on
Windows. Linux installs check that `systemctl --user` can reach the user
manager before writing service files.

Custom agent log roots (`CLAUDE_CONFIG_DIR`, `CODEX_HOME`, `OPENCODE_DATA_DIR`,
`GEMINI_DATA_DIR`, `COPILOT_HOME`, `COPILOT_OTEL_FILE_EXPORTER_PATH`,
`HERMES_HOME`, `PI_AGENT_DIR`, `GROK_HOME`, `ANTIGRAVITY_DATA_DIR`, `ZCODE_HOME`,
`AMP_DATA_DIR`, `QWEN_DATA_DIR`, `KIMI_DATA_DIR`, `KILO_DATA_DIR`,
`GOOSE_PATH_ROOT`, `DROID_SESSIONS_DIR`, `CODEBUFF_DATA_DIR`, `OPENCLAW_DIR`,
`PI_CONFIG_DIR`, `XDG_DATA_HOME`, `XDG_CONFIG_HOME`) are captured from
your shell when you run `tokenmaxxing service install` or
`tokenmaxxing service repair`; rerun one of those after changing them, and
`tokenmaxxing service doctor` warns when they drift. `CAPY_API_KEY`,
`CAPY_API_URL`, and `CAPY_USER_ID` are captured the same way for the Capy
source. Without `HERMES_HOME`, both
`sync` and the service read the default Hermes root plus every named profile
under `~/.hermes/profiles/`.

### Linux without systemd

Run `tokenmaxxing service install --backend manual` to install the wrapper and
self-updating runner. If an earlier install left systemd units behind, run
`tokenmaxxing service uninstall` first. Your login stays in place.

Schedule the printed wrapper path every five minutes as the same user.
For cron (including a cron daemon managed by OpenRC), add this line with
`crontab -e`, adjusting the path if you use a custom config directory.

```cron
*/5 * * * * "$HOME/.config/tokenmaxxing/tokenmaxxing.sh"
```

For runit, put the following executable `run` file in a service directory
watched by your user's `runsvdir`, such as `~/service/tokenmaxxing-sync/run`.
After each sync, the process sleeps for five minutes before runit restarts it.

```sh
#!/bin/sh
"$HOME/.config/tokenmaxxing/tokenmaxxing.sh" || true
exec sleep 300
```

`service doctor` checks the wrapper and runner. Only your scheduler can tell
you whether the job is enabled, so check the last successful sync with
`tokenmaxxing service status`. Repair and upgrades preserve manual mode.
Remove the external job yourself when uninstalling or switching back to systemd.

## Privacy

Only daily aggregates are uploaded: date, model name, agent name, token counts,
and API-equivalent cost. tokenmaxxing never uploads prompts, file paths, project
names, code, or session content. Preview the exact payload anytime with
`tokenmaxxing sync --dry-run`.

Profiles and leaderboard totals are public. Device hostnames are visible only
to you in settings and your per-device breakdown. CLI tokens do not expire
automatically; revoke one with `tokenmaxxing logout` or from
[settings](https://tokenmaxxing.sh/settings).

## Development

Use Bun 1.4.4 and Node.js 24.18.0 (the CI runtime). Vite+ is installed locally;
no global CLI installation is required.

```bash
bun install --frozen-lockfile
bun run dev          # Start the Alchemy development environment
bun run check        # Check formatting, lint rules, and types
bun run test         # Run all test projects
bun run build        # Build workspaces in dependency order
bun run fmt:fix      # Format files
```

Shared formatting, linting, and test settings live in the root
`vite.config.ts`; the web app keeps its framework plugins in `apps/www/vite.config.ts`.
`bun run check` includes TypeScript diagnostics through `lint.options.typeCheck`.
Builds use Vite Task caching. Checks, tests, and database generation are uncached.
Run tests from the repository root. To run one project, use
`bun run vp test --project cli` (or `api`, `www`, `api-contract`, or `db`).
Use `bun run vp test watch --project cli` for watch mode.

Vite+ pins its bundled tools. Keep the `vite` catalog alias and override aligned
with the `vite-plus` version so framework plugins and Alchemy use the same Vite core.
The root Vitest 5 dependency satisfies Alchemy's `@effect/vitest` peer; our tests
import `vite-plus/test` and run on Vite+'s bundled Vitest version.

## Support

Join the [Discord](https://discord.gg/4UXtXAfHrn), follow
[@pondorasti](https://x.com/pondorasti), or
[open an issue](https://github.com/851-labs/tokenmaxxing/issues).
If you like tokenmaxxing, please consider giving the project a star.

## License

This project is released under the [MIT License](LICENSE).

[![tokenmaxxing.sh](docs/ember-banner.jpg)](https://tokenmaxxing.sh)
