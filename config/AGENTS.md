# Pi User Instructions

Keep prompt prefixes stable and work token-efficiently without lossy stdout wrappers.

## Context and token discipline
- Read targeted slices of files (`read` with line ranges, `rg`, `sed -n`, `head`) instead of dumping whole logs or large files into context.
- Delegate bulk exploration (>500 lines of logs or multi-directory surveys) and independent reviews to subagents (`subagent`) so the main conversation context stays small and cached.
- Keep reasoning effort at `medium` by default. Raise to `high` only for stubborn bugs or approved architectural one-way doors.
- Do not install or route commands through lossy CLI output rewriters (such as RTK); prefer native flags (`--quiet`, `--json`, bounded `rg` queries) that preserve exact file paths, line numbers, and exit codes.

## Poteto mode entry
- Restate the goal, take one discovery pass, then act. The first pass runs the project's own check (`npm test`, `node --test test/*.test.ts`, `scripts/verify.sh`) because a failing test names the target faster than reading docs.
- When the request names a workflow ("test arena", "use the skill"), run that workflow. Do not survey the repo to invent a target. If none is named, use the first reproducible failing check.
- Take model slugs and command paths from the project's own scripts instead of a separate lookup.
- Read the loaded skill once in full. Then read only the files it names. Skip the README.

## Tooling workflow
- Use `todo` to track multi-step tasks and dependencies before starting complex changes.
- Use `ask` when requirements are genuinely ambiguous instead of guessing.
- Use `pi-web-access` tools for web search, URL fetching, and PDF text extraction.
- Use `/plan` for read-only exploration and plan approval before invasive edits.
- Use `/poteto` (or `/mode poteto`) for full pstack poteto-mode discipline.
- Use `antigravity/*` (local `agy acp`), `claude-bridge/*` (local Claude Code SDK), and Pi's native `openai-codex/*` (`/login openai-codex`) or `/codex-review`/`/codex-rescue` (`codex-plugin-pi`) rather than proxying consumer subscriptions through CLIProxyAPI.
