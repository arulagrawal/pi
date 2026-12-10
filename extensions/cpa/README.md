# cpa

A [Pi](https://github.com/earendil-works/pi) extension that connects Pi to a [CLIProxyAPI](https://github.com/router-for-me/CLIProxyAPI) (CPA) instance. Add one key at a time with `/login`. Pi asks the server which models each key can use and registers them as a provider.

This extension ships with [arulagrawal/pi](../../README.md). It used to live in its own repository, `pi-cpa`.

## Add a key

1. Run `/login`, choose **Sign in with an account**, then choose **CPA**.
2. Enter the CPA URL. Later logins default to the last URL you used.
3. Enter the API key.
4. Enter an optional label. The label becomes the provider id (`cpa-<label>`). Without one, the id is `cpa-<6 hex chars of the key hash>`.

Pi calls `GET <url>/v1/models` with the key. A rejected key or an unreachable server fails the login and saves nothing. A key that is already added fails with `That key is already added as <id>`, even against a different URL.

Repeat `/login` for each key. Each key becomes its own provider with its own models, so the model picker shows `cpa-team/glm-5.3` and `cpa-oss/glm-5.3` separately.

If Pi prints `no default model is configured for provider "cpa"` after login, ignore it and pick a model with `/model`. The key was saved.

## Refresh models

| Trigger | Behavior |
| --- | --- |
| Pi startup | Registers cached models at once, then re-runs discovery for every key in the background. |
| `/cpa-refresh` | Re-runs discovery for every key. `/cpa-refresh <provider-id>` refreshes one. |

A failed refresh keeps the cached models and reports the error. Run `/cpa-status` to see each key, its URL, its model count, and its last refresh error.

## Remove a key

Run `/cpa-remove <provider-id>`.

## Storage

Keys live in `<pi agent dir>/cpa-accounts.json` with mode `0600`, next to Pi's `auth.json`. Pi's own credential store holds one credential per provider, so it cannot hold several keys for one CPA.

## Model metadata

`/v1/models` returns only ids. When an id matches a model in Pi's built-in catalog (case-insensitive), the extension borrows its context window, output limit, reasoning support, input types, and OpenAI-compat flags. Other ids get a 128k context, a 16k output limit, and text input. Cost is always zero. Every model uses the `openai-completions` API at `<url>/v1`.

## Development

Run `npm run check` from the repository root. Tests for this extension are `accounts.test.ts` and `index.test.ts` in this directory.
