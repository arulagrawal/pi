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

The flake bundles `@earendil-works/pi-coding-agent`, Node 24, this repository's extensions and config templates, all 9 npm extensions, and fallback `git`, `ripgrep`, and `fd` binaries. On launch it hydrates `$PI_CODING_AGENT_DIR` (or `~/.pi/agent`, or `--agent-dir`): it wires `settings.json` to the Nix store package paths while keeping your existing settings, custom packages, `auth.json`, `cpa.json`, and `sessions/`, and copies `AGENTS.md`, `keybindings.json`, and `antigravity.json` without overwriting files you have edited. If your machine has GitHub access to `arulagrawal/pstack`, Pi clones its skills automatically; otherwise Pi skips it cleanly.

### Local script install

Run the installer from the repository root. It installs `@earendil-works/pi-coding-agent` into `~/.local` if `pi` is missing, merges [config/settings.json](config/settings.json) into `~/.pi/agent/settings.json`, installs the configured packages, and registers this repository as the first local Pi package.

```bash
bash ./scripts/install.sh
```

Configure CLIProxyAPI credentials for DeepSeek and ZLM/GLM in `~/.pi/agent/cpa.json` (mode `0600`) using [config/cpa.example.json](config/cpa.example.json), or export environment variables before starting `pi`:

```bash
export CPA_BASE_URL="https://cpa.arul.io"
export CPA_OSS_API_KEY="sk-cpa-..."
```

Sign in to each subscription provider with its official client:

- **Claude (`claude-bridge`):** Run `claude auth login` locally.
- **Antigravity (`antigravity`):** Ensure local `agy` is logged in.
- **Codex (`openai-codex` + `codex-plugin-pi`):** Run `/login openai-codex` inside Pi, and run `codex login` in your shell for `/codex-review` and `/codex-rescue`.

Existing values in `~/.pi/agent/settings.json` win during normal installs, while `packages` and `skills` are unioned. If `~/.pi/agent/cpa.json` is missing and `CPA_BASE_URL` plus a key variable (`CPA_PRIMARY_API_KEY`, `CPA_API_KEY`, or `CPA_OSS_API_KEY`) are set, the installer writes `~/.pi/agent/cpa.json` with mode `0600` and all subscription proxy flags set to `false`.

Pass `--force` to `scripts/install.sh` to overwrite existing settings and replace `~/.pi/agent/AGENTS.md`, `~/.pi/agent/keybindings.json`, and `~/.pi/agent/antigravity.json` with the templates in `config/`.

## Defaults and auto-approve

- **Default model and effort:** `claude-bridge/claude-sonnet-5-5` at `medium` reasoning effort ([config/settings.json](config/settings.json)).
- **Keybindings ([config/keybindings.json](config/keybindings.json)):** Unbinds built-in `app.thinking.cycle` (`Shift+Tab` cycles modes instead) and `app.model.select` (`Ctrl+L` opens the grouped model picker), and binds `app.tools.expand` to `Ctrl+O`.
- **Approval defaults:** Pi trusts projects by default. Its built-in tools do not prompt per file on `claude-bridge`, `openai-codex`, `cpa-deepseek`, or `cpa-zlm`. `codex-plugin-pi` defaults to `approvalPolicy: "never"`. Antigravity uses its own rules.
- **Compaction and retries:** Compaction is enabled (`16384` reserve tokens, `20000` recent tokens), `retry.maxRetries` is `3` with `retry.provider.maxRetries` set to `0`, and images auto-resize.

### Antigravity shell permissions

[config/antigravity.json](config/antigravity.json) sets `"agyExecutionMode": "accept-edits"`. This mode approves workspace edits, not shell commands. If ACP still prompts for an allowed command, check where Antigravity saved the rule.

With `agy` 1.5.25, ACP honors command rules in `~/.gemini/config/config.json` under `userSettings.globalPermissionGrants.allow`. A `command(...)` rule under `permissions.allow` in `~/.gemini/antigravity-cli/settings.json` alone is not enough. Merge the specific command rules you already trust into the shared list. For example:

```json
{
	"userSettings": {
		"globalPermissionGrants": {
			"allow": ["command(git status)"]
		}
	}
}
```

To run arbitrary shell commands without routine approval prompts, explicitly enable the shared `command(*)` grant:

```sh
node scripts/agy-allow-all-commands.mjs
```

This grants shell access across Antigravity clients and projects. Use it only where you trust the agent to run commands as your user. The script keeps existing settings and rules. Explicit Ask or Deny rules and organization policies can still take precedence. This does not change Plan mode or grant file, web, or MCP permissions. Start a new Pi process after the change. The Pi installer does not enable this grant automatically.

## Providers and model catalog

[extensions/cpa-provider.ts](extensions/cpa-provider.ts) polls `GET <CPA_BASE_URL>/v1/models` on startup, enriches models with Pi's built-in catalog metadata, caches the last good catalog under `~/.pi/agent/cache/cpa-models.json` for offline startup, prunes superseded versions and dated snapshots, and blocks Antigravity, Claude, and Codex proxy routes by default so consumer subscriptions never pass through CLIProxyAPI.

| Provider | Transport | Auth source | Picker models (default) |
| --- | --- | --- | --- |
| `claude-bridge` | `npm:pi-claude-bridge` (Claude Agent SDK) | local `claude auth login` | Latest Claude Opus, Sonnet, Haiku, Fable (`claude-mythos-*` and older versions hidden) |
| `antigravity` | `npm:pi-antigravity-thin-client` (`agy acp`) | local `agy` login | Gemini 4 (`neon`, `hydrogen`, `carbon`) and Claude 5.5 (`opus`, `sonnet`) (`gemini-pro-orchestrator*` hidden) |
| `openai-codex` + `codex-plugin-pi` | Built-in Pi provider + local `codex` CLI | `/login openai-codex` and `codex login` | Latest GPT-6.x Codex variants plus `/codex-review` and `/codex-rescue` |
| `cpa-deepseek` | CLIProxyAPI `openai-completions` | `CPA_OSS_API_KEY` | Current DeepSeek models (`deepseek-v4-pro`, `deepseek-v4.1-flash`, `deepseek-flash`) |
| `cpa-zlm` | CLIProxyAPI `openai-completions` | `CPA_OSS_API_KEY` | Current GLM models (`glm-5.3`, `glm-5.3-flash`) |

Run `/cpa-refresh` in Pi to re-poll `/v1/models` live. Run `/cpa-status` to inspect endpoints, model counts, and ToS-excluded proxy models. See [docs/ban-safety.md](docs/ban-safety.md) for Terms of Service rules and developer API-key opt-in flags.

## Model picker, modes, effort, and skills

- **Provider-grouped model picker (`Ctrl+L`, `/model`, or `/models`):** [extensions/model-picker.ts](extensions/model-picker.ts) replaces Pi's flat list with a two-level picker (`Claude`, `Antigravity`, `Codex`, `DeepSeek`, `ZLM / GLM`). Press `Enter` or `→` to open a provider submenu, `←` or `Esc` to go back, and `Ctrl+S` to set the selected model as default. Superseded older versions, dated snapshots, `claude-mythos-*`, and `gemini-pro-orchestrator*` are hidden by default. Pass a provider name (`/model claude`, `/model codex`) to jump straight into its submenu, an exact `provider/model` ID to switch immediately, or `--all` to show hidden models.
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
| Antigravity / Gemini | `npm:pi-antigravity-thin-client` | Runs local `agy acp` unmodified in `accept-edits` mode |
| Claude | `npm:pi-claude-bridge` | Runs local Claude Code via official Agent SDK |
| Codex | Built-in `openai-codex` + `npm:codex-plugin-pi` | Native `/login openai-codex` plus local `codex` CLI review/rescue |
| OSS model polling | `extensions/cpa-provider.ts` | Dynamic CLIProxyAPI discovery for `cpa-deepseek` and `cpa-zlm` with ToS blocks |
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

Include `--live` to run real tool-call smoke tests against `claude-bridge`, `cpa-deepseek`, and `cpa-zlm`:

```bash
bash ./scripts/verify.sh --live
```

The suite has two layers. `test/*-glue.test.ts` drives each extension through a fake `ExtensionAPI` and `ExtensionContext` ([test/support/fake-pi.ts](test/support/fake-pi.ts)), covering command routing, footer rendering, quota persistence, picker keystrokes, image chips, and CPA ToS blocking. Those tests import extension modules, so [test/support/pi-runtime.ts](test/support/pi-runtime.ts) links the installed pi packages into the gitignored `node_modules` on first use. Set `PI_CODING_AGENT_PACKAGE` when pi lives outside the default locations.
