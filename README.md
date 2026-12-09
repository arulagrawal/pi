# Custom Pi coding agent configuration

This repository packages a Pi coding agent (`@earendil-works/pi-coding-agent`) configuration with ToS-safe multi-provider routing, a two-level provider-grouped model picker, dynamic CLIProxyAPI model discovery for OSS models, `normal`/`plan`/`poteto` mode cycling, a minimal single-line statusline with 5h/weekly quota timers, unboxed tool calls, Rex pasted-image chips, and vetted community extensions.

## Install

### Run with Nix (anywhere)

Run this configuration directly on Linux (`x86_64`, `aarch64`) or macOS (`aarch64`) with no prior `node` or `pi` install:

```bash
nix run github:arulagrawal/pi
```

Pass Pi flags after `--`:

```bash
nix run github:arulagrawal/pi -- --poteto
nix run github:arulagrawal/pi -- --agent-dir /tmp/pi-sandbox
```

Or install it into your profile:

```bash
nix profile install github:arulagrawal/pi
```

The flake uses the same config templates, agent profiles, extensions, and agy wrapper as the local installer. It pins the Pi runtime and extension versions in [`nix/package.json`](nix/package.json). `nix flake check` verifies that the bundled extensions match `config/settings.json`.

On launch, Pi sets up `~/.pi/agent`, `$PI_CODING_AGENT_DIR`, or the directory you pass to `--agent-dir`. It points `settings.json` at the Nix store and keeps your settings, custom packages, credentials, sessions, and edited config files. Pi fetches the optional `pstack` package if it can reach GitHub.

### Local script install

Run the installer from the repository root. It installs `@earendil-works/pi-coding-agent` into `~/.local` if `pi` is missing, merges [config/settings.json](config/settings.json) into `~/.pi/agent/settings.json`, links the agy wrapper and records `agyBin`, installs the configured packages, and registers this repository as the first local Pi package.

```bash
bash ./scripts/install.sh
```

Add CLIProxyAPI keys from inside Pi with `/login` and choose **CPA** ([pi-cpa](https://github.com/arulagrawal/pi-cpa)). Enter your CPA URL and a key. Repeat for each key. Pi discovers the models each key exposes.

Sign in to each subscription provider with its official client:

- **Claude (`claude-bridge`):** Run `claude auth login` locally.
- **Antigravity (`antigravity`):** Ensure local `agy` is logged in.
- **Codex (`openai-codex` + `codex-plugin-pi`):** Run `/login openai-codex` inside Pi, and run `codex login` in your shell for `/codex-review` and `/codex-rescue`.

Existing values in `~/.pi/agent/settings.json` win during normal installs, while `packages` and `skills` are unioned.

Pass `--force` to `scripts/install.sh` to overwrite existing settings and replace `~/.pi/agent/AGENTS.md`, `~/.pi/agent/keybindings.json`, and `~/.pi/agent/antigravity.json` with the templates in `config/`. Pass `--no-agy-bypass` to skip installing the agy wrapper. The installer keeps an existing custom `agyBin` unless you pass `--force`.

## Defaults and auto-approve

- **Default model and effort:** `claude-bridge/claude-sonnet-5-5` at `medium` reasoning effort ([config/settings.json](config/settings.json)).
- **Keybindings ([config/keybindings.json](config/keybindings.json)):** Unbinds built-in `app.thinking.cycle` (`Shift+Tab` cycles modes instead) and `app.model.select` (`Ctrl+L` opens the grouped model picker), and binds `app.tools.expand` to `Ctrl+O`.
- **Approval defaults:** Pi trusts projects by default. Its built-in tools do not prompt per file on `claude-bridge`, `openai-codex`, or a `cpa-*` provider. `codex-plugin-pi` defaults to `approvalPolicy: "never"`. Antigravity auto-approves through the `agyBin` wrapper described under [Antigravity permission prompts](#antigravity-permission-prompts).
- **Compaction and retries:** Compaction is enabled (`16384` reserve tokens, `20000` recent tokens), `retry.maxRetries` is `3` with `retry.provider.maxRetries` set to `0`, and images auto-resize.

### Antigravity permission prompts

[config/antigravity.json](config/antigravity.json) sets `"agyExecutionMode": "accept-edits"`. That mode approves workspace edits only. Shell commands, outside-workspace writes, URL fetches, and MCP tool calls still go through Antigravity's own permission engine, which asks unless a rule says otherwise.

Pi keeps that engine quiet without writing any Antigravity setting. `agy acp --dangerously-skip-permissions` auto-approves every tool request, and [scripts/agy-bypass-permissions.sh](scripts/agy-bypass-permissions.sh) adds that flag to the `acp` subcommand only. The local installer links the wrapper to `~/.local/bin/agy-pi` and sets `agyBin` in `~/.pi/agent/antigravity.json`. The Nix launcher puts the same wrapper first on Pi's `PATH`. Both leave standalone `agy` outside Pi unchanged.

```json
{
	"agyBin": "~/.local/bin/agy-pi"
}
```

The wrapper resolves the real `agy` from `PATH`, then from the standard install locations. Override the wrapper target with `PI_AGY_REAL_BIN`, or set `PI_AGY_BIN` to override `agyBin` for one run. Restart Pi after changing this configuration.

### Delegate to agy

Use `subagent({ agent: "agy-neon-high", task: "...", async: true })` for background reviews. Choose `agy-{hydrogen,neon}-{low,medium,high}` by agent name, without a model override. `agy-hydrogen` selects Hydrogen Medium. For the local install, keep `~/.local/bin` on `PATH` so Pi can find `pi-agy-review`.

The review runner uses `agy --print` with `--mode plan`, `--sandbox`, and `--dangerously-skip-permissions`. Assign it read-only tasks. The agy sandbox restricts terminal commands, but is not a filesystem read-only mount. A native Pi child with an `antigravity/*` model override still uses the thin client. Use `async: false` if you need that route.

The review runner logs the conversation ID and agy progress in the subagent's stderr artifact. An agy-reported print timeout triggers one continuation of the same conversation after the original process exits. Each attempt defaults to 10 minutes. Set `PI_AGY_REVIEW_TIMEOUT_SECONDS` to shorten it. An approval error, missing result, or unresponsive process does not trigger a retry. To continue a review manually with the same restrictions, run `pi-agy-review <model> --conversation <id>` with the follow-up prompt on stdin.

Both installs include upstream [`pi-agy-subagent`](https://github.com/AChiabodo/pi-agy-subagent). Use `agy_run` for foreground delegation with live progress, conversation chaining, structured output, workspace diffs, and per-directory locking. Use `agy_doctor`, `agy_models`, `agy_agents`, and `agy_history` for diagnostics and discovery. Upstream's `agy_run` can edit files and keeps its project-config opt-in for skipping approvals. It does not use the background review runner's sandbox or timeout recovery.

For a local install, delete the installer-managed `agyBin` to restore prompts and pass `--no-agy-bypass` on future installs. For Nix, set `agyBin` or `PI_AGY_BIN` to the absolute path of the real `agy` executable to restore prompts.

Explicit Ask or Deny rules and organization policies can still take precedence. The permission flag does not auto-approve Plan mode artifacts (`artifactReviewPolicy`) or forms the agent asks you to fill in.

#### Outside Pi, or without the wrapper

With `agy` 1.5.25, `toolPermission` in `~/.gemini/antigravity-cli/settings.json` governs prompts for the `agy` CLI itself: `always-proceed` (auto-approve), `request-review`, or `strict`. The shared `~/.gemini/config/config.json` keeps command rules under `userSettings.globalPermissionGrants.allow`, but that store has no `toolPermission` key and command rules never cover non-command tools. A `command(...)` rule under `permissions.allow` in the CLI settings alone does not reach ACP.

```sh
node scripts/agy-skip-permissions.mjs
```

That script sets `toolPermission` to `always-proceed` in the CLI settings and keeps every other setting. Check it with `agy -p "/config" | grep toolPermission`. Unlike the wrapper, it changes agy for every client on the machine.

To allow only specific commands and keep review for everything else, merge the trusted rules into the shared list instead. For example:

```json
{
	"userSettings": {
		"globalPermissionGrants": {
			"allow": ["command(git status)"]
		}
	}
}
```

## Providers and model catalog

`git:github.com/arulagrawal/pi-cpa` adds one `cpa-<label>` provider per key. Each key lists its own models from `GET <url>/v1/models`, at login, at every Pi launch, and on `/cpa-refresh`. See the [pi-cpa README](https://github.com/arulagrawal/pi-cpa).

| Provider | Transport | Auth source | Picker models (default) |
| --- | --- | --- | --- |
| `claude-bridge` | `npm:pi-claude-bridge` (Claude Agent SDK) | local `claude auth login` | Latest Claude Opus, Sonnet, Haiku, Fable (`claude-mythos-*` and older versions hidden) |
| `antigravity` | `npm:pi-antigravity-thin-client` (`agy acp`) | local `agy` login | Gemini 4 (`neon`, `hydrogen`, `carbon`) and Claude 5.5 (`opus`, `sonnet`) (`gemini-pro-orchestrator*` hidden) |
| `openai-codex` + `codex-plugin-pi` | Built-in Pi provider + local `codex` CLI | `/login openai-codex` and `codex login` | Latest GPT-6.x Codex variants plus `/codex-review` and `/codex-rescue` |
| `cpa-<label>` | `git:github.com/arulagrawal/pi-cpa` (`openai-completions`) | `/login` then **CPA** | Whatever each key exposes |

Run `/cpa-refresh` in Pi to re-run discovery. Run `/cpa-status` to inspect keys and model counts. See [docs/ban-safety.md](docs/ban-safety.md) for Terms of Service rules and developer API-key opt-in flags.

## Model picker, modes, effort, and skills

- **Provider-grouped model picker (`Ctrl+L`, `/model`, or `/models`):** [extensions/model-picker.ts](extensions/model-picker.ts) replaces Pi's flat list with a two-level picker (`Claude`, `Antigravity`, `Codex`, then one group per CPA key). Press `Enter` or `→` to open a provider submenu, `←` or `Esc` to go back, and `Ctrl+S` to set the selected model as default. Superseded older versions, dated snapshots, `claude-mythos-*`, and `gemini-pro-orchestrator*` are hidden by default. Pass a provider name (`/model claude`, `/model codex`) to jump straight into its submenu, an exact `provider/model` ID to switch immediately, or `--all` to show hidden models.
- **Mode cycling (`Shift+Tab` or `/mode`):** [extensions/poteto-mode.ts](extensions/poteto-mode.ts) cycles through `normal`, `poteto`, and `plan`.
- **Effort control (`/effort`):** Opens a model-aware effort picker, or accepts a level directly (`/effort off`, `/effort low`, `/effort medium`, `/effort high`, `/effort xhigh`, `/effort max`).
- **Poteto mode (`/poteto`, `/mode poteto`, or `Ctrl+Alt+O`):** Applies `pstack` poteto-mode discipline (restates goal first, caps default effort at `medium`, stays single-threaded under 8 files, verifies deterministically). Resolves `poteto-mode/SKILL.md` from `git/github.com/arulagrawal/pstack/pi/skills/` first, with local fallbacks.
- **Plan mode (`/plan` or `Shift+Tab`):** Uses `npm:@narumitw/pi-plan-mode` on standard providers for read-only exploration and plan review. On `antigravity/*` models, automatically routes to Antigravity's native `/agy agent-mode plan` and restores `accept-edits` when leaving plan mode or shutting down.
- **Message delivery (`Enter`, `Alt+Enter`, `Ctrl+Q`):** [extensions/message-delivery.ts](extensions/message-delivery.ts) makes deferral honest. While the model works, `Enter` holds the message until the turn ends, `Alt+Enter` inserts it at the next tool boundary, and `Ctrl+Q` interrupts the model and sends now (typed text plus anything already queued). Pending rows read `Queued until this turn ends` or `Queued for the next step`, a notice says `not sent yet`, and every turn carries a hidden note so the model knows a message was delayed or cut its previous answer short.
- **pstack skills:** `git:github.com/arulagrawal/pstack` is registered in [config/settings.json](config/settings.json), loading `git/github.com/arulagrawal/pstack/pi/skills` without `pstack/pi/pi/index.ts` so its tools do not collide with `pi-subagents` and `pi-ask-question-lite`.

## Statusline, prompt, and tool calls

Provided by [extensions/minimal-statusline.ts](extensions/minimal-statusline.ts), [extensions/pasted-image-chips.ts](extensions/pasted-image-chips.ts), and [extensions/minimal-tool-calls.ts](extensions/minimal-tool-calls.ts). The editor shows a `>` prompt prefix, tool calls render as unboxed single lines (`● Ran (...)`, `● Read (...)`) with `Ctrl+O` to expand full output, and the single-line footer renders without background pills:

```text
● pi (main*) | claude-sonnet-5-5 (medium) NORMAL | 5h 32% (2h24m) · wk 27% (5d) · ctx 0%
```

- Colored dot and uppercase mode badge (`NORMAL`, `POTETO`, or `PLAN`).
- Short directory name and compact Git branch with dirty/ahead/behind markers (`+` staged, `*` modified/untracked, `↑n`/`↓n`).
- Active model and reasoning effort.
- 5-hour and weekly subscription usage plus reset timers where supported (`claude-bridge` via passive `after_provider_response` rate-limit headers from the Claude Code SDK; `openai-codex` via response headers and `wham/usage` when signed in with `/login openai-codex`; omitted for `antigravity` because `agy acp` does not expose subscription quota over ACP). Run `/usage` for details.
- Context used percentage (green under 70%, warning 70%–89%, error 90%+).

## Installed capabilities

| Capability | Source | Notes |
| --- | --- | --- |
| Antigravity / Gemini | `npm:pi-antigravity-thin-client` | Runs local `agy acp` through the permission wrapper by default |
| Claude | `npm:pi-claude-bridge` | Runs local Claude Code via official Agent SDK |
| Codex | Built-in `openai-codex` + `npm:codex-plugin-pi` | Native `/login openai-codex` plus local `codex` CLI review/rescue |
| CPA keys | `git:github.com/arulagrawal/pi-cpa` | `/login` flow, per-key model discovery, `/cpa-refresh`, `/cpa-status`, `/cpa-remove` |
| Model picker | `extensions/model-picker.ts` | Provider-grouped `Ctrl+L` / `/model` picker with legacy, Mythos, and orchestrator pruning |
| Modes and effort | `extensions/poteto-mode.ts` | `Shift+Tab` cycling, `/effort`, `/poteto`, and native Antigravity plan-mode routing |
| Statusline and quota | `extensions/minimal-statusline.ts` | Minimal single-line footer, 5h/weekly quota timers, and `/usage` |
| Minimal tool calls | `extensions/minimal-tool-calls.ts` | Unboxed single-line tool output with `Ctrl+O` expand |
| Thinking collapse | `extensions/thinking-collapse.ts` | Collapses thinking for all models behind a `∴ thinking` label. Click a run to expand it, `ctrl+t` toggles all |
| Prompt and image pasting | `extensions/pasted-image-chips.ts` | `>` prompt prefix, `/model` hook, and `[pasted image N]` chips for Rex/local image paths |
| Message delivery | `extensions/message-delivery.ts` | `Enter` waits for the turn, `Alt+Enter` goes to the next step, `Ctrl+Q` sends now |
| Web search and PDFs | `npm:pi-web-access` | Keyless search plus `unpdf` extraction |
| Subagents | `npm:pi-subagents` | Foreground and background child sessions |
| Planning mode | `npm:@narumitw/pi-plan-mode` | Read-only exploration and plan review on non-Antigravity providers |
| Cache-aware compaction | `npm:pi-cached-compaction` | Reuses existing prompt cache during `/compact` |
| Ask user questions | `npm:pi-ask-question-lite` | Structured single/multi-select `ask` tool |
| Task and todo tracking | `npm:@leo-alvarenga/pi-todo-list` | `todo` tool with `blockedBy` dependencies and `Alt+T` panel |

On a headless VM accessed through Rex, paste images with your local paste shortcut (`Cmd+V`) or drag and drop. Rex uploads the file via `com.superlogical.terminal.upload_begin` and pastes its remote path, which `extensions/pasted-image-chips.ts` collapses in the editor to `[pasted image 1]` and attaches directly as an `ImageContent` block on submit. Local Linux `Ctrl+V` clipboard capture (`app.clipboard.pasteImage`) applies only inside a local Wayland (`wl-paste`) or X11 (`xclip`) session.

## Performance and token efficiency

- `cacheWarming: "idle"` keeps prompt caches warm between turns.
- `npm:pi-cached-compaction` summarizes sessions from the existing prompt cache instead of paying uncached re-prefill.
- `notices.cacheMisses` and `notices.reasoningDrops` surface accidental cache busts immediately.
- `retry.provider.maxRetries` stays `0` so Pi's agent-level retry handles rate limits cleanly.
- No lossy stdout wrappers (such as RTK) are installed. [config/AGENTS.md](config/AGENTS.md) enforces targeted file reads and subagent isolation instead.

## Verify

Run unit tests, package checks, and ToS leak checks:

```bash
bash ./scripts/verify.sh
```

Include `--live` to run real tool-call smoke tests against `claude-bridge`:

```bash
bash ./scripts/verify.sh --live
```

The suite has two layers. `test/*-glue.test.ts` drives each extension through a fake `ExtensionAPI` and `ExtensionContext` ([test/support/fake-pi.ts](test/support/fake-pi.ts)), covering command routing, footer rendering, quota persistence, picker keystrokes, image chips, and CPA ToS blocking. Those tests import extension modules, so [test/support/pi-runtime.ts](test/support/pi-runtime.ts) links the installed pi packages into the gitignored `node_modules` on first use. Set `PI_CODING_AGENT_PACKAGE` when pi lives outside the default locations.
