import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { readSessionDefaults, sessionDefaultsPath } from "../src/session-defaults.ts";
import { createFakeCtx, createFakePi } from "./support/fake-pi.ts";
import { loadExtension } from "./support/pi-runtime.ts";

const extension = await loadExtension("poteto-mode");

const CLAUDE_MODEL = { provider: "claude-bridge", id: "claude-sonnet-5-5", reasoning: true };
const AGY_MODEL = { provider: "antigravity", id: "gemini-4-neon", reasoning: true };

/**
 * Seed the skill file inside the isolated agent dir so skill discovery does not
 * depend on what pstack skill happens to be installed on the host.
 */
function plantSkillFixture(agentDir: string): string {
	const skillDir = join(agentDir, "skills", "poteto-mode");
	mkdirSync(skillDir, { recursive: true });
	const skillPath = join(skillDir, "SKILL.md");
	writeFileSync(skillPath, "# poteto-mode\n", "utf8");
	return skillPath;
}

function setup(
	t: test.TestContext,
	options: {
		model?: any;
		potetoFlag?: boolean;
		thinkingLevel?: string;
		sessionEntries?: readonly unknown[];
		branch?: readonly unknown[];
		hasUI?: boolean;
		plantSkill?: boolean;
	} = {},
) {
	const agentDir = mkdtempSync(join(tmpdir(), "pi-poteto-glue-"));
	if (options.plantSkill ?? true) plantSkillFixture(agentDir);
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
	});
	(extension.default as (pi: unknown) => void)(fake.api);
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

async function startInMode(t: test.TestContext, mode: "normal" | "poteto", options: { model?: any } = {}) {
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

test("entering poteto mode caps xhigh effort at medium", async (t) => {
	const { fake, holder, ctx } = setup(t, { thinkingLevel: "xhigh" });
	await fake.fireEvent("session_start", {}, ctx);

	await fake.fireCommand("poteto", "on", ctx);

	assert.equal(fake.thinkingLevel, "medium");
	assert.equal(modeStatus(holder), "mode: poteto");
});

test("entering poteto mode leaves effort alone below the cap", async (t) => {
	const { fake, ctx } = setup(t, { thinkingLevel: "low" });
	await fake.fireEvent("session_start", {}, ctx);

	await fake.fireCommand("poteto", "on", ctx);

	assert.equal(fake.thinkingLevel, "low");
});

test("/effort accepts a level name", async (t) => {
	const { fake, holder, ctx } = setup(t);
	await fake.fireEvent("session_start", {}, ctx);

	await fake.fireCommand("effort", "high", ctx);

	assert.equal(fake.thinkingLevel, "high");
	assert.equal(holder.notifications.at(-1)?.message, "Effort set to high.");
});

test("/effort accepts aliases", async (t) => {
	const { fake, ctx } = setup(t);
	await fake.fireEvent("session_start", {}, ctx);

	await fake.fireCommand("effort", "med", ctx);

	assert.equal(fake.thinkingLevel, "medium");
});

test("/effort rejects an unknown level and lists the valid ones", async (t) => {
	const { fake, holder, ctx } = setup(t);
	await fake.fireEvent("session_start", {}, ctx);

	await fake.fireCommand("effort", "turbo", ctx);

	assert.equal(holder.notifications.at(-1)?.level, "warning");
	assert.match(holder.notifications.at(-1)!.message, /Unknown effort 'turbo'/);
	assert.equal(fake.thinkingLevel, "medium", "an invalid level must not change effort");
});

test("/effort without arguments reports the current level when there is no UI", async (t) => {
	const { fake, holder, ctx } = setup(t, { hasUI: false });
	await fake.fireEvent("session_start", {}, ctx);

	await fake.fireCommand("effort", "", ctx);

	assert.match(holder.notifications.at(-1)!.message, /Current effort: medium/);
	assert.equal(holder.selectCalls.length, 0);
});

test("/effort without arguments opens a picker marked with the current level", async (t) => {
	const holder = createFakeCtx({ hasUI: true, model: CLAUDE_MODEL, selectAnswers: [undefined] });
	const fake = createFakePi({ thinkingLevel: "medium" });
	(extension.default as (pi: unknown) => void)(fake.api);
	await fake.fireEvent("session_start", {}, holder.ctx);

	await fake.fireCommand("effort", "", holder.ctx);

	assert.equal(holder.selectCalls.length, 1);
	assert.ok(holder.selectCalls[0]!.options.includes("medium (current)"));
});

test("/effort applies the level chosen in the picker", async (t) => {
	const holder = createFakeCtx({ hasUI: true, model: CLAUDE_MODEL, selectAnswers: ["high (current)"] });
	const fake = createFakePi({ thinkingLevel: "medium" });
	(extension.default as (pi: unknown) => void)(fake.api);
	await fake.fireEvent("session_start", {}, holder.ctx);

	await fake.fireCommand("effort", "", holder.ctx);

	assert.equal(fake.thinkingLevel, "high");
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
	))[0] as { messages: any[] };

	const contents = result.messages.map((message) => message.content);
	assert.deepEqual(contents, ["keep me", [{ type: "text", text: "keep array" }], "assistant text"]);
});

test("inside poteto mode the context event does not rewrite history", async (t) => {
	const { fake, ctx } = await startInMode(t, "poteto");

	const result = await fake.fireEvent("context", { messages: [{ role: "user", content: "x" }] }, ctx);

	assert.deepEqual(result, [undefined]);
});

test("before_agent_start injects the poteto prompt block only in poteto mode", async (t) => {
	const normal = setup(t);
	await normal.fake.fireEvent("session_start", {}, normal.ctx);
	const normalResult = await normal.fake.fireEvent("before_agent_start", { messageType: "user" }, normal.ctx);
	assert.deepEqual(normalResult, [undefined]);

	const poteto = await startInMode(t, "poteto");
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
		injected.message.content.includes(join(poteto.agentDir, "skills", "poteto-mode", "SKILL.md")),
		"the block cites the discovered skill path",
	);
	assert.ok(
		injected.message.content.includes(join(poteto.agentDir, "skills", "arena", "SKILL.md")),
		"the block routes the arena skill without a lookup",
	);
});

test("before_agent_start falls back to the generic sentence when no skill is installed", async (t) => {
	const emptyHome = mkdtempSync(join(tmpdir(), "pi-poteto-home-"));
	const previousHome = process.env.HOME;
	process.env.HOME = emptyHome;
	t.after(() => {
		if (previousHome === undefined) delete process.env.HOME;
		else process.env.HOME = previousHome;
		rmSync(emptyHome, { recursive: true, force: true });
	});

	const { fake, ctx } = setup(t, { plantSkill: false });
	await fake.fireEvent("session_start", {}, ctx);
	await fake.fireCommand("mode", "poteto", ctx);

	const injected = (await fake.fireEvent("before_agent_start", { messageType: "user" }, ctx))[0] as {
		message: { content: string };
	};

	assert.match(injected.message.content, /\[POTETO MODE ACTIVE\]/);
	assert.match(injected.message.content, /read its poteto-mode SKILL\.md and playbooks on demand/);
	assert.doesNotMatch(injected.message.content, /is installed at \//);
	assert.doesNotMatch(injected.message.content, /Routed pstack skills/);
});

test("before_agent_start ignores non-user message types", async (t) => {
	const { fake, ctx } = await startInMode(t, "poteto");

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
	(extension.default as (pi: unknown) => void)(replacement.api);
	const holder = createFakeCtx({ cwd: "/home/arul/repos/pi", model: CLAUDE_MODEL });
	return { fake: replacement, holder };
}

async function fireNewSessionStart(fake: ReturnType<typeof createFakePi>, ctx: any, reason = "new") {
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
