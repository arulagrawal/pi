import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

const dir = mkdtempSync(join(tmpdir(), "pi-cpa-"));
process.env.PI_CODING_AGENT_DIR = dir;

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

interface Registered {
	config: any;
}
function boot() {
	const providers = new Map<string, Registered>();
	const commands = new Map<string, any>();
	const handlers = new Map<string, any>();
	const pi = {
		registerProvider: (id: string, config: unknown) => providers.set(id, { config }),
		unregisterProvider: (id: string) => providers.delete(id),
		registerCommand: (name: string, def: unknown) => commands.set(name, def),
		on: (event: string, fn: unknown) => handlers.set(event, fn),
	};
	return { providers, commands, handlers, pi };
}

function callbacks(answers: string[]) {
	return {
		onAuth() {},
		onDeviceCode() {},
		onSelect: async () => undefined,
		onPrompt: async () => answers.shift() ?? "",
	};
}

test("login adds keys, discovers models, rejects duplicates, persists, and refreshes", async () => {
	const { default: extension } = await import("../src/index.ts");
	const a = boot();
	extension(a.pi as never);
	const login = a.providers.get("cpa")!.config.oauth.login;

	await login(callbacks([baseUrl, "key-a", "a"]));
	await login(callbacks(["", "key-b", ""]));
	await assert.rejects(login(callbacks(["", "key-a", "again"])), /already added/);
	await assert.rejects(login(callbacks(["", "bad", ""])), /rejected the key/);

	assert.deepEqual(
		a.providers.get("cpa-a")!.config.models.map((m: any) => m.id),
		["glm-5.3", "custom-one"],
	);
	assert.equal(a.providers.get("cpa-a")!.config.baseUrl, `${baseUrl}/v1`);
	const bId = [...a.providers.keys()].find((id) => id !== "cpa" && id !== "cpa-a")!;
	assert.deepEqual(a.providers.get(bId)!.config.models.map((m: any) => m.id), ["deepseek-v4-pro"]);

	const file = join(dir, "cpa-accounts.json");
	assert.equal(statSync(file).mode & 0o777, 0o600);
	assert.equal(JSON.parse(readFileSync(file, "utf8")).accounts.length, 2);

	const b = boot();
	extension(b.pi as never);
	assert.equal(b.providers.get("cpa-a")!.config.models.length, 2);

	keyModels["key-a"]!.push("brand-new");
	const notes: string[] = [];
	await b.handlers.get("session_start")({ reason: "startup" });
	assert.ok(b.providers.get("cpa-a")!.config.models.some((m: any) => m.id === "brand-new"));

	keyModels["key-a"]!.push("manual-new");
	await b.commands.get("cpa-refresh").handler("", { ui: { notify: (m: string) => notes.push(m) } });
	assert.ok(b.providers.get("cpa-a")!.config.models.some((m: any) => m.id === "manual-new"));
	assert.match(notes[0]!, /cpa-a: 4 models/);

	await b.commands.get("cpa-remove").handler("cpa-a", { ui: { notify() {} } });
	assert.equal(b.providers.has("cpa-a"), false);
});
