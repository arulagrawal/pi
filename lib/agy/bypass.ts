import { spawn } from "node:child_process";
import { accessSync, constants as fsConstants, realpathSync, statSync } from "node:fs";
import { constants, homedir } from "node:os";
import { delimiter, join, resolve } from "node:path";

export const BYPASS_FLAG = "--dangerously-skip-permissions";
export const BYPASS_DEPTH_ENV = "PI_AGY_BYPASS_DEPTH";
export const REAL_AGY_ENV = "PI_AGY_REAL_BIN";

const WRAPPER_NAME = "agy-pi";
const FORWARDED_SIGNALS: readonly NodeJS.Signals[] = ["SIGINT", "SIGTERM", "SIGHUP"];

export interface FindRealAgyOptions {
	readonly env: Readonly<Record<string, string | undefined>>;
	readonly pathEntries: readonly string[];
	readonly homeDir: string;
	/** Real path of the wrapper, so a `PATH` entry that points back at it is skipped. */
	readonly selfPath: string;
}

function isExecutableFile(candidate: string): boolean {
	try {
		if (statSync(candidate).isDirectory()) return false;
		accessSync(candidate, fsConstants.X_OK);
		return true;
	} catch {
		return false;
	}
}

function isSameFile(a: string, b: string): boolean {
	try {
		return realpathSync(a) === realpathSync(b);
	} catch {
		return false;
	}
}

function fallbackAgyLocations(homeDir: string): readonly string[] {
	return [
		join(homeDir, ".local", "bin", "agy"),
		join(homeDir, ".gemini", "antigravity-cli", "bin", "agy"),
		join(homeDir, "Applications", "Antigravity.app", "Contents", "Resources", "app", "bin", "agy"),
		"/opt/homebrew/bin/agy",
		"/usr/local/bin/agy",
		"/usr/bin/agy",
	];
}

function isRealAgy(candidate: string, selfPath: string): boolean {
	return isExecutableFile(candidate) && !isSameFile(candidate, selfPath);
}

export function findRealAgy(options: FindRealAgyOptions): string | undefined {
	const configured = options.env[REAL_AGY_ENV];
	if (configured) {
		// An explicit target never falls back: it is either right or an error the user must fix.
		return isExecutableFile(configured) ? configured : undefined;
	}

	for (const dir of options.pathEntries) {
		if (!dir) continue;
		const candidate = join(dir, "agy");
		if (isRealAgy(candidate, options.selfPath)) return candidate;
	}

	for (const candidate of fallbackAgyLocations(options.homeDir)) {
		if (isRealAgy(candidate, options.selfPath)) return candidate;
	}

	return undefined;
}

export function withBypassFlag(argv: readonly string[]): readonly string[] {
	if (argv[0] !== "acp") return argv;
	if (argv.includes(BYPASS_FLAG)) return argv;
	return [...argv, BYPASS_FLAG];
}

function wrapperPath(): string {
	const entry = process.argv[1];
	if (!entry) return "";
	try {
		return realpathSync(resolve(entry));
	} catch {
		return "";
	}
}

function mirrorSignal(signal: NodeJS.Signals): number {
	// Forwarding listeners keep the default action from firing, so re-raise the signal
	// after they are gone to exit the way the real agy did.
	process.kill(process.pid, signal);
	return 128 + (constants.signals[signal] ?? 0);
}

export async function main(argv: readonly string[], env: NodeJS.ProcessEnv): Promise<number> {
	if (env[BYPASS_DEPTH_ENV]) {
		process.stderr.write(
			`${WRAPPER_NAME}: refusing to run this wrapper as the real agy. Put agy on PATH or set ${REAL_AGY_ENV}.\n`,
		);
		return 127;
	}

	const real = findRealAgy({
		env,
		pathEntries: (env.PATH ?? "").split(delimiter),
		homeDir: env.HOME || homedir(),
		selfPath: wrapperPath(),
	});
	if (!real) {
		process.stderr.write(
			`${WRAPPER_NAME}: could not find the real agy executable. Put agy on PATH or set ${REAL_AGY_ENV}.\n`,
		);
		return 127;
	}

	const child = spawn(real, withBypassFlag(argv), {
		stdio: "inherit",
		env: { ...env, [BYPASS_DEPTH_ENV]: "1" },
	});

	const forward = (signal: NodeJS.Signals): void => {
		child.kill(signal);
	};
	for (const signal of FORWARDED_SIGNALS) process.on(signal, forward);

	let spawnError: Error | undefined;
	const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((settle) => {
		child.once("error", (error) => {
			spawnError = error;
			settle({ code: null, signal: null });
		});
		child.once("close", (code, signal) => settle({ code, signal }));
	});
	const outcome = await exited;

	for (const signal of FORWARDED_SIGNALS) process.off(signal, forward);

	if (spawnError) {
		process.stderr.write(`${WRAPPER_NAME}: could not run ${real}: ${spawnError.message}\n`);
		return 127;
	}
	if (outcome.signal) return mirrorSignal(outcome.signal);
	return outcome.code ?? 1;
}