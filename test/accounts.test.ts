import assert from "node:assert/strict";
import { test } from "node:test";
import { addAccount, literalApiKey, normalizeBaseUrl, providerIdFor } from "../src/accounts.ts";
import { parseModelIds } from "../src/discovery.ts";

test("normalizeBaseUrl strips trailing slash and /v1", () => {
	assert.equal(normalizeBaseUrl("https://cpa.example.com/v1/"), "https://cpa.example.com");
	assert.equal(normalizeBaseUrl("http://localhost:8317"), "http://localhost:8317");
	assert.throws(() => normalizeBaseUrl("ftp://x"), /http or https/);
	assert.throws(() => normalizeBaseUrl("nope"), /valid URL/);
});

test("literalApiKey escapes interpolation syntax", () => {
	assert.equal(literalApiKey("sk-abc"), "sk-abc");
	assert.equal(literalApiKey("$HOME"), "$$HOME");
	assert.equal(literalApiKey("!rm"), "$!rm");
});

test("addAccount rejects a duplicate key even on another URL", () => {
	const first = addAccount([], { baseUrl: "https://a.example", key: "k1", modelIds: ["m"] });
	assert.throws(() => addAccount(first, { baseUrl: "https://b.example", key: "k1", modelIds: [] }), /already added/);
});

test("addAccount rejects a reused label and accepts distinct keys", () => {
	const first = addAccount([], { baseUrl: "https://a.example", key: "k1", label: "Team", modelIds: [] });
	assert.equal(first[0]?.id, "cpa-team");
	assert.throws(() => addAccount(first, { baseUrl: "https://a.example", key: "k2", label: "team", modelIds: [] }), /Label/);
	const second = addAccount(first, { baseUrl: "https://a.example", key: "k2", modelIds: [] });
	assert.equal(second.length, 2);
	assert.equal(second[1]?.id, providerIdFor(undefined, "k2"));
});

test("parseModelIds dedupes and drops malformed entries", () => {
	assert.deepEqual(parseModelIds({ data: [{ id: "a" }, { id: "a" }, { id: 3 }, {}] }), ["a"]);
	assert.throws(() => parseModelIds({}), /data array/);
});
