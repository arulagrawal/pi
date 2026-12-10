import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { providerIdFor } from "./accounts.ts";

const keyModels: Record<string, string[]> = { "key-a": ["glm-5.3", "custom-one"], "key-b": ["deepseek-v4-pro"] };
let server: Server;
let baseUrl: string;

before(async () => {
	server = createServer((req, res) => {
		const key = (req.headers.authorization ?? "").replace("Bearer ", "");
		const ids = keyModels[key];
		if (!ids) {
			res.writeHead(401).end();
			return;
		}
		res.writeHead(200, { "content-type": "application/json" });
		res.end(JSON.stringify({ data: ids.map((id) => ({ id })) }));
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => server.close());

interface RegisteredProvider {
	config: any;
}
interface Prompt {
	type: string;
	message: string;
	placeholder?: string;
}

function freshAgentDir(name: string): string {
	const dir = mkdtempSync(join(tmpdir(), `pi-cpa-${name}-`));
	process.env.PI_CODING_AGENT_DIR = dir;
	return dir;
}

function boot() {
	const providers = new Map<string, RegisteredProvider>();
	const commands = new Map<string, any>();
	const pi = {
		registerProvider: (idOrProvider: string | { id: string }, config?: unknown) => {
			if (typeof idOrProvider === "string") providers.set(idOrProvider, { config });
			else providers.set(idOrProvider.id, { config: idOrProvider });
		},
		unregisterProvider: (id: string) => providers.delete(id),
		registerCommand: (name: string, def: unknown) => commands.set(name, def),
	};
	return { providers, commands, pi };
}

/** Minimal stand-in for the ModelRegistry refresh that Pi runs: calls each provider's refreshModels hook. */
function modelRegistry(providers: Map<string, RegisteredProvider>) {
	return {
		async refresh(options: { providers?: string[]; signal?: AbortSignal } = {}) {
			const errors = new Map<string, Error>();
			const signal = options.signal ?? new AbortController().signal;
			const ids = options.providers ?? [...providers.keys()];
			for (const id of ids) {
				const config = providers.get(id)?.config;
				if (typeof config?.refreshModels !== "function") continue;
				try {
					const models = await config.refreshModels({ allowNetwork: true, signal, publish: async () => true });
					config.models = models;
				} catch (error) {
					errors.set(id, error instanceof Error ? error : new Error(String(error)));
				}
			}
			return { aborted: false, errors };
		},
	};
}

function commandContext(providers: Map<string, RegisteredProvider>, notes: string[], levels: string[] = []) {
	return {
		signal: new AbortController().signal,
		ui: {
			notify: (message: string, level: string) => {
				notes.push(message);
				levels.push(level);
			},
		},
		modelRegistry: modelRegistry(providers),
	};
}

function interaction(answers: string[]) {
	const prompts: Prompt[] = [];
	return {
		signal: new AbortController().signal,
		prompts,
		prompt: async (prompt: Prompt) => {
			prompts.push(prompt);
			return answers.shift() ?? "";
		},
		notify() {},
	};
}

async function extensionModule() {
	return (await import("./index.ts")).default;
}

test("login uses native api-key auth and adds one provider per key", async () => {
	const dir = freshAgentDir("login");
	const extension = await extensionModule();
	const a = boot();
	extension(a.pi as never);

	const entry = a.providers.get("cpa")!.config;
	assert.equal(typeof entry.auth.apiKey.login, "function");
	assert.equal(entry.oauth, undefined);
	const login = entry.auth.apiKey.login;

	const first = interaction([baseUrl, "key-a", "a"]);
	assert.deepEqual(await login(first), { type: "api_key", key: "cpa" });
	assert.deepEqual(
		first.prompts.map((p) => p.type),
		["text", "secret", "text"],
		"the key prompt must be the masked secret type",
	);

	await login(interaction(["", "key-b", ""]));
	await assert.rejects(login(interaction(["", "key-a", "again"])), /already added/);
	await assert.rejects(login(interaction(["", "bad", ""])), /rejected the key/);
	await assert.rejects(login(interaction(["http://cpa.example.com", "key-c", ""])), /loopback/);

	assert.deepEqual(
		a.providers.get("cpa-a")!.config.models.map((m: any) => m.id),
		["glm-5.3", "custom-one"],
	);
	assert.equal(a.providers.get("cpa-a")!.config.baseUrl, `${baseUrl}/v1`);
	const bId = providerIdFor(undefined, "key-b");
	assert.deepEqual(a.providers.get(bId)!.config.models.map((m: any) => m.id), ["deepseek-v4-pro"]);

	const file = join(dir, "cpa-accounts.json");
	assert.equal(statSync(file).mode & 0o777, 0o600);
	assert.equal(JSON.parse(readFileSync(file, "utf8")).accounts.length, 2);
});

test("refreshModels refreshes catalogs, persists them, and /cpa-refresh reports the counts", async () => {
	const dir = freshAgentDir("refresh");
	const extension = await extensionModule();
	const a = boot();
	extension(a.pi as never);
	await a.providers.get("cpa")!.config.auth.apiKey.login(interaction([baseUrl, "key-a", "a"]));
	await a.providers.get("cpa")!.config.auth.apiKey.login(interaction(["", "key-b", ""]));

	const b = boot();
	extension(b.pi as never);
	assert.equal(b.providers.get("cpa-a")!.config.models.length, 2);

	keyModels["key-a"]!.push("brand-new");
	const startup = modelRegistry(b.providers);
	await startup.refresh({ providers: [...b.providers.keys()] });
	assert.ok(b.providers.get("cpa-a")!.config.models.some((m: any) => m.id === "brand-new"));
	const stored = JSON.parse(readFileSync(join(dir, "cpa-accounts.json"), "utf8"));
	assert.deepEqual(
		stored.accounts.find((account: any) => account.id === "cpa-a").modelIds,
		["glm-5.3", "custom-one", "brand-new"],
	);

	keyModels["key-a"]!.push("manual-new");
	const notes: string[] = [];
	await b.commands.get("cpa-refresh").handler("", commandContext(b.providers, notes));
	assert.ok(b.providers.get("cpa-a")!.config.models.some((m: any) => m.id === "manual-new"));
	assert.match(notes[0]!, /cpa-a: 4 models/);

	await b.commands.get("cpa-remove").handler("cpa-a", { ui: { notify() {} } });
	assert.equal(b.providers.has("cpa-a"), false);
});

test("a failed refresh surfaces its error in /cpa-refresh and /cpa-status", async () => {
	freshAgentDir("failure");
	const extension = await extensionModule();
	const a = boot();
	extension(a.pi as never);
	const saved = keyModels["key-a"];
	keyModels["key-a"] = ["glm-5.3", "custom-one"];
	await a.providers.get("cpa")!.config.auth.apiKey.login(interaction([baseUrl, "key-a", "a"]));

	const b = boot();
	extension(b.pi as never);
	delete keyModels["key-a"];
	try {
		const notes: string[] = [];
		const levels: string[] = [];
		await b.commands.get("cpa-refresh").handler("cpa-a", commandContext(b.providers, notes, levels));
		assert.match(notes[0]!, /cpa-a: FAILED \(.*rejected the key \(HTTP 401\)\.?\), kept 2 cached/);
		assert.equal(levels[0], "warning");

		const status: string[] = [];
		await b.commands.get("cpa-status").handler("", { ui: { notify: (message: string) => status.push(message) } });
		assert.match(status[0]!, /last refresh failed: .*rejected the key/);
	} finally {
		if (saved) keyModels["key-a"] = saved;
	}
});

test("a stored plain-http account loads, is flagged, and is never sent to the server", async () => {
	const dir = freshAgentDir("insecure");
	writeFileSync(
		join(dir, "cpa-accounts.json"),
		JSON.stringify({
			accounts: [{ id: "cpa-legacy", baseUrl: "http://cpa.example.com/v1", key: "key-a", modelIds: ["glm-5.3"] }],
		}),
	);
	const extension = await extensionModule();
	const a = boot();
	extension(a.pi as never);

	assert.equal(a.providers.has("cpa-legacy"), false, "the insecure provider must not be registered");

	const status: string[] = [];
	await a.commands.get("cpa-status").handler("", { ui: { notify: (message: string) => status.push(message) } });
	assert.match(status[0]!, /cpa-legacy {2}http:\/\/cpa\.example\.com {2}insecure \(http\) {2}key …ey-a {2}1 models/);

	const notes: string[] = [];
	await a.commands.get("cpa-refresh").handler("", commandContext(a.providers, notes));
	assert.match(notes[0]!, /cpa-legacy: FAILED \(insecure \(http\), key not sent\), kept 1 cached/);
});