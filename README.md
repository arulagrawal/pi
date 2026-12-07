# Custom Pi coding agent configuration

This repository packages a Pi coding agent (`@earendil-works/pi-coding-agent`) configuration with ban-safe multi-provider routing, dynamic CLIProxyAPI model discovery, custom `poteto` and `/plan` modes, a powerline statusline, and community extensions for web search, PDF reading, subagents, user prompts, and task tracking.

## Install

Run the installer from the repository root. It installs `@earendil-works/pi-coding-agent` into `~/.local` if `pi` is missing, merges settings into `~/.pi/agent/settings.json`, installs the configured npm packages, and links this repository as a local Pi package.

```bash
bash ./scripts/install.sh
```

Configure CLIProxyAPI credentials in `~/.pi/agent/cpa.json` (mode `0600`) using [config/cpa.example.json](config/cpa.example.json), or export environment variables before starting `pi`:

```bash
export CPA_BASE_URL="https://cpa.arul.io"
export CPA_PRIMARY_API_KEY="sk-cpa-..."
export CPA_OSS_API_KEY="sk-cpa-..."
```

Pass `--force` to `scripts/install.sh` to overwrite `~/.pi/agent/pi-statusline.json` and `~/.pi/agent/AGENTS.md` with the templates in `config/`.

## Providers and model polling

`extensions/cpa-provider.ts` polls `GET <CPA_BASE_URL>/v1/models` on startup, enriches each model from Pi's built-in catalog metadata, caches the last good catalog under `~/.pi/agent/cache/cpa-models.json` for offline startup, and registers four providers:

| Provider | Wire API | Key slot | Models |
| --- | --- | --- | --- |
| `cpa-claude` | `anthropic-messages` | `primary` | `owned_by: anthropic` |
| `cpa-codex` | `openai-responses` | `primary` | `owned_by: openai` (chat models) |
| `cpa-deepseek` | `openai-completions` | `oss` | `owned_by: Kedaya` / `deepseek*` |
| `cpa-zlm` | `openai-completions` | `oss` | `owned_by: GLM - Kedaya` / `glm-*` |
| `antigravity` | `agy acp` (local thin client) | local `agy` login | Gemini and Antigravity models |

Run `/cpa-refresh` in Pi to re-poll `/v1/models` live. Run `/cpa-status` to inspect endpoints, model counts, and excluded Antigravity proxy models. Read [docs/ban-safety.md](docs/ban-safety.md) for official Terms of Service rules across Google, OpenAI, and Anthropic.

## Modes and skills

- **Poteto mode (`/poteto`, `/mode poteto`, or `Ctrl+Alt+O`):** Applies `pstack` poteto-mode discipline (restates goal first, caps default effort at `medium`, stays single-threaded under 8 files, verifies deterministically). Resolves `poteto-mode/SKILL.md` from `git/github.com/arulagrawal/pstack/pi/skills/` first, with local skill fallbacks.
- **Plan mode (`/plan`):** Provided by `npm:@narumitw/pi-plan-mode`. Enforces read-only exploration, renders a live draft side pane, and lets you execute in the current session or a fresh linked session after approval.
- **pstack skills:** `git:github.com/arulagrawal/pstack` is registered in `config/settings.json`, and `skills` loads `git/github.com/arulagrawal/pstack/pi/skills` without loading `pstack/pi/pi/index.ts` so its tools do not collide with `pi-subagents` and `pi-ask-question-lite`.

## Statusline

Configured in [config/pi-statusline.json](config/pi-statusline.json) via `npm:@narumitw/pi-statusline`. The footer displays:

- Active model (`model`) and reasoning effort (`thinking`).
- Working directory (`cwd`) and Git branch plus dirty counters (`branch`).
- Live tool or prompt activity (`tools`), context used percentage (`context`), and prompt-cache reads (`cache`).
- Active mode (`mode: normal`, `mode: poteto`, or `plan-mode`) via extension status.

## Installed capabilities

| Capability | Source | Notes |
| --- | --- | --- |
| Antigravity / Gemini | `npm:pi-antigravity-thin-client` | Runs local `agy acp` unmodified |
| Web search and PDFs | `npm:pi-web-access` | Keyless search plus `unpdf` extraction |
| Subagents | `npm:pi-subagents` | Foreground and background child sessions |
| Planning mode | `npm:@narumitw/pi-plan-mode` | Read-only exploration and plan review |
| Statusline | `npm:@narumitw/pi-statusline` | Responsive powerline footer |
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

Include `--live` to run real tool-call smoke tests against `cpa-claude`, `cpa-codex`, `cpa-deepseek`, and `cpa-zlm`:

```bash
bash ./scripts/verify.sh --live
```
