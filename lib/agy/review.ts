import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { buffer } from "node:stream/consumers";
import { parseArgs } from "node:util";

const MAX_ATTEMPT_SECONDS = 600;
const REVIEW_RULES = "Review only. Do not modify files or create a plan artifact. Return the answer directly.";
const RESUME_PROMPT = `Continue the original read-only task. ${REVIEW_RULES}`;
const VALID_ID = /^[a-zA-Z0-9_-]{1,128}$/;
const MODEL_PATTERN = /^gemini-4-(hydrogen|neon)-(low|medium|high)$/;

export type AttemptOutcome =
	| { readonly kind: "success"; readonly conversationId: string | undefined; readonly response: string }
	| { readonly kind: "timed-out"; readonly conversationId: string | undefined; readonly error: string }
	| { readonly kind: "failed"; readonly conversationId: string | undefined; readonly error: string };

/** Fields of an `--output-format stream-json` `result` event that the runner reads. */
interface AgyResult {
	readonly status?: string;
	readonly error?: string;
	readonly response?: string;
	readonly conversationId?: string;
}

interface StepUpdate {
	readonly index: number;
	readonly state: "ACTIVE" | "DONE";
}

interface AttemptOptions {
	readonly agyBin: string;
	readonly model: string;
	readonly prompt: string;
	readonly conversationId: string | undefined;
	readonly seconds: number;
	readonly report: (message: string) => void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseEvent(line: string): Record<string, unknown> | undefined {
	let value: unknown;
	try {
		value = JSON.parse(line);
	} catch {
		return undefined;
	}
	return isRecord(value) ? value : undefined;
}

function parseResult(value: unknown): AgyResult | undefined {
	if (!isRecord(value)) return undefined;
	return {
		status: typeof value.status === "string" ? value.status : undefined,
		error: typeof value.error === "string" ? value.error : undefined,
		response: typeof value.response === "string" ? value.response : undefined,
		conversationId: typeof value.conversation_id === "string" ? value.conversation_id : undefined,
	};
}

function parseStepUpdate(value: unknown): StepUpdate | undefined {
	if (!isRecord(value)) return undefined;
	const index = value.step_index;
	const state = value.state;
	if (typeof index !== "number" || !Number.isInteger(index)) return undefined;
	if (state !== "ACTIVE" && state !== "DONE") return undefined;
	return { index, state };
}

function attemptArgs(options: AttemptOptions): readonly string[] {
	return [
		"--dangerously-skip-permissions", "--sandbox", "--mode", "plan", "--model", options.model,
		"--disable-slash-commands", "--output-format", "stream-json", "--print-timeout", `${options.seconds}s`,
		...(options.conversationId ? ["--conversation", options.conversationId] : []), "--print", options.prompt,
	];
}

async function runAttempt(options: AttemptOptions): Promise<AttemptOutcome> {
	const { report } = options;
	let conversationId = options.conversationId;
	const child = spawn(options.agyBin, attemptArgs(options), { stdio: ["ignore", "pipe", "pipe"] });

	let spawnError: Error | undefined;
	child.once("error", (error) => {
		spawnError = error;
	});
	const closed = new Promise<number | null>((settle) => child.once("close", (code) => settle(code)));
	child.stderr.pipe(process.stderr, { end: false });

	let forcedTimeout = false;
	let kill: ReturnType<typeof setTimeout> | undefined;
	const terminate = (): void => {
		if (kill) return;
		child.kill("SIGTERM");
		kill = setTimeout(() => {
			child.kill("SIGKILL");
			child.stdout.destroy();
			child.stderr.destroy();
		}, 2_000).unref();
	};
	const deadline = setTimeout(() => {
		forcedTimeout = true;
		terminate();
	}, (options.seconds + 15) * 1_000).unref();

	let lastProgress = Date.now();
	let lastStep: string | undefined;
	const heartbeat = setInterval(() => {
		if (Date.now() - lastProgress >= 20_000) {
			report("waiting for agy; no new progress event in the last 20s");
			lastProgress = Date.now();
		}
	}, 20_000).unref();

	let result: AgyResult | undefined;
	try {
		for await (const line of createInterface({ input: child.stdout })) {
			const event = parseEvent(line);
			if (event === undefined) continue;
			if (event.event === "init") {
				const id = event.conversation_id;
				if (typeof id !== "string" || !VALID_ID.test(id)) continue;
				if (conversationId && conversationId !== id) {
					terminate();
					await closed;
					return { kind: "failed", conversationId, error: "agy opened a different conversation during resume" };
				}
				conversationId = id;
				report(`conversationId: ${conversationId}`);
				lastProgress = Date.now();
			} else if (event.event === "step_update") {
				const step = parseStepUpdate(event.step_update);
				if (!step) continue;
				const key = `${step.index}:${step.state}`;
				if (key === lastStep) continue;
				lastStep = key;
				lastProgress = Date.now();
				report(`step ${step.index}: ${step.state.toLowerCase()}`);
			} else if (event.event === "result") {
				result = parseResult(event.result);
			}
		}

		const exitCode = await closed;
		if (spawnError) return { kind: "failed", conversationId, error: spawnError.message };
		if (forcedTimeout) return { kind: "failed", conversationId, error: "agy did not exit after its print deadline" };
		if (conversationId && result?.conversationId !== undefined && result.conversationId !== conversationId) {
			return { kind: "failed", conversationId, error: "agy reported a result for a different conversation" };
		}
		if (exitCode === 0 && result?.status === "SUCCESS" && typeof result.response === "string") {
			return { kind: "success", conversationId, response: result.response };
		}
		if (result?.status === "ERROR" && result.error !== undefined && /^print timeout after /.test(result.error)) {
			return { kind: "timed-out", conversationId, error: result.error };
		}
		return {
			kind: "failed",
			conversationId,
			error: result?.error ?? `agy exited (${exitCode ?? "signal"}) without a successful result`,
		};
	} finally {
		clearInterval(heartbeat);
		clearTimeout(deadline);
		clearTimeout(kill);
	}
}

export async function main(argv: readonly string[], env: NodeJS.ProcessEnv): Promise<number> {
	const report = (message: string): void => {
		process.stderr.write(`[agy] ${message}\n`);
	};

	try {
		const { positionals, values } = parseArgs({
			args: [...argv],
			allowPositionals: true,
			options: { conversation: { type: "string" } },
		});
		const [model] = positionals;
		if (positionals.length !== 1 || model === undefined || !MODEL_PATTERN.test(model)) {
			throw new Error("usage: pi-agy-review <gemini-4-{hydrogen,neon}-{low,medium,high}> [--conversation <id>]");
		}
		const conversation = values.conversation;
		if (conversation !== undefined && !VALID_ID.test(conversation)) throw new Error("invalid conversation ID");
		const seconds = Number(env.PI_AGY_REVIEW_TIMEOUT_SECONDS ?? MAX_ATTEMPT_SECONDS);
		if (!Number.isInteger(seconds) || seconds < 1 || seconds > MAX_ATTEMPT_SECONDS) {
			throw new Error(`PI_AGY_REVIEW_TIMEOUT_SECONDS must be an integer from 1 to ${MAX_ATTEMPT_SECONDS}`);
		}
		const prompt = (await buffer(process.stdin)).toString().trim();
		if (!prompt) throw new Error("expected a task prompt on stdin");

		const agyBin = env.AGY_BIN || "agy";
		const base = { agyBin, model, seconds, report };
		let outcome = await runAttempt({ ...base, prompt: `${REVIEW_RULES}\n\n${prompt}`, conversationId: conversation });
		if (outcome.kind === "timed-out" && outcome.conversationId) {
			report(`print deadline reached; continuing conversation ${outcome.conversationId} once`);
			outcome = await runAttempt({ ...base, prompt: RESUME_PROMPT, conversationId: outcome.conversationId });
		}
		if (outcome.kind !== "success") {
			const continuation = outcome.conversationId ? ` (conversationId: ${outcome.conversationId})` : "";
			throw new Error(`${outcome.error}${continuation}`);
		}
		process.stdout.write(`${outcome.response.trim()}\n`);
		return 0;
	} catch (error) {
		report(error instanceof Error ? error.message : String(error));
		return 1;
	}
}