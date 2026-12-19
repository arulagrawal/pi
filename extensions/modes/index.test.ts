import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { readSessionDefaults, sessionDefaultsPath } from "../../lib/session-defaults.ts";
import { createFakeCtx, createFakePi, type FakeModel } from "../../test/support/fake-pi.ts";

import * as extension from "./index.ts";

const CLAUDE_MODEL = { provider: "claude-bridge", id: "claude-sonnet-5-5", reasoning: true };
const AGY_MODEL = { provider: "antigravity", id: "gemini-4-neon", reasoning: true };
const PI_MODEL = { provider: "openai-codex", id: "gpt-6.3-astra", reasoning: true };

const SKILLS_ROOT = "/skills/pstack";
const POTETO_SKILL = {
	name: "skill:poteto-mode",
	source: "skill" as const,
	sourceInfo: { path: join(SKILLS_ROOT, "poteto-mode", "SKILL.md") },
};

function setup(
	t: test.TestContext,
	options: {
		model?: FakeModel;
		potetoFlag?: boolean;
		thinkingLevel?: string;
		sessionEntries?: readonly unknown[];
		branch?: readonly unknown[];
		hasUI?: boolean;
		withSkill?: boolean;
	} = {},
) {
	const agentDir = mkdtempSync(join(tmpdir(), "pi-poteto-glue-"));
	const previous = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = agentDir;
	t.after(() => {
		if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previous;
		rmSync(agentDir, { recursive: true, force: true });
	});

	const fake = createFakePi({
		thinkingLevel: options.thinkingLevel ?? "medium",
		flags: options.potetoFlag ? { poteto: true } : {},
		slashCommands: options.withSkill === false ? [] : [POTETO_SKILL],
	});
	fake.api.getActiveTools = () => ["read", "edit", "write", "agent", "subagent"];
	extension.default(fake.api);
	const holder = createFakeCtx({
		cwd: "/home/arul/repos/pi",
		hasUI: options.hasUI ?? true,
		model: options.model ?? CLAUDE_MODEL,
		entries: options.sessionEntries ?? [],
		branch: options.branch ?? [],
	});
	return { fake, holder, ctx: holder.ctx, agentDir };
}

function modeStatus(holder: ReturnType<typeof createFakeCtx>): string | undefined {
	return holder.statuses.get("mode");
}

async function startInMode(
	t: test.TestContext,
	mode: "normal" | "poteto",
	options: { model?: FakeModel } = {},
) {
	const harness = setup(t, {
		...options,
		sessionEntries: [{ type: "custom", customType: "poteto-mode", data: { mode } }],
	});
	await harness.fake.fireEvent("session_start", {}, harness.ctx);
	return harness;
}

test("session_start defaults to normal mode", async (t) => {
	const { fake, holder, ctx } = setup(t);
	await fake.fireEvent("session_start", {}, ctx);
	assert.equal(modeStatus(holder), "mode: normal");
});

test("session_start restores the last persisted mode from session entries", async (t) => {
	const { holder } = await startInMode(t, "poteto");
	assert.equal(modeStatus(holder), "mode: poteto");
});

test("the --poteto flag forces poteto mode when no entry exists", async (t) => {
	const { fake, holder, ctx } = setup(t, { potetoFlag: true });
	await fake.fireEvent("session_start", {}, ctx);
	assert.equal(modeStatus(holder), "mode: poteto");
});

test("Shift+Tab cycles normal -> poteto -> plan -> normal without sending /plan commands when idle", async (t) => {
	const { fake, holder, ctx } = setup(t);
	await fake.fireEvent("session_start", {}, ctx);

	await fake.fireShortcut("shift+tab", ctx);
	assert.equal(modeStatus(holder), "mode: poteto");
	assert.equal(fake.userMessages.length, 0);

	await fake.fireShortcut("shift+tab", ctx);
	assert.equal(modeStatus(holder), "mode: plan");
	assert.equal(fake.userMessages.length, 0, "entering plan mode must not eagerly send /plan start");

	await fake.fireShortcut("shift+tab", ctx);
	assert.equal(modeStatus(holder), "mode: normal");
	assert.equal(fake.userMessages.length, 0, "leaving pending plan mode must not send /plan off");
	assert.equal(fake.entries.at(-1)?.customType, "poteto-mode");
	assert.deepEqual(fake.entries.at(-1)?.data, { mode: "normal" });
});

test("pending plan mode activates /plan start on the first user input", async (t) => {
	const { fake, holder, ctx } = setup(t);
	await fake.fireEvent("session_start", {}, ctx);

	await fake.fireCommand("mode", "plan", ctx);
	assert.equal(modeStatus(holder), "mode: plan");
	assert.equal(fake.userMessages.length, 0);

	// Extension-sourced inputs must not trigger activation.
	await fake.fireEvent("input", { text: "internal", source: "extension" }, ctx);
	assert.equal(fake.userMessages.length, 0);
	assert.equal(modeStatus(holder), "mode: plan");

	// First real user prompt triggers /plan start and hands status ownership to pi-plan-mode.
	await fake.fireEvent("input", { text: "plan the migration", source: "interactive" }, ctx);
	assert.deepEqual(
		fake.userMessages.map((message) => message.text),
		["/plan start"],
	);
	assert.equal(modeStatus(holder), "mode: normal");
});

test("Shift+Tab from active pi-plan-mode asks pi plan mode to stop and returns to normal", async (t) => {
	const { fake, holder, ctx } = setup(t, {
		branch: [{ type: "custom", customType: "plan-mode-state", data: { enabled: true } }],
	});
	await fake.fireEvent("session_start", {}, ctx);

	await fake.fireShortcut("shift+tab", ctx);

	assert.deepEqual(fake.userMessages.map((message) => message.text), ["/plan off"]);
	assert.equal(modeStatus(holder), "mode: normal");
	assert.match(holder.notifications.at(-1)!.message, /Switched to normal mode/);
});

test("antigravity plan mode routes to the native agy agent mode", async (t) => {
	const { fake, holder, ctx } = await startInMode(t, "poteto", { model: AGY_MODEL });

	await fake.fireShortcut("shift+tab", ctx);

	assert.deepEqual(fake.userMessages.at(-1)?.text, "/agy agent-mode plan");
	assert.equal(modeStatus(holder), "mode: plan");
});

test("leaving agy plan mode restores accept-edits before switching mode", async (t) => {
	const { fake, holder, ctx } = await startInMode(t, "poteto", { model: AGY_MODEL });

	await fake.fireShortcut("shift+tab", ctx);
	await fake.fireShortcut("shift+tab", ctx);

	assert.deepEqual(
		fake.userMessages.map((message) => message.text),
		["/agy agent-mode plan", "/agy agent-mode accept-edits"],
	);
	assert.equal(modeStatus(holder), "mode: normal");
});

test("Ctrl+Alt+O toggles poteto mode from normal", async (t) => {
	const { fake, holder, ctx } = setup(t);
	await fake.fireEvent("session_start", {}, ctx);

	await fake.fireShortcut("ctrl+alt+o", ctx);

	assert.equal(modeStatus(holder), "mode: poteto");
});

test("Ctrl+Alt+O toggles poteto mode back off", async (t) => {
	const { fake, holder, ctx } = await startInMode(t, "poteto");

	await fake.fireShortcut("ctrl+alt+o", ctx);

	assert.equal(modeStatus(holder), "mode: normal");
});

test("/mode accepts an explicit mode name", async (t) => {
	const { fake, holder, ctx } = setup(t);
	await fake.fireEvent("session_start", {}, ctx);

	await fake.fireCommand("mode", "poteto", ctx);

	assert.equal(modeStatus(holder), "mode: poteto");
});

test("/mode rejects an unknown mode name with a warning", async (t) => {
	const { fake, holder, ctx } = setup(t);
	await fake.fireEvent("session_start", {}, ctx);

	await fake.fireCommand("mode", "turbo", ctx);

	assert.equal(holder.notifications.at(-1)?.level, "warning");
	assert.equal(modeStatus(holder), "mode: normal");
});

test("/poteto without arguments toggles poteto mode", async (t) => {
	const { fake, holder, ctx } = setup(t);
	await fake.fireEvent("session_start", {}, ctx);

	await fake.fireCommand("poteto", "", ctx);

	assert.equal(modeStatus(holder), "mode: poteto");
});

test("entering poteto mode leaves the reasoning effort alone", async (t) => {
	for (const level of ["low", "xhigh", "max"]) {
		const { fake, ctx } = setup(t, { thinkingLevel: level });
		await fake.fireEvent("session_start", {}, ctx);

		await fake.fireCommand("poteto", "on", ctx);

		assert.equal(fake.thinkingLevel, level);
	}
});

test("outside poteto mode the context event strips earlier poteto prompt blocks", async (t) => {
	const { fake, ctx } = setup(t);
	await fake.fireEvent("session_start", {}, ctx);

	const result = (await fake.fireEvent(
		"context",
		{
			messages: [
				{ role: "user", content: "keep me" },
				{ role: "user", content: "[POTETO MODE ACTIVE]\nold block" },
				{ role: "user", content: [{ type: "text", text: "[POTETO MODE ACTIVE] array form" }] },
				{ role: "user", content: [{ type: "text", text: "keep array" }] },
				{ role: "custom", customType: "poteto-mode-context", content: "injected" },
				{ role: "assistant", content: "assistant text" },
			],
		},
		ctx,
	))[0] as { messages: readonly { content: unknown }[] };

	const contents = result.messages.map((message) => message.content);
	assert.deepEqual(contents, ["keep me", [{ type: "text", text: "keep array" }], "assistant text"]);
});

test("inside poteto mode the context event does not rewrite history", async (t) => {
	const { fake, ctx } = await startInMode(t, "poteto");

	const result = await fake.fireEvent("context", { messages: [{ role: "user", content: "x" }] }, ctx);

	assert.deepEqual(result, [undefined]);
});

test("before_agent_start injects the poteto prompt block only in poteto mode", async (t) => {
	const normal = setup(t, { model: PI_MODEL });
	await normal.fake.fireEvent("session_start", {}, normal.ctx);
	const normalResult = await normal.fake.fireEvent("before_agent_start", { messageType: "user" }, normal.ctx);
	assert.deepEqual(normalResult, [undefined]);

	const poteto = await startInMode(t, "poteto", { model: PI_MODEL });
	const injected = (await poteto.fake.fireEvent(
		"before_agent_start",
		{ messageType: "user" },
		poteto.ctx,
	))[0] as { message: { customType: string; content: string; display: boolean } };

	assert.equal(injected.message.customType, "poteto-mode-context");
	assert.equal(injected.message.display, false);
	assert.match(injected.message.content, /\[POTETO MODE ACTIVE\]/);
	assert.match(injected.message.content, /poteto-mode\/SKILL\.md/);
	assert.ok(
		injected.message.content.includes(POTETO_SKILL.sourceInfo.path),
		"the block cites the discovered skill path",
	);
	assert.ok(
		injected.message.content.includes(join(SKILLS_ROOT, "arena", "SKILL.md")),
		"the block routes the arena skill without a lookup",
	);
});

test("before_agent_start also injects the poteto prompt block for external harness providers", async (t) => {
	for (const model of [AGY_MODEL, { provider: "claude-bridge", id: "claude-sonnet-5-5", reasoning: true }]) {
		const { fake, ctx } = await startInMode(t, "poteto", { model });

		const injected = (await fake.fireEvent("before_agent_start", { messageType: "user" }, ctx))[0] as {
			message: { customType: string; content: string; display: boolean };
		};

		assert.equal(injected.message.customType, "poteto-mode-context");
		assert.equal(injected.message.display, false);
		assert.match(injected.message.content, /\[POTETO MODE ACTIVE\]/);
	}
});

test("before_agent_start falls back to the generic sentence when no skill is installed", async (t) => {
	const { fake, ctx } = setup(t, { withSkill: false, model: PI_MODEL });
	await fake.fireEvent("session_start", {}, ctx);
	await fake.fireCommand("mode", "poteto", ctx);

	const injected = (await fake.fireEvent("before_agent_start", { messageType: "user" }, ctx))[0] as {
		message: { content: string };
	};

	assert.match(injected.message.content, /\[POTETO MODE ACTIVE\]/);
	assert.match(injected.message.content, /read its poteto-mode SKILL\.md/);
	assert.doesNotMatch(injected.message.content, /Before taking action.*\/SKILL\.md/);
	assert.doesNotMatch(injected.message.content, /Routed pstack skills/);
});

test("before_agent_start ignores non-user message types", async (t) => {
	const { fake, ctx } = await startInMode(t, "poteto", { model: PI_MODEL });

	const result = await fake.fireEvent("before_agent_start", { messageType: "tool" }, ctx);

	assert.deepEqual(result, [undefined]);
});

test("session_shutdown restores accept-edits when leaving agy plan mode", async (t) => {
	const { fake, ctx, agentDir } = setup(t, { model: AGY_MODEL });
	writeFileSync(
		join(agentDir, "antigravity.json"),
		JSON.stringify({ agyExecutionMode: "plan", other: 1 }),
		"utf8",
	);
	await fake.fireEvent("session_start", {}, ctx);
	await fake.fireCommand("mode", "plan", ctx);

	await fake.fireEvent("session_shutdown", {}, ctx);

	const restored = JSON.parse(readFileSync(join(agentDir, "antigravity.json"), "utf8"));
	assert.deepEqual(restored, { agyExecutionMode: "accept-edits", other: 1 });
});

test("session_shutdown leaves the antigravity config alone outside agy plan mode", async (t) => {
	const { fake, ctx, agentDir } = setup(t);
	writeFileSync(
		join(agentDir, "antigravity.json"),
		JSON.stringify({ agyExecutionMode: "default" }),
		"utf8",
	);
	await fake.fireEvent("session_start", {}, ctx);

	await fake.fireEvent("session_shutdown", {}, ctx);

	const config = JSON.parse(readFileSync(join(agentDir, "antigravity.json"), "utf8"));
	assert.deepEqual(config, { agyExecutionMode: "default" });
});
/**
 * `/new` tears down the runtime and rebinds extensions against an empty session,
 * so the mode has to survive through the persisted defaults rather than session entries.
 */
function rebindForNewSession(flags: Record<string, unknown> = {}) {
	const replacement = createFakePi({ flags });
	extension.default(replacement.api);
	const holder = createFakeCtx({ cwd: "/home/arul/repos/pi", model: CLAUDE_MODEL });
	return { fake: replacement, holder };
}

async function fireNewSessionStart(
	fake: ReturnType<typeof createFakePi>,
	ctx: ExtensionContext,
	reason = "new",
) {
	await fake.fireEvent("session_start", { type: "session_start", reason }, ctx);
}

test("/new keeps the selected mode instead of resetting to normal", async (t) => {
	const { fake, ctx } = setup(t);
	await fake.fireEvent("session_start", {}, ctx);
	await fake.fireCommand("mode", "poteto", ctx);

	const { fake: replacement, holder } = rebindForNewSession();
	await fireNewSessionStart(replacement, holder.ctx);

	assert.equal(holder.statuses.get("mode"), "mode: poteto");
});

test("/new keeps the mode off after switching back to normal", async (t) => {
	const { fake, ctx } = setup(t);
	await fake.fireEvent("session_start", {}, ctx);
	await fake.fireCommand("mode", "poteto", ctx);
	await fake.fireCommand("mode", "normal", ctx);

	const { fake: replacement, holder } = rebindForNewSession();
	await fireNewSessionStart(replacement, holder.ctx);

	assert.equal(holder.statuses.get("mode"), "mode: normal");
});

test("a fresh startup resolves the flag instead of replaying the /new store", async (t) => {
	const { fake, ctx, agentDir } = setup(t);
	await fake.fireEvent("session_start", {}, ctx);
	await fake.fireCommand("mode", "poteto", ctx);

	const { fake: replacement, holder } = rebindForNewSession();
	await fireNewSessionStart(replacement, holder.ctx, "startup");

	assert.equal(holder.statuses.get("mode"), "mode: normal");
	assert.equal(readSessionDefaults(sessionDefaultsPath(agentDir)).mode, "normal");
});

test("an explicit mode choice in a --poteto process survives /new", async (t) => {
	const { fake, ctx } = setup(t, { potetoFlag: true });
	await fake.fireEvent("session_start", {}, ctx);
	await fake.fireCommand("mode", "normal", ctx);

	const { fake: replacement, holder } = rebindForNewSession({ poteto: true });
	await fireNewSessionStart(replacement, holder.ctx);

	assert.equal(holder.statuses.get("mode"), "mode: normal");
});

test("the pstack session hook follows poteto mode", async (t) => {
	const { fake, ctx } = setup(t);
	const payloads: unknown[] = [];
	fake.api.events.on("pstack:session-hook", (payload: unknown) => payloads.push(payload));

	await fake.fireEvent("session_start", {}, ctx);
	await fake.fireCommand("mode", "poteto", ctx);
	await fake.fireCommand("mode", "normal", ctx);

	assert.deepEqual(payloads, [
		{ enabled: false },
		{ enabled: true, force: true },
		{ enabled: false },
	]);
});

const skillExpansion = `<skill name="poteto-mode" location="${POTETO_SKILL.sourceInfo.path}">\nInstructions\n</skill>`;
const listSubagents = { toolName: "subagent", input: { action: "list" } };

test("a /skill expansion unlocks subagent even after the initial poteto prompt", async (t) => {
	const { fake, ctx } = await startInMode(t, "poteto");
	await fake.fireEvent("before_agent_start", { messageType: "user", prompt: "hello" }, ctx);
	await fake.fireEvent("before_agent_start", { messageType: "user", prompt: skillExpansion }, ctx);
	assert.deepEqual(await fake.fireEvent("tool_call", listSubagents, ctx), [undefined]);
});

test("extension input with a pstack skill expansion does not unlock subagent", async (t) => {
	const { fake, ctx } = await startInMode(t, "poteto");
	await fake.fireEvent("input", { source: "extension", text: skillExpansion }, ctx);
	assert.partialDeepStrictEqual(await fake.fireEvent("tool_call", listSubagents, ctx), [{ block: true }]);
});

test("only a pstack skill expansion in input unlocks subagent", async (t) => {
	const { fake, ctx } = await startInMode(t, "poteto");
	await fake.fireEvent("input", { text: skillExpansion.replace(SKILLS_ROOT, "/other") }, ctx);
	assert.ok((await fake.fireEvent("tool_call", listSubagents, ctx))[0]);
	await fake.fireEvent("input", { text: skillExpansion }, ctx);
	assert.deepEqual(await fake.fireEvent("tool_call", listSubagents, ctx), [undefined]);
});

test("a user skill expansion on the resumed branch unlocks subagent", async (t) => {
	const content = [{ type: "text", text: skillExpansion }];
	const { fake, ctx } = setup(t, {
		potetoFlag: true,
		branch: [{ type: "message", message: { role: "user", content } }],
	});
	await fake.fireEvent("session_start", {}, ctx);
	assert.deepEqual(await fake.fireEvent("tool_call", listSubagents, ctx), [undefined]);
});

test("poteto skips the gate only while read is unavailable", async (t) => {
	const { fake, ctx } = await startInMode(t, "poteto");
	fake.api.getActiveTools = () => ["subagent"];
	assert.deepEqual(await fake.fireEvent("tool_call", listSubagents, ctx), [undefined]);
	fake.api.getActiveTools = () => ["read", "subagent"];
	assert.ok((await fake.fireEvent("tool_call", listSubagents, ctx))[0]);
});

test("poteto mode blocks edit, write, agent, and subagent until a pstack SKILL.md is read", async (t) => {
	const { fake, ctx } = await startInMode(t, "poteto");

	for (const toolName of ["edit", "write", "agent", "subagent"]) {
		const res = (await fake.fireEvent("tool_call", { toolName, input: {} }, ctx))[0] as
			| { block?: boolean; reason?: string }
			| undefined;
		assert.equal(res?.block, true, `${toolName} should be blocked before skill read`);
		assert.ok(res?.reason?.includes(POTETO_SKILL.sourceInfo.path));
	}

	// Non-gated tools (read, bash) are allowed before the skill read.
	assert.deepEqual(
		await fake.fireEvent("tool_call", { toolName: "bash", input: { command: "npm test" } }, ctx),
		[undefined],
	);
	assert.deepEqual(
		await fake.fireEvent("tool_call", { toolName: "read", input: { path: "/tmp/app.ts" } }, ctx),
		[undefined],
	);

	// Reading an unrelated file does not unlock the gate.
	const stillBlocked = (await fake.fireEvent("tool_call", { toolName: "edit", input: {} }, ctx))[0] as {
		block?: boolean;
	};
	assert.equal(stillBlocked?.block, true);

	// Reading poteto-mode/SKILL.md unlocks edit, write, agent, and subagent.
	await fake.fireEvent("tool_call", { toolName: "read", input: { path: POTETO_SKILL.sourceInfo.path } }, ctx);
	for (const toolName of ["edit", "write", "agent", "subagent"]) {
		assert.deepEqual(await fake.fireEvent("tool_call", { toolName, input: {} }, ctx), [undefined]);
	}
});

test("reading a routed pstack skill unlocks the poteto mode gate", async (t) => {
	const { fake, ctx } = await startInMode(t, "poteto");

	await fake.fireEvent(
		"tool_call",
		{ toolName: "read", input: { path: join(SKILLS_ROOT, "swarm", "SKILL.md") } },
		ctx,
	);
	assert.deepEqual(await fake.fireEvent("tool_call", { toolName: "agent", input: {} }, ctx), [undefined]);
});

test("normal mode never blocks edits when no skill was read", async (t) => {
	const { fake, ctx } = setup(t);
	await fake.fireEvent("session_start", {}, ctx);

	assert.deepEqual(await fake.fireEvent("tool_call", { toolName: "edit", input: {} }, ctx), [undefined]);
});

test("resuming a poteto session that already read SKILL.md does not re-block edits", async (t) => {
	const { fake, ctx } = setup(t, {
		potetoFlag: true,
		branch: [
			{
				type: "message",
				message: {
					role: "assistant",
					content: [
						{ type: "toolCall", name: "read", arguments: { path: POTETO_SKILL.sourceInfo.path } },
					],
				},
			},
		],
	});
	await fake.fireEvent("session_start", {}, ctx);

	assert.deepEqual(await fake.fireEvent("tool_call", { toolName: "edit", input: {} }, ctx), [undefined]);
});

test("poteto-mode-context is injected once per session and re-injected after compaction or mode toggle", async (t) => {
	const { fake, ctx } = await startInMode(t, "poteto", {
		model: { provider: "openai-codex", id: "gpt-6.3-astra", reasoning: true },
	});

	const first = await fake.fireEvent("before_agent_start", { messageType: "user" }, ctx);
	assert.equal((first[0] as { message?: { customType?: string } })?.message?.customType, "poteto-mode-context");

	const second = await fake.fireEvent("before_agent_start", { messageType: "user" }, ctx);
	assert.deepEqual(second, [undefined]);

	await fake.fireEvent("tool_call", { toolName: "read", input: { path: POTETO_SKILL.sourceInfo.path } }, ctx);
	await fake.fireEvent("session_compact", {}, ctx);
	const afterCompact = (await fake.fireEvent("before_agent_start", { messageType: "user" }, ctx))[0] as {
		message: { content: string };
	};
	assert.match(afterCompact.message.content, /SKILL\.md already loaded/);
	assert.doesNotMatch(afterCompact.message.content, /Before taking action/);

	await fake.fireCommand("mode", "normal", ctx);
	await fake.fireCommand("mode", "poteto", ctx);
	const reentered = await fake.fireEvent("before_agent_start", { messageType: "user" }, ctx);
	assert.equal((reentered[0] as { message?: { customType?: string } })?.message?.customType, "poteto-mode-context");

	// Rewinding via /tree to a branch without poteto-mode-context or skill read resets both flags.
	await fake.fireEvent("session_tree", {}, ctx);
	const afterTree = (await fake.fireEvent("before_agent_start", { messageType: "user" }, ctx))[0] as {
		message: { customType: string; content: string };
	};
	assert.equal(afterTree.message.customType, "poteto-mode-context");
	assert.match(afterTree.message.content, /Before taking action/);
});
