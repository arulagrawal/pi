# Provider routing and ban-safety guidance

This configuration separates providers by wire protocol and account-safety rules so that consumer subscriptions are not proxied in ways that violate provider terms.

## Google Antigravity and Gemini

On 1 December 2026, Google updated the Antigravity Additional Terms of Service and FAQ. The terms forbid extracting Antigravity OAuth tokens into third-party software or turning the Antigravity runtime into a raw model proxy for an external agent loop. Running the unmodified `agy` CLI through its supported interfaces, including the Agent Client Protocol (`agy acp`), is permitted.

This configuration enforces that boundary in two places:

1. `extensions/cpa-provider.ts` excludes all models owned by `antigravity` or starting with `gemini-` from CLIProxyAPI routing by default (`allowAntigravityProxy: false`).
2. `npm:pi-antigravity-thin-client` connects Pi to the local `agy acp` process as a thin frontend while Antigravity keeps its own sign-in, system prompt, tools, and conversation loop.

Do not set `allowAntigravityProxy: true` unless your CLIProxyAPI backend uses a paid Google AI Studio or Vertex AI API key rather than a consumer Antigravity OAuth session.

## OpenAI and Codex

OpenAI supports using a ChatGPT subscription with Pi directly through Pi's built-in `/login openai-codex` flow (`docs/subscriptions.md`).

- If your Codex access comes from a personal ChatGPT OAuth subscription, run `/login openai-codex` in Pi instead of multiplexing OAuth sessions through a proxy.
- If your CLIProxyAPI server proxies an authorized OpenAI API key, `cpa-codex` routes OpenAI models to `<cpaBaseUrl>/v1/responses` via `openai-responses`.

## Anthropic and Claude

Anthropic prohibits using Claude Free, Pro, or Max OAuth tokens inside third-party harnesses. Programmatic access from third-party agents requires an Anthropic Console API key.

- `cpa-claude` routes Anthropic models through `<cpaBaseUrl>/v1/messages` via `anthropic-messages` with prompt caching enabled (`promptCache: { short: 300, long: 3600 }`) and `supportsMessageThreads: false`.
- Use an Anthropic API key on the CLIProxyAPI backend rather than consumer OAuth credentials.

## DeepSeek and ZLM / GLM

`cpa-deepseek` and `cpa-zlm` use the separate `oss` key slot (`CPA_OSS_API_KEY`) and route through `<cpaBaseUrl>/v1/chat/completions` via `openai-completions`. Both providers disable the OpenAI `developer` role (`supportsDeveloperRole: false`), use `max_tokens`, and replay `reasoning_content` across tool-call turns (`requiresReasoningContentOnAssistantMessages: true`).
