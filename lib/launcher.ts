import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { pathToFileURL } from "node:url";
import { hydrateAgentDir } from "./hydrate/index.ts";
import { isJsonObject } from "./hydrate/settings.ts";

const PI_CLI = join("node_modules", "@earendil-works", "pi-coding-agent", "dist", "bundle", "cli.js");

function expandHome(path: string, home: string): string {
	if (path === "~") return home;
	return path.startsWith("~/") ? join(home, path.slice(2)) : path;
}

export interface AgentDirSpec {
	readonly dir: string;
	/** True when `--agent-dir` or PI_CODING_AGENT_DIR selected the directory. */
	readonly explicit: boolean;
}

export function resolveAgentDirSpec(
	argv: readonly string[],
	env: Readonly<Record<string, string | undefined>>,
	home: string,
): AgentDirSpec {
	let fromFlag: string | undefined;
	for (let i = 0; i < argv.length; i += 1) {
		const arg = argv[i];
		if (arg === "--") break;
		if (arg === "--agent-dir") {
			fromFlag = argv[i + 1] ?? fromFlag;
			i += 1;
		} else if (arg?.startsWith("--agent-dir=")) {
			fromFlag = arg.slice("--agent-dir=".length);
		}
	}
	const raw = (fromFlag || env.PI_CODING_AGENT_DIR || "").trim();
	return raw
		? { dir: expandHome(raw, home), explicit: true }
		: { dir: join(home, ".pi", "agent"), explicit: false };
}

/** The agent directory Pi will use: `--agent-dir`, then `PI_CODING_AGENT_DIR`, then `~/.pi/agent`. */
export function resolveAgentDir(
	argv: readonly string[],
	env: Readonly<Record<string, string | undefined>>,
	home: string,
): string {
	return resolveAgentDirSpec(argv, env, home).dir;
}

/** Version and help output never touch the agent directory. */
export function shouldSkipHydration(argv: readonly string[]): boolean {
	const separator = argv.indexOf("--");
	const own = separator === -1 ? argv : argv.slice(0, separator);
	return own.some((arg) => ["--version", "-v", "--help", "-h"].includes(arg));
}

/** The `agyBin` the user set, unless it points at a file that no longer exists. */
function configuredAgyBin(agentDir: string, home: string): string | undefined {
	try {
		const config: unknown = JSON.parse(readFileSync(join(agentDir, "antigravity.json"), "utf8"));
		if (!isJsonObject(config) || typeof config.agyBin !== "string" || !config.agyBin.trim()) return undefined;
		const path = expandHome(config.agyBin.trim(), home);
		return existsSync(path) ? path : undefined;
	} catch {
		return undefined;
	}
}

/**
 * Environment for the Pi process. `<root>/bin` joins PATH so agent profiles can name
 * `pi-agy-review`, and the agy wrapper becomes the default agy unless the user chose another.
 *
 * Claude Code, which the claude-bridge provider drives, writes 5-minute cache entries
 * unless ENABLE_PROMPT_CACHING_1H is set, so any pause past 5 minutes (a long `sleep`, a
 * build) re-bills the whole prompt. `PI_CACHE_RETENTION` does not reach that child.
 *
 * Claude traffic tagged as the Agent SDK burns the 5-hour quota faster per token
 * (anthropics/claude-code#97074). Hydration stores CLAUDE_CODE_ENTRYPOINT in auth.json's
 * claude-bridge credential env, which pi-claude-bridge applies after scrubbing inherited
 * Claude Code session variables instead of tagging every child process.
 */
export function launchEnvironment(
	root: string,
	agentDir: string,
	env: Readonly<Record<string, string | undefined>>,
	home: string = homedir(),
): Record<string, string | undefined> {
	const bin = join(root, "bin");
	const next: Record<string, string | undefined> = {
		...env,
		PATH: [bin, env.PATH].filter(Boolean).join(delimiter),
	};
	if (env.ENABLE_PROMPT_CACHING_1H === undefined && env.FORCE_PROMPT_CACHING_5M === undefined) {
		next.ENABLE_PROMPT_CACHING_1H = "1";
	}
	if (!env.PI_AGY_BIN && !configuredAgyBin(agentDir, home)) next.PI_AGY_BIN = join(bin, "agy-pi");
	return next;
}

/**
 * Pi installs a missing package at startup but leaves an existing git checkout on its old
 * commit when a pin moves, so a changed configuration needs one explicit reconcile.
 */
function reconcilePackages(cli: string, agentDir: string): void {
	console.error("Configuration changed: updating Pi packages...");
	const result = spawnSync(process.execPath, [cli, "--agent-dir", agentDir, "update", "--extensions"], {
		stdio: ["ignore", "ignore", "inherit"],
	});
	if (result.status !== 0) {
		console.error("Warning: could not update Pi packages (offline?). Run `pi update --extensions` later.");
	}
}

/** Hydrates the agent directory from `root`, then runs the Pi that `root/node_modules` provides. */
export async function launch(root: string, argv: readonly string[]): Promise<void> {
	const home = homedir();
	const agentDirSpec = resolveAgentDirSpec(argv, process.env, home);
	const agentDir = agentDirSpec.dir;
	const cli = join(root, PI_CLI);
	if (!existsSync(cli)) throw new Error(`Pi is not installed at ${cli}. Run \`npm ci\` in ${root}.`);

	let settingsUpdated = false;
	if (!shouldSkipHydration(argv)) {
		// Pi's main() sets PI_CODING_AGENT_DIR for --agent-dir after launch begins, so
		// hydration must pass the same explicit directory to pi-web-access's path lookup.
		const env = agentDirSpec.explicit ? { ...process.env, PI_CODING_AGENT_DIR: agentDir } : process.env;
		const result = hydrateAgentDir({ agentDir, root, home, env });
		settingsUpdated = result.settingsUpdated;
		if (result.settingsSkippedReason) {
			console.error(`Warning: kept ${join(agentDir, "settings.json")} untouched (${result.settingsSkippedReason}).`);
		}
		if (result.authSkippedReason) {
			console.error(`Warning: kept ${join(agentDir, "auth.json")} untouched (${result.authSkippedReason}).`);
		}
	}

	for (const [key, value] of Object.entries(launchEnvironment(root, agentDir, process.env))) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
	if (settingsUpdated) reconcilePackages(cli, agentDir);
	await import(pathToFileURL(cli).href);
}
