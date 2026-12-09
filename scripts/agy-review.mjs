#!/usr/bin/env node
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { buffer } from "node:stream/consumers";
import { parseArgs } from "node:util";

const MAX_ATTEMPT_SECONDS = 600;
const REVIEW_RULES = "Review only. Do not modify files or create a plan artifact. Return the answer directly.";
const RESUME_PROMPT = `Continue the original read-only task. ${REVIEW_RULES}`;
const VALID_ID = /^[a-zA-Z0-9_-]{1,128}$/;

function report(message) {
	process.stderr.write(`[agy] ${message}\n`);
}

async function runAttempt({ model, prompt, conversationId, seconds }) {
	const args = [
		"--dangerously-skip-permissions", "--sandbox", "--mode", "plan", "--model", model,
		"--disable-slash-commands", "--output-format", "stream-json", "--print-timeout", `${seconds}s`,
		...(conversationId ? ["--conversation", conversationId] : []), "--print", prompt,
	];
	const child = spawn(process.env.AGY_BIN || "agy", args, { stdio: ["ignore", "pipe", "pipe"] });
	let spawnError;
	child.once("error", (error) => { spawnError = error; });
	const closed = new Promise((resolve) => child.once("close", resolve));
	child.stderr.pipe(process.stderr, { end: false });

	let forcedTimeout = false;
	let kill;
	const terminate = () => {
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
	}, (seconds + 15) * 1_000).unref();

	let lastProgress = Date.now();
	let lastStep;
	const heartbeat = setInterval(() => {
		if (Date.now() - lastProgress >= 20_000) {
			report("waiting for agy; no new progress event in the last 20s");
			lastProgress = Date.now();
		}
	}, 20_000).unref();

	let result;
	try {
		for await (const line of createInterface({ input: child.stdout })) {
			let event;
			try { event = JSON.parse(line); } catch { continue; }
			if (event?.event === "init" && typeof event.conversation_id === "string" && VALID_ID.test(event.conversation_id)) {
				if (conversationId && conversationId !== event.conversation_id) {
					terminate();
					await closed;
					return { kind: "failed", conversationId, error: "agy opened a different conversation during resume" };
				}
				conversationId = event.conversation_id;
				report(`conversationId: ${conversationId}`);
				lastProgress = Date.now();
			} else if (event?.event === "step_update") {
				const step = event.step_update;
				if (!Number.isInteger(step?.step_index) || !["ACTIVE", "DONE"].includes(step.state)) continue;
				const key = `${step.step_index}:${step.state}`;
				if (key === lastStep) continue;
				lastStep = key;
				lastProgress = Date.now();
				report(`step ${step.step_index}: ${step.state.toLowerCase()}`);
			} else if (event?.event === "result") {
				result = event.result;
			}
		}
		const exitCode = await closed;
		if (spawnError) return { kind: "failed", conversationId, error: spawnError.message };
		if (forcedTimeout) return { kind: "failed", conversationId, error: "agy did not exit after its print deadline" };
		if (conversationId && result?.conversation_id !== undefined && result.conversation_id !== conversationId) {
			return { kind: "failed", conversationId, error: "agy reported a result for a different conversation" };
		}
		if (exitCode === 0 && result?.status === "SUCCESS" && typeof result.response === "string") {
			return { kind: "success", conversationId, response: result.response };
		}
		if (result?.status === "ERROR" && typeof result.error === "string" && /^print timeout after /.test(result.error)) {
			return { kind: "timed-out", conversationId, error: result.error };
		}
		return { kind: "failed", conversationId, error: result?.error ?? `agy exited (${exitCode ?? "signal"}) without a successful result` };
	} finally {
		clearInterval(heartbeat);
		clearTimeout(deadline);
		clearTimeout(kill);
	}
}

async function main() {
	const { positionals, values } = parseArgs({
		allowPositionals: true,
		options: { conversation: { type: "string" } },
	});
	const [model] = positionals;
	if (positionals.length !== 1 || !/^gemini-4-(hydrogen|neon)-(low|medium|high)$/.test(model)) {
		throw new Error("usage: pi-agy-review <gemini-4-{hydrogen,neon}-{low,medium,high}> [--conversation <id>]");
	}
	if (values.conversation !== undefined && !VALID_ID.test(values.conversation)) throw new Error("invalid conversation ID");
	const seconds = Number(process.env.PI_AGY_REVIEW_TIMEOUT_SECONDS ?? MAX_ATTEMPT_SECONDS);
	if (!Number.isInteger(seconds) || seconds < 1 || seconds > MAX_ATTEMPT_SECONDS) {
		throw new Error(`PI_AGY_REVIEW_TIMEOUT_SECONDS must be an integer from 1 to ${MAX_ATTEMPT_SECONDS}`);
	}
	const prompt = (await buffer(process.stdin)).toString().trim();
	if (!prompt) throw new Error("expected a task prompt on stdin");

	let outcome = await runAttempt({ model, prompt: `${REVIEW_RULES}\n\n${prompt}`, seconds, conversationId: values.conversation });
	if (outcome.kind === "timed-out" && outcome.conversationId) {
		report(`print deadline reached; continuing conversation ${outcome.conversationId} once`);
		outcome = await runAttempt({ model, prompt: RESUME_PROMPT, seconds, conversationId: outcome.conversationId });
	}
	if (outcome.kind !== "success") {
		const continuation = outcome.conversationId ? ` (conversationId: ${outcome.conversationId})` : "";
		throw new Error(`${outcome.error}${continuation}`);
	}
	process.stdout.write(`${outcome.response.trim()}\n`);
}

main().catch((error) => {
	report(error instanceof Error ? error.message : String(error));
	process.exitCode = 1;
});
