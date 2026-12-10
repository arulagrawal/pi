import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Worker } from "node:worker_threads";
import {
	type Account,
	addAccount,
	isInsecureBaseUrl,
	literalApiKey,
	loadAccounts,
	normalizeBaseUrl,
	providerIdFor,
} from "./accounts.ts";
import { parseModelIds } from "./discovery.ts";

function tempDir(t: test.TestContext): string {
	const dir = mkdtempSync(join(tmpdir(), "pi-cpa-accounts-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	return dir;
}

test("normalizeBaseUrl strips trailing slash and /v1", () => {
	assert.equal(normalizeBaseUrl("https://cpa.example.com/v1/"), "https://cpa.example.com");
	assert.equal(normalizeBaseUrl("http://localhost:8317"), "http://localhost:8317");
	assert.throws(() => normalizeBaseUrl("ftp://x"), /http or https/);
	assert.throws(() => normalizeBaseUrl("nope"), /valid URL/);
});

test("normalizeBaseUrl rejects plain http off loopback", () => {
	assert.throws(() => normalizeBaseUrl("http://cpa.example.com"), /loopback/);
	assert.throws(() => normalizeBaseUrl("http://10.0.0.5:8317"), /loopback/);
	for (const allowed of ["http://localhost:8317", "http://127.0.0.1:8317", "http://127.9.8.7", "http://[::1]:8317"]) {
		assert.equal(normalizeBaseUrl(allowed), allowed);
	}
});

test("isInsecureBaseUrl flags only plain http off loopback", () => {
	assert.equal(isInsecureBaseUrl("http://cpa.example.com"), true);
	assert.equal(isInsecureBaseUrl("https://cpa.example.com"), false);
	assert.equal(isInsecureBaseUrl("http://localhost:8317"), false);
	assert.equal(isInsecureBaseUrl("http://127.0.0.1:8317"), false);
	assert.equal(isInsecureBaseUrl("http://[::1]:8317"), false);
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

test("loadAccounts normalizes baseUrl and skips malformed entries with an indexed warning", (t) => {
	const warn = t.mock.method(console, "warn", () => {});
	const path = join(tempDir(t), "cpa-accounts.json");
	writeFileSync(
		path,
		JSON.stringify({
			accounts: [
				{ id: "cpa-good", baseUrl: "https://good.example/v1/", key: "k1", modelIds: ["m"] },
				{ id: "cpa-bad-url", baseUrl: "ftp://bad.example", key: "k2", modelIds: [] },
				{ baseUrl: "https://missing-id.example", key: "k3" },
			],
		}),
	);

	const accounts = loadAccounts(path);

	assert.deepEqual(accounts, [{ id: "cpa-good", baseUrl: "https://good.example", key: "k1", modelIds: ["m"] }]);
	assert.equal(warn.mock.calls.length, 2);
	assert.match(String(warn.mock.calls[0]?.arguments[0]), /index 1/);
	assert.match(String(warn.mock.calls[1]?.arguments[0]), /index 2/);
});

test("loadAccounts keeps a stored plain-http non-loopback account so status can flag it", (t) => {
	const path = join(tempDir(t), "cpa-accounts.json");
	writeFileSync(
		path,
		JSON.stringify({
			accounts: [{ id: "cpa-legacy", baseUrl: "http://cpa.example.com/v1", key: "k1", modelIds: ["m"] }],
		}),
	);

	const accounts = loadAccounts(path);

	assert.deepEqual(accounts, [{ id: "cpa-legacy", baseUrl: "http://cpa.example.com", key: "k1", modelIds: ["m"] }]);
	assert.equal(isInsecureBaseUrl(accounts[0]!.baseUrl), true);
});

test("overlapping saves never collide and leave one parseable file", async (t) => {
	const dir = tempDir(t);
	const path = join(dir, "cpa-accounts.json");
	const moduleUrl = new URL("./accounts.ts", import.meta.url).href;
	const source = `import { parentPort, workerData } from "node:worker_threads";
import { saveAccounts } from ${JSON.stringify(moduleUrl)};
for (let round = 0; round < 25; round++) saveAccounts(workerData.path, workerData.accounts);
parentPort.postMessage("done");`;
	const workerUrl = new URL(`data:text/javascript,${encodeURIComponent(source)}`);

	const writers = [0, 1, 2, 3].map((index) => {
		const account: Account = {
			id: `cpa-${index}`,
			baseUrl: "https://a.example",
			key: `k${index}`,
			modelIds: [],
		};
		return new Worker(workerUrl, { workerData: { path, accounts: [account] } });
	});
	t.after(() => Promise.all(writers.map((writer) => writer.terminate())));

	const results = await Promise.all(
		writers.map(
			(writer) =>
				new Promise<string>((resolve, reject) => {
					writer.once("message", (message: string) => resolve(message));
					writer.once("error", reject);
				}),
		),
	);

	assert.deepEqual(results, ["done", "done", "done", "done"]);
	const parsed = JSON.parse(readFileSync(path, "utf8")) as { accounts: Account[] };
	assert.equal(parsed.accounts.length, 1);
	assert.match(parsed.accounts[0]!.id, /^cpa-\d$/);
	assert.deepEqual(readdirSync(dir), ["cpa-accounts.json"], "temp files must not survive a save");
});
