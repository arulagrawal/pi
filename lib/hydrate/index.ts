import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ensureClaudeBridgeEntrypoint } from "./auth.ts";
import { type ManagedFileAction, syncManagedFiles } from "./managed-files.ts";
import {
	bundledPackageNames,
	isJsonObject,
	type JsonObject,
	mergeSettings,
	readsAsConfigRoot,
} from "./settings.ts";

export interface HydrateInput {
	/** The mutable Pi agent directory, usually `~/.pi/agent`. */
	readonly agentDir: string;
	/** A config package: `package.json`, `config/`, and an installed `node_modules/`. */
	readonly root: string;
	/** Home used to resolve pi-web-access's legacy/XDG config paths. */
	readonly home?: string;
	/** Environment used to resolve pi-web-access's config path. */
	readonly env?: Readonly<Record<string, string | undefined>>;
}

export interface HydrateResult {
	readonly settingsUpdated: boolean;
	readonly settingsSkippedReason?: string;
	readonly files: Record<string, ManagedFileAction>;
	readonly authUpdated: boolean;
	readonly authSkippedReason?: string;
}

function readJsonObject(path: string): JsonObject {
	const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
	if (!isJsonObject(parsed)) throw new Error(`${path} is not a JSON object`);
	return parsed;
}

/**
 * Points the agent dir at this config: merges `config/settings.json` into the user's
 * settings and syncs the managed files. A settings file that cannot be parsed is left alone.
 */
export function hydrateAgentDir({ agentDir, root, home, env }: HydrateInput): HydrateResult {
	const configDir = join(root, "config");
	const settingsPath = join(agentDir, "settings.json");
	mkdirSync(agentDir, { recursive: true });

	const template = readJsonObject(join(configDir, "settings.json"));
	const bundled = bundledPackageNames(readJsonObject(join(root, "package.json")));

	let settingsUpdated = false;
	let settingsSkippedReason: string | undefined;
	try {
		const raw = existsSync(settingsPath) ? readFileSync(settingsPath, "utf8") : undefined;
		const existing = raw === undefined ? {} : readJsonObject(settingsPath);
		const merged = mergeSettings({ existing, template, root, bundled, isConfigRoot: readsAsConfigRoot });
		const next = `${JSON.stringify(merged, null, 2)}\n`;
		if (next !== raw) {
			writeFileSync(settingsPath, next, "utf8");
			settingsUpdated = true;
		}
	} catch (error) {
		settingsSkippedReason = error instanceof Error ? error.message : String(error);
	}

	const syncOptions = {
		...(home !== undefined ? { home } : {}),
		...(env !== undefined ? { env } : {}),
	};
	const files = syncManagedFiles(configDir, agentDir, syncOptions);
	const auth = bundled.includes("pi-claude-bridge")
		? ensureClaudeBridgeEntrypoint(agentDir, env)
		: { updated: false };
	return {
		settingsUpdated,
		...(settingsSkippedReason ? { settingsSkippedReason } : {}),
		files,
		authUpdated: auth.updated,
		...(auth.skippedReason ? { authSkippedReason: auth.skippedReason } : {}),
	};
}
