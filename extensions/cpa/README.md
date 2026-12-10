# cpa

A [Pi](https://github.com/earendil-works/pi) extension that connects Pi to a [CLIProxyAPI](https://github.com/router-for-me/CLIProxyAPI) (CPA) instance. Add one key at a time with `/login`. Pi asks the server which models each key can use and registers them as a provider.

This extension ships with [arulagrawal/pi](../../README.md). It used to live in its own repository, `pi-cpa`.

## Add a key

1. Run `/login`, choose **Sign in with an API key**, then choose **CPA**.
2. Enter the CPA URL. Later logins default to the last URL you used.
3. Enter the API key. Pi 1.9's `/login` dialog does not mask it, even for built-in providers. `pi auth login` in a shell does.
4. Enter an optional label. The label becomes the provider id (`cpa-<label>`). Without one, the id is `cpa-<6 hex chars of the key hash>`.

Pi calls `GET <url>/v1/models` with the key. A rejected key or an unreachable server fails the login and saves nothing. A key that is already added fails with `That key is already added as <id>`, even against a different URL.

Repeat `/login` for each key. Each key becomes its own provider with its own models, so the model picker shows `cpa-team/glm-5.3` and `cpa-oss/glm-5.3` separately.

Pi prints `Saved API key for CPA, but no default model is configured for provider "cpa". Use /model to select a model.` when the session has no model selected yet. The key is saved; choose any model once with `/model` and later logins show no such message. The message cannot be suppressed: the `cpa` login entry only collects keys and has no default model, and Pi reports that for every non-built-in provider after an API-key login.

## Refresh models

| Trigger | Behavior |
| --- | --- |
| Pi model-catalog refresh (interactive and RPC startup) | Pi calls this extension's documented `refreshModels` hook, which re-runs discovery for every key in the background. |
| `/cpa-refresh` | Runs Pi's provider refresh for every key. `/cpa-refresh <provider-id>` refreshes one. |

A failed refresh keeps the cached models. The error reaches Pi's refresh result, so `/cpa-refresh` reports `FAILED (...)`, and `/cpa-status` shows the last refresh error. Print mode uses the cached model list; run Pi interactively once (or `/cpa-refresh`) to pick up a changed catalog.

## Remove a key

Run `/cpa-remove <provider-id>`.

## Storage

Keys live in `<pi agent dir>/cpa-accounts.json` with mode `0600`, next to Pi's `auth.json`. Pi's credential store holds one credential per provider, so it cannot hold several keys for one CPA. Pi's native API-key login still requires one stored credential for the `cpa` login entry; the extension saves an inert placeholder there (`cpa`) that is never used for a request because that entry lists no models. Real keys stay in `cpa-accounts.json`.

## URL security

A key is only accepted over `https:`, or over plain `http:` when the host is loopback: `localhost`, `127.0.0.0/8`, or `::1`. Any other plain-http URL is rejected with `Plain http is only allowed for loopback hosts ...; use https for <host>.`

Older `cpa-accounts.json` files may still contain a plain-http non-loopback URL. Such an account loads, but it is never registered as a provider and its key is never sent: `/cpa-status` marks it `insecure (http)`, and `/cpa-refresh` reports `FAILED (insecure (http), key not sent)`. Re-add the key with an `https` URL to use it, then `/cpa-remove` the old one.

## Model metadata

`/v1/models` returns only ids. When an id matches a model in Pi's built-in catalog (case-insensitive), the extension borrows its context window, output limit, reasoning support, input types, and OpenAI-compat flags. Other ids get a 128k context, a 16k output limit, and text input. Cost is always zero. Every model uses the `openai-completions` API at `<url>/v1`.

## Development

Run `npm run check` from the repository root. Tests for this extension are `accounts.test.ts` and `index.test.ts` in this directory.