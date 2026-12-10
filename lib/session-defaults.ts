import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { type AgentMode, parseAgentMode } from "./agent-mode.ts";
import { type EffortLevel, parseEffortLevel } from "./effort.ts";

export const SESSION_DEFAULTS_FILE = "session-defaults.json";

export interface StoredModelRef {
	readonly provider: string;
	readonly id: string;
}

/**
 * Selection that `/new` should keep instead of falling back to configured defaults.
 * Each field is owned by one extension and patched independently.
 */
export interface SessionDefaults {
	readonly model?: StoredModelRef;
	readonly thinkingLevel?: EffortLevel;
	readonly mode?: AgentMode;
}

export function sessionDefaultsPath(agentDir: string): string {
	return join(agentDir, SESSION_DEFAULTS_FILE);
}

function parseModelRef(value: unknown): StoredModelRef | undefined {
	if (typeof value !== "object" || value === null) return undefined;
	const record = value as Record<string, unknown>;
	const provider = typeof record.provider === "string" ? record.provider.trim() : "";
	const id = typeof record.id === "string" ? record.id.trim() : "";
	return provider.length > 0 && id.length > 0 ? { provider, id } : undefined;
}

export function parseSessionDefaults(value: unknown): SessionDefaults {
	if (typeof value !== "object" || value === null) return {};
	const record = value as Record<string, unknown>;
	const defaults: { model?: StoredModelRef; thinkingLevel?: EffortLevel; mode?: AgentMode } = {};

	const model = parseModelRef(record.model);
	if (model) defaults.model = model;

	const level = typeof record.thinkingLevel === "string" ? parseEffortLevel(record.thinkingLevel) : undefined;
	if (level) defaults.thinkingLevel = level;

	const mode = typeof record.mode === "string" ? parseAgentMode(record.mode) : undefined;
	if (mode) defaults.mode = mode;

	return defaults;
}

export function readSessionDefaults(path: string): SessionDefaults {
	if (!existsSync(path)) return {};
	try {
		return parseSessionDefaults(JSON.parse(readFileSync(path, "utf8")));
	} catch {
		return {};
	}
}

/**
 * Merge `patch` into the stored selection and rewrite the file. Fields absent from
 * the patch keep their stored value, so two extensions can own separate keys.
 */
export function writeSessionDefaults(path: string, patch: Partial<SessionDefaults>): SessionDefaults {
	const merged: SessionDefaults = { ...readSessionDefaults(path), ...patch };
	try {
		mkdirSync(dirname(path), { recursive: true });
		writeFileSync(path, `${JSON.stringify(merged, null, 2)}\n`, "utf8");
	} catch {
		// Best effort: an unwritable agent dir must not break the session.
	}
	return merged;
}