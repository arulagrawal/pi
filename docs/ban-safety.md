# Provider routing and ban-safety guidance

This configuration blocks consumer subscription proxying through CLIProxyAPI for Google Antigravity, Anthropic Claude, and OpenAI Codex by default. Each subscription provider runs through its official local CLI, SDK, or native Pi sign-in instead.

## Google Antigravity and Gemini

On 1 December 2026, Google updated the Antigravity Additional Terms of Service and FAQ. The terms forbid extracting Antigravity OAuth tokens into third-party software or turning the Antigravity runtime into a raw model proxy for an external agent loop. Running the unmodified `agy` CLI through its supported interfaces, including the Agent Client Protocol (`agy acp`), is permitted.

- `extensions/cpa-provider.ts` excludes all models owned by `antigravity` or starting with `gemini-` (`allowAntigravityProxy: false`).
- `npm:pi-antigravity-thin-client` connects Pi to the local `agy acp` process as a thin frontend while Antigravity keeps its own sign-in, system prompt, tools, and conversation loop.

## Anthropic and Claude

Anthropic prohibits using Claude Free, Pro, or Max OAuth tokens inside third-party proxy harnesses.

- `extensions/cpa-provider.ts` excludes all `anthropic` and `claude-*` models from CLIProxyAPI by default (`allowClaudeProxy: false`).
- `npm:pi-claude-bridge` runs Claude through Anthropic's official `@anthropic-ai/claude-agent-sdk` using your locally authenticated `claude` CLI (`claude auth login`), avoiding wire-rewriting proxies.
- Only set `allowClaudeProxy: true` if your CLIProxyAPI backend uses a paid Anthropic Console API key rather than a consumer subscription.

## OpenAI and Codex

OpenAI prohibits multiplexing consumer ChatGPT OAuth sessions through third-party proxies.

- `extensions/cpa-provider.ts` excludes all `openai` and `gpt-*` / `codex` models from CLIProxyAPI by default (`allowCodexProxy: false`).
- For Codex as a direct Pi model provider, use Pi's built-in official sign-in flow (`/login openai-codex`), which uses OpenAI's documented ChatGPT Codex integration (`docs/subscriptions.md`).
- `npm:codex-plugin-pi` (port of OpenAI's official `codex-plugin-cc`) wraps your locally installed `codex` CLI binary (`codex login`) for `/codex-review`, `/codex-adversarial-review`, and `/codex-rescue`.
- Only set `allowCodexProxy: true` if your CLIProxyAPI backend uses a paid OpenAI developer API key rather than a consumer subscription.

## DeepSeek and ZLM / GLM

`cpa-deepseek` and `cpa-zlm` use the `oss` key slot (`CPA_OSS_API_KEY`) and route through `<cpaBaseUrl>/v1/chat/completions` via `openai-completions`. Both providers disable the OpenAI `developer` role (`supportsDeveloperRole: false`), use `max_tokens`, and replay `reasoning_content` across tool-call turns (`requiresReasoningContentOnAssistantMessages: true`).
