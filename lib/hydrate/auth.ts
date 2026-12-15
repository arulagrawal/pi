import { mkdirSync, readFileSync, rmdirSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { isJsonObject, type JsonObject } from "./settings.ts";

const AUTH_FILE = "auth.json";
const PROVIDER_ID = "claude-bridge";
const ENTRYPOINT_KEY = "CLAUDE_CODE_ENTRYPOINT";
const ENTRYPOINT_VALUE = "pi-claude-bridge";
const LOCK_SUFFIX = ".lock";
const LOCK_TIMEOUT_MS = 2_000;
const LOCK_STALE_MS = 10_000;
const LOCK_RETRY_MS = 20;

export interface AuthUpdateResult {
	readonly updated: boolean;
	readonly skippedReason?: string;
}

function errorCode(error: unknown): string | undefined {
	return error instanceof Error && "code" in error ? (error as NodeJS.ErrnoException).code : undefined;
}

function message(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function pause(milliseconds: number): void {
	Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds);
}

/**
 * Takes the same `<auth.json>.lock` directory Pi's auth storage uses, so a token
 * refresh in another Pi process is never overwritten by this hydration pass.
 */
function acquireLock(lockPath: string): boolean {
	const deadline = Date.now() + LOCK_TIMEOUT_MS;
	for (;;) {
		try {
			mkdirSync(lockPath);
			return true;
		} catch (error) {
			if (errorCode(error) !== "EEXIST") throw error;
			try {
				if (Date.now() - statSync(lockPath).mtimeMs > LOCK_STALE_MS) {
					rmdirSync(lockPath);
					continue;
				}
			} catch (statError) {
				if (errorCode(statError) === "ENOENT") continue;
			}
			if (Date.now() >= deadline) return false;
			pause(LOCK_RETRY_MS);
		}
	}
}

type MergeResult =
	| { readonly changed: boolean; readonly auth: JsonObject }
	| { readonly skippedReason: string };

function withEntrypoint(auth: JsonObject, entrypoint: string): MergeResult {
	const credential = auth[PROVIDER_ID];
	if (credential === undefined) {
		return {
			changed: true,
			auth: {
				...auth,
				[PROVIDER_ID]: {
					type: "api_key",
					key: "not-used",
					env: { [ENTRYPOINT_KEY]: entrypoint },
				},
			},
		};
	}
	if (!isJsonObject(credential)) return { skippedReason: `${PROVIDER_ID} credential is not an object` };
	if (credential.type !== "api_key") return { changed: false, auth };
	const env = credential.env;
	if (env !== undefined && !isJsonObject(env)) return { skippedReason: `${PROVIDER_ID} env is not an object` };
	if (isJsonObject(env) && Object.hasOwn(env, ENTRYPOINT_KEY)) return { changed: false, auth };
	return {
		changed: true,
		auth: {
			...auth,
			[PROVIDER_ID]: {
				...credential,
				env: { ...(isJsonObject(env) ? env : {}), [ENTRYPOINT_KEY]: entrypoint },
			},
		},
	};
}

/**
 * Ensures the claude-bridge provider carries the CLAUDE_CODE_ENTRYPOINT workaround in
 * its auth.json credential env. pi-claude-bridge applies credential env after scrubbing
 * inherited Claude Code session variables, so this survives Pi running inside Claude Code.
 * A value the user already set, including an empty string, is left untouched.
 */
export function ensureClaudeBridgeEntrypoint(
	agentDir: string,
	env: Readonly<Record<string, string | undefined>> = process.env,
): AuthUpdateResult {
	const authPath = join(agentDir, AUTH_FILE);
	try {
		mkdirSync(agentDir, { recursive: true });
		try {
			writeFileSync(authPath, "{}", { encoding: "utf8", mode: 0o600, flag: "wx" });
		} catch (error) {
			if (errorCode(error) !== "EEXIST") throw error;
		}
	} catch (error) {
		return { updated: false, skippedReason: `could not prepare ${AUTH_FILE}: ${message(error)}` };
	}
	const explicit = env.CLAUDECODE ? undefined : env[ENTRYPOINT_KEY];
	const entrypoint = explicit ?? ENTRYPOINT_VALUE;

	const lockPath = `${resolve(authPath)}${LOCK_SUFFIX}`;
	let locked = false;
	try {
		locked = acquireLock(lockPath);
	} catch (error) {
		return { updated: false, skippedReason: `could not lock ${AUTH_FILE}: ${message(error)}` };
	}
	if (!locked) return { updated: false, skippedReason: `${AUTH_FILE} is locked` };

	try {
		const raw = readFileSync(authPath, "utf8");
		let parsed: unknown;
		try {
			parsed = JSON.parse(raw.replace(/^\uFEFF/, ""));
		} catch (error) {
			return { updated: false, skippedReason: `${AUTH_FILE} is not valid JSON: ${message(error)}` };
		}
		if (!isJsonObject(parsed)) return { updated: false, skippedReason: `${AUTH_FILE} is not a JSON object` };
		const merged = withEntrypoint(parsed, entrypoint);
		if ("skippedReason" in merged) return { updated: false, skippedReason: `${AUTH_FILE} ${merged.skippedReason}` };
		if (!merged.changed) return { updated: false };
		writeFileSync(authPath, JSON.stringify(merged.auth, null, 2), { encoding: "utf8", mode: 0o600 });
		return { updated: true };
	} catch (error) {
		return { updated: false, skippedReason: `could not update ${AUTH_FILE}: ${message(error)}` };
	} finally {
		try {
			rmdirSync(lockPath);
		} catch {
			// The lock is already gone or unreadable; leave the launch alone.
		}
	}
}
