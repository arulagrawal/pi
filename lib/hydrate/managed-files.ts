import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { isJsonObject } from "./settings.ts";

/** Config files copied into the agent dir. Each one is overwritten only while the user has not edited it. */
export const MANAGED_CONFIG_FILES = [
	"AGENTS.md",
	"keybindings.json",
	"antigravity.json",
	// pi-subagents reads this one only from `~/.pi/agent/extensions/subagent/config.json`.
	"extensions/subagent/config.json",
	// pi-web-access reads its activation mode from `~/.pi/agent/web-search.json`.
	"web-search.json",
] as const;

export const MANAGED_STATE_FILE = ".managed-config.json";
/** Name used before the config stopped being Nix-only. Read once so existing installs keep their history. */
const LEGACY_STATE_FILE = ".nix-managed.json";

export type ManagedFileAction = "created" | "updated" | "unchanged" | "preserved-user-edit";

export interface ManagedFilesOptions {
	readonly env?: Readonly<Record<string, string | undefined>>;
	readonly home?: string;
}

/**
 * The directory pi-web-access resolves for web-search.json, mirroring its precedence:
 * PI_CODING_AGENT_DIR (or an explicit agent dir), then XDG_CONFIG_HOME, then legacy
 * ~/.pi, then ~/.pi/agent. A legacy or XDG config must not be shadowed by creating a
 * new ~/.pi/agent/web-search.json.
 */
export function resolveWebSearchConfigDir(
	agentDir: string,
	env: Readonly<Record<string, string | undefined>> = process.env,
	home: string = homedir(),
): string {
	const defaultAgentDir = join(home, ".pi", "agent");
	if (env.PI_CODING_AGENT_DIR || agentDir !== defaultAgentDir) return agentDir;

	const xdgConfigHome = env.XDG_CONFIG_HOME;
	if (xdgConfigHome) {
		const xdgDir = join(xdgConfigHome, "pi");
		if (existsSync(join(xdgDir, "web-search.json"))) return xdgDir;
		const legacyDir = join(home, ".pi");
		if (existsSync(join(legacyDir, "web-search.json"))) return legacyDir;
		return xdgDir;
	}

	const legacyDir = join(home, ".pi");
	if (!existsSync(join(agentDir, "web-search.json")) && existsSync(join(legacyDir, "web-search.json"))) {
		return legacyDir;
	}
	return agentDir;
}

interface ManagedState {
	readonly hashes: Readonly<Record<string, string>>;
}

function sha256(content: Buffer): string {
	return createHash("sha256").update(content).digest("hex");
}

function readState(path: string): ManagedState {
	try {
		const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
		if (!isJsonObject(parsed) || !isJsonObject(parsed.hashes)) return { hashes: {} };
		const hashes: Record<string, string> = {};
		for (const [name, hash] of Object.entries(parsed.hashes)) {
			if (typeof hash === "string") hashes[name] = hash;
		}
		return { hashes };
	} catch {
		// An unreadable marker means "nothing is ours yet", so user edits are never overwritten.
		return { hashes: {} };
	}
}

function agentProfiles(configDir: string): string[] {
	const dir = join(configDir, "agents");
	if (!existsSync(dir)) return [];
	return readdirSync(dir, { withFileTypes: true })
		.filter((entry) => entry.isFile() && entry.name.endsWith(".md"))
		.map((entry) => join("agents", entry.name));
}

/**
 * Copies config templates into the agent dir. A file is replaced only when its current
 * content is the one this function wrote last time, so edits made by the user survive updates.
 */
export function syncManagedFiles(
	configDir: string,
	agentDir: string,
	options: ManagedFilesOptions = {},
): Record<string, ManagedFileAction> {
	const statePath = join(agentDir, MANAGED_STATE_FILE);
	const previous = existsSync(statePath) ? readState(statePath) : readState(join(agentDir, LEGACY_STATE_FILE));
	const hashes: Record<string, string> = { ...previous.hashes };
	const actions: Record<string, ManagedFileAction> = {};
	let stateChanged = false;

	const profiles = agentProfiles(configDir);
	if (profiles.length > 0) mkdirSync(join(agentDir, "agents"), { recursive: true });

	for (const name of [...MANAGED_CONFIG_FILES, ...profiles]) {
		const sourcePath = join(configDir, name);
		if (!existsSync(sourcePath)) continue;
		const source = readFileSync(sourcePath);
		const sourceHash = sha256(source);
		const targetPath =
			name === "web-search.json"
				? join(resolveWebSearchConfigDir(agentDir, options.env, options.home), name)
				: join(agentDir, name);

		const install = (action: ManagedFileAction): void => {
			mkdirSync(dirname(targetPath), { recursive: true });
			writeFileSync(targetPath, source, { mode: 0o644 });
			hashes[name] = sourceHash;
			stateChanged = true;
			actions[name] = action;
		};

		if (!existsSync(targetPath)) {
			install("created");
			continue;
		}
		const targetHash = sha256(readFileSync(targetPath));
		if (targetHash === sourceHash) {
			if (hashes[name] !== sourceHash) {
				hashes[name] = sourceHash;
				stateChanged = true;
			}
			actions[name] = "unchanged";
		} else if (previous.hashes[name] === targetHash) {
			install("updated");
		} else {
			actions[name] = "preserved-user-edit";
		}
	}

	if (stateChanged) writeFileSync(statePath, `${JSON.stringify({ hashes }, null, 2)}\n`, "utf8");
	return actions;
}
