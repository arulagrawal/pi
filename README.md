# Custom Pi coding agent configuration

This repository packages a Pi coding agent (`@earendil-works/pi-coding-agent`) configuration with ban-safe multi-provider routing, dynamic CLIProxyAPI model discovery, custom `poteto` and `/plan` modes, a powerline statusline, and community extensions for web search, PDF reading, subagents, user prompts, and task tracking.

## Install

Run the installer from the repository root. It installs `@earendil-works/pi-coding-agent` into `~/.local` if `pi` is missing, merges settings into `~/.pi/agent/settings.json`, installs the configured npm packages, and links this repository as a local Pi package.

```bash
bash ./scripts/install.sh
```

Configure CLIProxyAPI credentials for DeepSeek and ZLM/GLM in `~/.pi/agent/cpa.json` (mode `0600`) using [config/cpa.example.json](config/cpa.example.json), or export environment variables before starting `pi`:

```bash
export CPA_BASE_URL="https://cpa.arul.io"
export CPA_OSS_API_KEY="sk-cpa-..."
```

For Codex models in Pi, run `/login openai-codex` inside Pi (official built-in ChatGPT Codex sign-in) and `codex login` in your shell if you want `/codex-review` and `/codex-rescue` from `codex-plugin-pi`. For Claude, ensure `claude auth login` is active locally. For Antigravity/Gemini, ensure `agy` is logged in locally.

The installer merges [config/settings.json](config/settings.json) into `~/.pi/agent/settings.json`. Existing values win, `packages` and `skills` are unioned, and this repository's path is added as the first package. If `~/.pi/agent/cpa.json` is missing and `CPA_BASE_URL` plus a key variable (`CPA_PRIMARY_API_KEY`, `CPA_API_KEY`, or `CPA_OSS_API_KEY`) are set, it writes that file with mode `0600`. The Antigravity, Claude, and Codex proxy flags in it default to `false`.

Pass `--force` to `scripts/install.sh` to let template values override existing settings and to overwrite `~/.pi/agent/AGENTS.md`, `~/.pi/agent/keybindings.json`, and `~/.pi/agent/antigravity.json` with the templates in `config/`.

Key defaults in [config/settings.json](config/settings.json): `claude-bridge/claude-sonnet-5-5` at `medium` thinking, compaction enabled (16384 reserve, 20000 recent tokens), `retry.maxRetries` 3 with `retry.provider.maxRetries` 0, and images auto-resized. [config/keybindings.json](config/keybindings.json) unbinds `app.thinking.cycle` and `app.model.select` and sets `app.tools.expand` to `Ctrl+O`.

Auto-approve is enabled across providers by default: [config/antigravity.json](config/antigravity.json) sets `"agyExecutionMode": "accept-edits"` (the highest non-prompting mode advertised by `agy acp`; `"auto"` is not advertised over ACP and falls back to `"default"`), [config/settings.json](config/settings.json) sets `"defaultProjectTrust": "always"`, Pi core runs built-in tools without per-file prompts for `claude-bridge`, `openai-codex`, `cpa-deepseek`, and `cpa-zlm`, and `codex-plugin-pi` defaults to `approvalPolicy: "never"`.

## Providers and model polling

`extensions/cpa-provider.ts` polls `GET <CPA_BASE_URL>/v1/models` on startup, enriches each model from Pi's built-in catalog metadata, caches the last good catalog under `~/.pi/agent/cache/cpa-models.json` for offline startup, and excludes Antigravity, Claude, and Codex proxy routes by default so consumer subscriptions never pass through CLIProxyAPI:

| Provider | Transport | Auth source | Models |
| --- | --- | --- | --- |
| `antigravity` | `npm:pi-antigravity-thin-client` (`agy acp`) | local `agy` login | Gemini and Antigravity models |
| `claude-bridge` | `npm:pi-claude-bridge` (Claude Agent SDK) | local `claude auth login` | Claude Opus, Sonnet, Haiku |
| `openai-codex` + `codex-plugin-pi` | Built-in Pi provider + local `codex` CLI | `/login openai-codex` and `codex login` | OpenAI Codex models and `/codex-*` |
| `cpa-deepseek` | CLIProxyAPI `openai-completions` | `CPA_OSS_API_KEY` | `owned_by: Kedaya` / `deepseek*` |
| `cpa-zlm` | CLIProxyAPI `openai-completions` | `CPA_OSS_API_KEY` | `owned_by: GLM - Kedaya` / `glm-*` |

Run `/cpa-refresh` in Pi to re-poll `/v1/models` live. Run `/cpa-status` to inspect endpoints, model counts, and ToS-excluded proxy models. Read [docs/ban-safety.md](docs/ban-safety.md) for Terms of Service rules and developer API-key opt-in flags.

## Modes, effort, and skills

- **Model picker (`Ctrl+L`, `/models`, or `/model` typed in the editor):** [extensions/model-picker.ts](extensions/model-picker.ts) replaces the flat picker with a two-level provider-to-model menu (`Claude`, `Antigravity`, `Codex`, `DeepSeek`, `ZLM / GLM`) and automatically hides superseded older versions and dated snapshots per model family (pass `--all` or an exact `provider/model` ID to reach archived models).
- **Mode cycling (`Shift+Tab` or `/mode`):** Cycles through `normal`, `plan`, and `poteto`. [config/keybindings.json](config/keybindings.json) unbinds `Shift+Tab` from Pi's default thinking-level cycle so `Shift+Tab` switches modes cleanly.
- **Effort control (`/effort`):** Run `/effort` to open a model-aware effort picker, or pass a level directly (`/effort off`, `/effort low`, `/effort medium`, `/effort high`, `/effort xhigh`, `/effort max`).
- **Poteto mode (`/poteto`, `/mode poteto`, or `Ctrl+Alt+O`):** Applies `pstack` poteto-mode discipline (restates goal first, caps default effort at `medium`, stays single-threaded under 8 files, verifies deterministically). Resolves `poteto-mode/SKILL.md` from `git/github.com/arulagrawal/pstack/pi/skills/` first, with local skill fallbacks.
- **Plan mode (`/plan` or `Shift+Tab`):** Provided by `npm:@narumitw/pi-plan-mode`. Enforces read-only exploration, renders a live draft side pane, and lets you execute in the current session or a fresh linked session after approval.
- **pstack skills:** `git:github.com/arulagrawal/pstack` is registered in `config/settings.json`, and `skills` loads `git/github.com/arulagrawal/pstack/pi/skills` without loading `pstack/pi/pi/index.ts` so its tools do not collide with `pi-subagents` and `pi-ask-question-lite`.

## Statusline, prompt, and tool calls

Provided by [extensions/minimal-statusline.ts](extensions/minimal-statusline.ts), [extensions/pasted-image-chips.ts](extensions/pasted-image-chips.ts), and [extensions/minimal-tool-calls.ts](extensions/minimal-tool-calls.ts). The editor displays a `>` prompt prefix, tool calls render as unboxed single lines (`● Ran (...)`, `● Read (...)`) with `Ctrl+O` to expand full output, and the single-line footer renders without background pills:

```text
● pi (main*) | claude-sonnet-5-5 (medium) NORMAL | 5h 32% (2h24m) · wk 27% (5d) · ctx 0%
```

- Colored dot and uppercase mode badge (`NORMAL`, `POTETO`, or `PLAN`).
- Short directory name and compact Git branch plus dirty/ahead/behind markers (`+` staged, `*` modified/untracked, `↑n`/`↓n`).
- Active model and reasoning effort.
- 5-hour and weekly subscription usage plus reset timers where supported (`claude-bridge` via passive `after_provider_response` rate-limit headers from Claude Code SDK; `openai-codex` via response headers and `wham/usage` when signed in with `/login openai-codex`; omitted for `antigravity` because `agy acp` does not expose subscription quota over ACP). Run `/usage` to inspect details.
- Context used percentage (green under 70%, warning 70%–89%, error 90%+).

## Installed capabilities

| Capability | Source | Notes |
| --- | --- | --- |
| Antigravity / Gemini | `npm:pi-antigravity-thin-client` | Runs local `agy acp` unmodified |
| Claude | `npm:pi-claude-bridge` | Runs local Claude Code via official Agent SDK |
| Codex | Built-in `openai-codex` + `npm:codex-plugin-pi` | Native `/login openai-codex` plus local `codex` CLI review/rescue |
| Web search and PDFs | `npm:pi-web-access` | Keyless search plus `unpdf` extraction |
| Subagents | `npm:pi-subagents` | Foreground and background child sessions |
| Planning mode | `npm:@narumitw/pi-plan-mode` | Read-only exploration and plan review |
| Statusline and prompt | `extensions/minimal-statusline.ts` + `extensions/pasted-image-chips.ts` | Minimal single-line footer and `>` prompt prefix |
| Cache-aware compaction | `npm:pi-cached-compaction` | Reuses existing prompt cache during `/compact` |
| Ask user questions | `npm:pi-ask-question-lite` | Structured single/multi-select `ask` tool |
| Task and todo tracking | `npm:@leo-alvarenga/pi-todo-list` | `todo` tool with `blockedBy` dependencies and `Alt+T` panel |
| Image pasting | Built-in Pi 1.8.0 + `extensions/pasted-image-chips.ts` | Collapses pasted image paths (including Rex uploads) to `[pasted image N]` and attaches `ImageContent` directly |

On a headless VM accessed through Rex, paste images with your local terminal paste shortcut (`Cmd+V`) or drag and drop; Rex uploads the file via `com.superlogical.terminal.upload_begin` and pastes its remote path, which `extensions/pasted-image-chips.ts` collapses in the editor to `[pasted image 1]` and attaches directly as an `ImageContent` block on submit. Local Linux `Ctrl+V` clipboard capture (`app.clipboard.pasteImage`) only applies when running inside a local Wayland (`wl-paste`) or X11 (`xclip`) desktop session.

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
