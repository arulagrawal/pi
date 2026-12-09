import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
	extractBundledNpmNames,
	extractGitPackageName,
	extractNpmPackageName,
	hydrateAgentDir,
	mergeNixSettings,
	NIX_MANAGED_STATE_FILE,
	resolveTargetAgentDir,
	shouldSkipHydration,
} from "../src/nix-hydrate.ts";

const BUNDLED = [
	"pi-antigravity-thin-client",
	"pi-claude-bridge",
	"@narumitw/pi-plan-mode",
	"pi-web-access",
];

const repo = fileURLToPath(new URL("../", import.meta.url));
const packagedConfig = process.env.PI_TEST_NIX_CONFIG ?? repo;

test("Nix bundles every configured extension except the optional pstack checkout", () => {
	const settings = JSON.parse(readFileSync(join(repo, "config/settings.json"), "utf8"));
	const manifest: unknown = JSON.parse(readFileSync(join(packagedConfig, "nix/package.json"), "utf8"));
	const configured = settings.packages.filter((entry: string) => entry !== "git:github.com/arulagrawal/pstack");
	const names = configured.map((entry: string) => extractNpmPackageName(entry) ?? extractGitPackageName(entry));
	assert.deepEqual(extractBundledNpmNames(manifest).sort(), names.sort());
});

test("Nix hydration installs all repo agent profiles and preserves overrides", (t) => {
	const agentDir = mkdtempSync(join(tmpdir(), "pi-nix-profiles-"));
	t.after(() => rmSync(agentDir, { recursive: true, force: true }));
	const run = () => spawnSync(process.execPath, [
		join(packagedConfig, "scripts/nix-hydrate.ts"),
		"--store-package-dir", packagedConfig,
		"--store-node-modules-dir", join(repo, "node_modules"),
		"--runtime-manifest", join(packagedConfig, "nix/package.json"),
		"--", "--agent-dir", agentDir,
	], { encoding: "utf8" });

	const first = run();
	assert.equal(first.status, 0, first.stderr);
	const templates = join(repo, "config/agents");
	const installed = join(agentDir, "agents");
	const profiles = readdirSync(templates).filter((file) => file.endsWith(".md"));
	assert.deepEqual(readdirSync(installed), profiles);
	for (const profile of profiles) {
		assert.equal(readFileSync(join(installed, profile), "utf8"), readFileSync(join(templates, profile), "utf8"));
	}

	const overridden = join(installed, "agy-hydrogen.md");
	writeFileSync(overridden, "# My profile\n");
	const second = run();
	assert.equal(second.status, 0, second.stderr);
	assert.equal(readFileSync(overridden, "utf8"), "# My profile\n");
});

test("resolveTargetAgentDir honors --agent-dir over env and default", () => {
	const home = "/home/tester";
	assert.equal(resolveTargetAgentDir([], {}, home), "/home/tester/.pi/agent");
	assert.equal(
		resolveTargetAgentDir([], { PI_CODING_AGENT_DIR: "~/custom-agent" }, home),
		"/home/tester/custom-agent",
	);
	assert.equal(
		resolveTargetAgentDir(
			["--agent-dir", "/tmp/a", "--agent-dir=~/b"],
			{ PI_CODING_AGENT_DIR: "/ignored" },
			home,
		),
		"/home/tester/b",
	);
	assert.equal(
		resolveTargetAgentDir(["--", "--agent-dir", "/after-sep"], {}, home),
		"/home/tester/.pi/agent",
	);
});

test("shouldSkipHydration skips pure version and help flags before --", () => {
	assert.equal(shouldSkipHydration(["--version"]), true);
	assert.equal(shouldSkipHydration(["-v"]), true);
	assert.equal(shouldSkipHydration(["install", "--help"]), true);
	assert.equal(shouldSkipHydration(["--", "--version"]), false);
	assert.equal(shouldSkipHydration(["list"]), false);
	assert.equal(shouldSkipHydration(["--list-models"]), false);
});

test("extractNpmPackageName handles scoped, unscoped, and versioned specs", () => {
	assert.equal(extractNpmPackageName("npm:pi-web-access"), "pi-web-access");
	assert.equal(extractNpmPackageName("npm:pi-web-access@0.48.0"), "pi-web-access");
	assert.equal(extractNpmPackageName("npm:@narumitw/pi-plan-mode"), "@narumitw/pi-plan-mode");
	assert.equal(
		extractNpmPackageName("npm:@narumitw/pi-plan-mode@0.64.0"),
		"@narumitw/pi-plan-mode",
	);
	assert.equal(extractNpmPackageName("git:github.com/arulagrawal/pstack"), undefined);
	assert.equal(extractNpmPackageName("/nix/store/abc-pi"), undefined);
});

test("extractGitPackageName reads the repo from github git specs", () => {
	assert.equal(extractGitPackageName("git:github.com/arulagrawal/pi-cpa"), "pi-cpa");
	assert.equal(extractGitPackageName("git:github.com/arulagrawal/pi-cpa@v1"), "pi-cpa");
	assert.equal(extractGitPackageName("git:github.com/arulagrawal/pi-cpa.git"), "pi-cpa");
	assert.equal(extractGitPackageName("npm:pi-cpa"), undefined);
});

test("bundled git packages replace the git spec and supersede a user's own install", () => {
	const merged = mergeNixSettings({
		existing: { packages: ["git:github.com/arulagrawal/pi-cpa", "git:github.com/arulagrawal/pstack"] },
		template: { packages: ["git:github.com/arulagrawal/pi-cpa", "git:github.com/arulagrawal/pstack"] },
		storePackageDir: "/nix/store/x-arul-pi-config",
		storeNodeModulesDir: "/nix/store/x-runtime/lib/node_modules",
		bundledNpmNames: ["pi-cpa"],
		isArulPiConfigDir: () => false,
	});
	assert.deepEqual(merged.packages, [
		"/nix/store/x-arul-pi-config",
		"/nix/store/x-runtime/lib/node_modules/pi-cpa",
		"git:github.com/arulagrawal/pstack",
	]);
});

test("extractBundledNpmNames includes bundledGitPackages", () => {
	assert.deepEqual(
		extractBundledNpmNames({ dependencies: { a: "1", "@earendil-works/pi-coding-agent": "1" }, bundledGitPackages: ["pi-cpa"] }),
		["a", "pi-cpa"],
	);
});

test("extractBundledNpmNames excludes @earendil-works/pi-coding-agent", () => {
	const names = extractBundledNpmNames({
		dependencies: {
			"@earendil-works/pi-coding-agent": "1.8.0",
			"pi-web-access": "0.48.0",
			"@narumitw/pi-plan-mode": "0.64.0",
		},
	});
	assert.deepEqual(names, ["pi-web-access", "@narumitw/pi-plan-mode"]);
});

test("mergeNixSettings replaces old nix store, local repo, and bundled npm entries while keeping user settings and custom packages", () => {
	const storePkg = "/nix/store/new-arul-pi-config";
	const storeNm = "/nix/store/new-runtime/lib/node_modules";

	const template = {
		defaultProvider: "claude-bridge",
		defaultModel: "claude-sonnet-5-5",
		skills: ["git/github.com/arulagrawal/pstack/pi/skills"],
		packages: [
			"npm:pi-antigravity-thin-client",
			"npm:pi-claude-bridge",
			"npm:@narumitw/pi-plan-mode",
			"npm:pi-web-access",
			"git:github.com/arulagrawal/pstack",
		],
	};

	const existing = {
		defaultProvider: "openai-codex",
		defaultModel: "gpt-6-codex",
		skills: ["custom/skills"],
		packages: [
			"/home/arul/repos/pi",
			"/nix/store/old-arul-pi-config",
			"/nix/store/old-runtime/lib/node_modules/pi-web-access",
			"npm:pi-claude-bridge@0.12.0",
			"npm:user-custom-plugin",
			"git:github.com/arulagrawal/pstack",
		],
	};

	const merged = mergeNixSettings({
		existing,
		template,
		storePackageDir: storePkg,
		storeNodeModulesDir: storeNm,
		bundledNpmNames: BUNDLED,
		isArulPiConfigDir: (dir) => dir === "/home/arul/repos/pi",
	});

	assert.equal(merged.defaultProvider, "openai-codex");
	assert.equal(merged.defaultModel, "gpt-6-codex");
	assert.deepEqual(merged.skills, [
		"git/github.com/arulagrawal/pstack/pi/skills",
		"custom/skills",
	]);
	assert.deepEqual(merged.packages, [
		storePkg,
		`${storeNm}/pi-antigravity-thin-client`,
		`${storeNm}/pi-claude-bridge`,
		`${storeNm}/@narumitw/pi-plan-mode`,
		`${storeNm}/pi-web-access`,
		"git:github.com/arulagrawal/pstack",
		"npm:user-custom-plugin",
	]);
});

test("hydrateAgentDir creates files, auto-updates untouched managed files, and preserves user edits", () => {
	const root = mkdtempSync(join(tmpdir(), "nix-hydrate-test-"));
	try {
		const agentDir = join(root, "agent");
		const configV1 = join(root, "config-v1");
		const configV2 = join(root, "config-v2");
		mkdirSync(configV1, { recursive: true });
		mkdirSync(configV2, { recursive: true });

		const settingsTemplate = {
			defaultModel: "claude-sonnet-5-5",
			packages: ["npm:pi-web-access", "git:github.com/arulagrawal/pstack"],
			skills: ["git/github.com/arulagrawal/pstack/pi/skills"],
		};
		writeFileSync(join(configV1, "settings.json"), JSON.stringify(settingsTemplate));
		writeFileSync(join(configV1, "AGENTS.md"), "# Agents v1\n");
		writeFileSync(join(configV1, "keybindings.json"), '{"v":1}\n');
		writeFileSync(join(configV1, "antigravity.json"), '{"agyExecutionMode":"accept-edits"}\n');

		const r1 = hydrateAgentDir({
			agentDir,
			configDir: configV1,
			storePackageDir: "/nix/store/v1-arul-pi-config",
			storeNodeModulesDir: "/nix/store/v1-runtime/lib/node_modules",
			bundledNpmNames: ["pi-web-access"],
		});

		assert.equal(r1.settingsUpdated, true);
		assert.deepEqual(r1.files, {
			"AGENTS.md": "created",
			"keybindings.json": "created",
			"antigravity.json": "created",
		});

		// Second run with same inputs is a no-op.
		const r2 = hydrateAgentDir({
			agentDir,
			configDir: configV1,
			storePackageDir: "/nix/store/v1-arul-pi-config",
			storeNodeModulesDir: "/nix/store/v1-runtime/lib/node_modules",
			bundledNpmNames: ["pi-web-access"],
		});
		assert.equal(r2.settingsUpdated, false);
		assert.deepEqual(r2.files, {
			"AGENTS.md": "unchanged",
			"keybindings.json": "unchanged",
			"antigravity.json": "unchanged",
		});

		// Simulate user editing AGENTS.md while leaving keybindings.json untouched.
		writeFileSync(join(agentDir, "AGENTS.md"), "# My Custom Agents\n");

		writeFileSync(join(configV2, "settings.json"), JSON.stringify(settingsTemplate));
		writeFileSync(join(configV2, "AGENTS.md"), "# Agents v2\n");
		writeFileSync(join(configV2, "keybindings.json"), '{"v":2}\n');
		writeFileSync(join(configV2, "antigravity.json"), '{"agyExecutionMode":"accept-edits"}\n');

		const r3 = hydrateAgentDir({
			agentDir,
			configDir: configV2,
			storePackageDir: "/nix/store/v2-arul-pi-config",
			storeNodeModulesDir: "/nix/store/v2-runtime/lib/node_modules",
			bundledNpmNames: ["pi-web-access"],
		});

		assert.equal(r3.settingsUpdated, true);
		assert.deepEqual(r3.files, {
			"AGENTS.md": "preserved-user-edit",
			"keybindings.json": "updated",
			"antigravity.json": "unchanged",
		});
		assert.equal(readFileSync(join(agentDir, "AGENTS.md"), "utf8"), "# My Custom Agents\n");
		assert.equal(readFileSync(join(agentDir, "keybindings.json"), "utf8"), '{"v":2}\n');

		const settings = JSON.parse(readFileSync(join(agentDir, "settings.json"), "utf8"));
		assert.deepEqual(settings.packages, [
			"/nix/store/v2-arul-pi-config",
			"/nix/store/v2-runtime/lib/node_modules/pi-web-access",
			"git:github.com/arulagrawal/pstack",
		]);

		const marker = JSON.parse(readFileSync(join(agentDir, NIX_MANAGED_STATE_FILE), "utf8"));
		assert.ok(marker.managedFileHashes["keybindings.json"]);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("hydrateAgentDir leaves malformed settings.json untouched and reports reason", () => {
	const root = mkdtempSync(join(tmpdir(), "nix-hydrate-bad-"));
	try {
		const agentDir = join(root, "agent");
		const configDir = join(root, "config");
		mkdirSync(agentDir, { recursive: true });
		mkdirSync(configDir, { recursive: true });

		writeFileSync(join(configDir, "settings.json"), '{"packages":[]}');
		writeFileSync(join(agentDir, "settings.json"), "{ not valid json");

		const res = hydrateAgentDir({
			agentDir,
			configDir,
			storePackageDir: "/nix/store/v1-arul-pi-config",
			storeNodeModulesDir: "/nix/store/v1-runtime/lib/node_modules",
			bundledNpmNames: [],
		});

		assert.equal(res.settingsUpdated, false);
		assert.match(res.settingsSkippedReason ?? "", /invalid JSON/);
		assert.equal(readFileSync(join(agentDir, "settings.json"), "utf8"), "{ not valid json");
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});
