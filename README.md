# Arul's Pi config

A [Pi](https://github.com/earendil-works/pi) coding agent setup that works as one Pi package. It holds the extensions I wrote, the third-party Pi packages I use (pinned in one lockfile), agent profiles, default settings, and a Nix flake that builds the whole thing.

```text
extensions/   Pi extensions, one directory each, tests next to the code
config/       Defaults copied into ~/.pi/agent: settings, AGENTS.md, keybindings, agent profiles
bin/          Executables: `pi` launcher, `agy-pi`, `pi-agy-review`, `agy-skip-permissions`
lib/          Code shared by extensions and executables (hydration, launcher, agy helpers)
patches/      Build-time patches for the Pi bundle (see below)
scripts/      `install.ts` and `update.ts`
test/         Shared test support and repository consistency checks
flake.nix     Nix package, checks, and dev shell
package.json  The single manifest: Pi package entry, pinned dependencies, scripts
```

## Install

### Nix

```bash
nix run github:arulagrawal/pi            # run once
nix profile install github:arulagrawal/pi
nix run github:arulagrawal/pi -- --agent-dir /tmp/pi-sandbox
```

On launch the `pi` wrapper hydrates the agent directory (`~/.pi/agent`, `$PI_CODING_AGENT_DIR`, or `--agent-dir`). It adds this package and the bundled Pi packages to `settings.json`, keeps every setting and package you added, and copies the files in `config/` unless you edited them. Supported systems: `x86_64-linux`, `aarch64-linux`, `aarch64-darwin`.

### From a checkout

```bash
git clone https://github.com/arulagrawal/pi && cd pi
npm run install:agent
```

This runs `npm ci`, links `~/.local/bin/pi` to `bin/pi`, and hydrates `~/.pi/agent` the same way the Nix wrapper does. The `pi` it installs is the Pi version pinned in `package-lock.json`. Keep `~/.local/bin` on `PATH`.

Both paths use the same launcher (`bin/pi`), so a checkout and the Nix package behave the same.

### Sign in to providers

- **Claude (`claude-bridge`):** run `claude auth login`.
- **Antigravity (`antigravity`):** make sure local `agy` is logged in.
- **Codex:** run `/login openai-codex` inside Pi and `codex login` in your shell.
- **CLIProxyAPI keys:** run `/login`, choose **CPA**. See [extensions/cpa](extensions/cpa/README.md).

Consumer subscription logins must not go behind CLIProxyAPI. See [docs/ban-safety.md](docs/ban-safety.md).

## Extensions

| Directory | What it does |
| --- | --- |
| [`cpa`](extensions/cpa/README.md) | `/login` flow for CLIProxyAPI keys, one `cpa-<label>` provider per key, `/cpa-refresh`, `/cpa-status`, `/cpa-remove` |
| `model-picker` | Provider-grouped model picker on `Ctrl+L`, `/models`, and `/model`. `Ctrl+S` saves the default. Hides superseded and dated model versions unless you pass `--all` |
| `modes` | `normal`, `poteto`, and `plan` modes on `Shift+Tab`, `/mode`, `/poteto`, `Ctrl+Alt+O`, and `--poteto`. Routes plan mode to Antigravity's native plan mode on `antigravity/*` models |
| `effort` | `/effort [level]` with a picker limited to the levels the model supports |
| `session-defaults` | `/new` keeps the model, effort, and mode you had |
| `statusline` | One-line footer with directory, branch, model, effort, mode, 5h and weekly quota timers, and context use. `/usage` shows details |
| `tool-calls` | Unboxed tool calls (`● Ran (...)`), consecutive calls folded into one line, `Ctrl+O` to expand into a command list where clicking one row shows its output |
| `bash-cwd` | Tells the model bash already runs in the session cwd, so it stops prefixing commands with `cd <cwd>` |
| `message-delivery` | `Enter` queues until the turn ends, `Ctrl+Enter` delivers at the next tool boundary, `Ctrl+Q` interrupts and sends now. Pending rows say so, and the model is told when a message was delayed |
| `pasted-images` | The `>` prompt, `[pasted image N]` chips for pasted image paths, and the `/model` hook that opens the picker |
| `thinking-collapse` | Collapses thinking blocks behind one label |

The footer looks like this:

```text
● pi (main*) | claude-sonnet-5-5 (medium) NORMAL | 5h 32% (2h24m) · wk 27% (5d) · ctx 0%
```

Quota comes from rate-limit response headers for `claude-bridge` and from `x-codex-*` response headers for `openai-codex`. `antigravity` exposes none over ACP.

### Third-party Pi packages

Every entry in `dependencies` of [package.json](package.json) is a Pi package that the launcher loads from `node_modules`.

| Package | Role |
| --- | --- |
| `pi-antigravity-thin-client`, `pi-agy-subagent` | Antigravity as a provider and `agy_run` for delegation |
| `pi-claude-bridge` | Claude through the official Agent SDK |
| `codex-plugin-pi` | `/codex-review` and `/codex-rescue` through the local `codex` CLI |
| `pi-web-access` | Web search, page fetch, PDF text |
| `pi-subagents` | Foreground and background child agents |
| `@narumitw/pi-plan-mode` | Read-only plan mode |
| `pi-cached-compaction` | Compaction that reuses the prompt cache |
| `pi-ask-question-lite` | Structured `ask` tool |
| `@leo-alvarenga/pi-todo-list` | `todo` tool and panel |

## Defaults

[config/settings.json](config/settings.json) sets `claude-bridge/claude-sonnet-5-5` at `medium` effort, collapsed thinking, idle cache warming, cache-miss notices, compaction (`16384` reserve, `20000` recent), and retries (`maxRetries: 3`, provider retries `0`). Your own settings win over these defaults. [config/keybindings.json](config/keybindings.json) frees `Shift+Tab` and `Ctrl+L` for the extensions above and binds `Ctrl+O` to tool expansion and `Ctrl+Enter` to next-step delivery.

Files in `config/` are copied into the agent directory only while you have not edited them. Edit the copy in `~/.pi/agent` to keep your version.

`config/extensions/subagent/config.json` and `config/web-search.json` both set `toolActivation: "eager"`, so `subagent` and the web tools are declared from the first request. Adding a tool mid-session invalidates the Codex prompt cache and makes OpenAI drop earlier reasoning items with `prefix_mismatch`, which re-bills the prompt and raises usage. The hidden prompt block added by `modes` is skipped for external harness providers (`antigravity`, `claude-bridge`): those harnesses own their own prompt and conversation, and the block otherwise hitches a ride in the user prompt and duplicates the harness's own pstack setup. Hydration stores `CLAUDE_CODE_ENTRYPOINT=pi-claude-bridge` in `auth.json`'s `claude-bridge` credential env (unless you already set it there) so the bridge applies it after scrubbing inherited Claude Code session variables and Claude Code traffic avoids the Agent SDK quota weighting documented in `pi-claude-bridge` (#97074).

### pstack

[pstack](https://github.com/arulagrawal/pstack) is loaded as a Pi package pinned to one commit (`git:github.com/arulagrawal/pstack@<sha>` in the settings template). Its manifest provides both the skills and the Pi extension. Pi clones the pinned commit on first launch, so the first start needs network access. `npm run update` moves the pin to pstack's current `HEAD`. When the launcher changes your settings (a new pin, a new bundled package), it runs `pi update --extensions` once, because Pi leaves an existing git checkout on its old commit otherwise.

What the extension adds, and how it fits this config:

- **Tools and commands:** `agent`, `send_message`, `list_agents`, `stop_agent`, `/pstack-agents`, `ask_user_question`, `schedule_wakeup`, `/loop`. The pstack skills (`arena`, `swarm`, `interrogate`, `how`, `why`) call these, so fan-out and independent reviews run instead of degrading to one pass. They sit beside `pi-subagents` (`subagent`, used for the `agy-*` profiles) and `pi-ask-question-lite` (`ask`) without name clashes.
- **Models:** pstack's family aliases (`opus`, `sonnet`, `haiku`) resolve to the session's own provider when it serves the same model ids, so a `claude-bridge` session runs children on `claude-bridge/*` instead of failing with `No API key found for anthropic`.
- **Mandate:** pstack's short session-start pointer (start at Tier 1, raise the tier as the task needs) is added to the system prompt only in `poteto` mode. The `modes` extension emits `pstack:session-hook` on every mode change, and adds its own hidden message with the skill path and routing paths. pstack has no effort cap or model bans. The skill-path note, the Pi tool mapping, and the parallel-calls note are always added.
- **Children:** each agent is a `pi --mode rpc` process started through the same `bin/pi` launcher, so it loads the same packages and settings.

## Antigravity

`bin/agy-pi` wraps the real `agy` and adds `--dangerously-skip-permissions` to `agy acp` only, so Pi's Antigravity provider does not stop on every tool prompt. The launcher sets `PI_AGY_BIN` to the wrapper unless you set `PI_AGY_BIN` or `agyBin` in `~/.pi/agent/antigravity.json`. Standalone `agy` stays unchanged. Set `PI_AGY_REAL_BIN` to choose the real binary.

`bin/pi-agy-review` backs the `agy-{hydrogen,neon}-{low,medium,high}` agent profiles in [config/agents](config/agents). It runs `agy --print` read-only (`--mode plan`, `--sandbox`) and continues the conversation once after a print timeout. Use it with `subagent({ agent: "agy-neon-high", task: "...", async: true })`. Set `PI_AGY_REVIEW_TIMEOUT_SECONDS` to shorten an attempt (default and maximum 600).

`bin/agy-skip-permissions` is the global alternative. It sets `toolPermission` to `always-proceed` in the Antigravity CLI settings for every client on the machine.

## Updating

```bash
npm run update
```

The command moves every dependency (Pi, the bundled packages, TypeScript) to its latest release, runs `npm install`, runs `nix flake update` when Nix is installed, moves the pstack pin, then runs the type check and tests, and `nix flake check` when Nix is available. A single lockfile drives both worlds. The flake reads versions and integrity hashes straight from `package-lock.json`, so there is no hash to copy by hand. After the update, review `git diff -- package.json package-lock.json flake.lock`, commit, and run `npm run install:agent` to switch the local install.

## Development

```bash
npm ci
npm run check        # type check and unit tests
nix flake check -L   # same tests inside the Nix sandbox
```

Tests use `node:test`. Extension tests drive the extension through a fake of the Pi API in [test/support/fake-pi.ts](test/support/fake-pi.ts). `test/config.test.ts` checks that the manifest, the settings template, the agent profiles, and `bin/` agree with each other.

TypeScript runs directly on Node (no build step). The config has `erasableSyntaxOnly` on, so use plain types and functions: no enums, namespaces, or parameter properties.

To add an extension, create `extensions/<name>/index.ts` with a default export `(pi: ExtensionAPI) => void` and put its tests in `extensions/<name>/*.test.ts`. The manifest glob `./extensions/*/index.ts` picks it up.

### Pi bundle patches

[patches/runtime.ts](patches/runtime.ts) edits a few strings in the installed Pi bundle, because Pi has no extension hook for them:

- The startup `[Extension issues]` block collapses to one line that expands with `Ctrl+O`.
- Queued message rows read `Queued for the next step` and `Queued until this turn ends` instead of `Steering` and `Follow-up`.
- Hidden thinking folds a turn into one `∴ thinking ×N` row, and clicking the row reveals that turn's thinking.

`npm install` applies them in a `postinstall` step, and the Nix build applies them when it assembles `node_modules`. A Pi release that moves a target makes the patch fail loudly, and `npm run update` stops there.
