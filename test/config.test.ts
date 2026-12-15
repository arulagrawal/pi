import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { bundledPackageNames, gitPackageName, npmPackageName } from "../lib/hydrate/settings.ts";

const repo = fileURLToPath(new URL("..", import.meta.url));
const readJson = (path: string): Record<string, any> => JSON.parse(readFileSync(join(repo, path), "utf8"));

test("every bundled dependency is a Pi package pinned to an exact version", () => {
	const manifest = readJson("package.json");
	for (const [name, version] of Object.entries<string>(manifest.dependencies)) {
		assert.match(version, /^\d+\.\d+\.\d+$/, `${name} must be pinned`);
		const pkg = readJson(join("node_modules", name, "package.json"));
		assert.ok(pkg.pi || pkg.keywords?.includes("pi-package"), `${name} is not a Pi package`);
	}
});

test("settings template lists no package that the manifest already bundles", () => {
	const bundled = new Set(bundledPackageNames(readJson("package.json")));
	for (const entry of (readJson("config/settings.json").packages ?? []) as string[]) {
		const name = npmPackageName(entry) ?? gitPackageName(entry);
		assert.ok(name && !bundled.has(name), `${entry} is bundled through package.json`);
	}
});

test("every extension directory has an index.ts the manifest can load", () => {
	const dirs = readdirSync(join(repo, "extensions"), { withFileTypes: true }).filter((entry) => entry.isDirectory());
	for (const dir of dirs) assert.ok(existsSync(join(repo, "extensions", dir.name, "index.ts")), `${dir.name}/index.ts`);
});

test("every external agent runner profile names an executable in bin/", () => {
	const profiles = readdirSync(join(repo, "config", "agents")).filter((file) => file.endsWith(".md"));
	for (const profile of profiles) {
		const command = /^\s+command: (\S+)$/m.exec(readFileSync(join(repo, "config", "agents", profile), "utf8"))?.[1];
		assert.ok(command && existsSync(join(repo, "bin", command)), `${profile} runs ${command}`);
	}
});

test("bundled tool packages keep their tools fixed from the first request", () => {
	// A tool added mid-session invalidates the Codex prompt cache and drops earlier reasoning.
	assert.equal(readJson("config/extensions/subagent/config.json").toolActivation, "eager");
	assert.equal(readJson("config/web-search.json").toolActivation, "eager");
});

test("git packages in the settings template are pinned to a commit", () => {
	for (const entry of (readJson("config/settings.json").packages ?? []) as string[]) {
		if (entry.startsWith("git:")) assert.match(entry, /@[0-9a-f]{40}$/, `${entry} must pin a commit`);
	}
});
