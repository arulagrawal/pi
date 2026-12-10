import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import {
	buildPotetoPromptBlock,
	formatModeStatusText,
	isPlanModeEnabledInEntries,
	isPstackSkillReadPath,
	nextCycleMode,
	pstackSkillsRoot,
	selectPlanBackend,
} from "./mode-state.ts";

test("nextCycleMode rotates normal -> poteto -> plan -> normal", () => {
	assert.equal(nextCycleMode("normal"), "poteto");
	assert.equal(nextCycleMode("poteto"), "plan");
	assert.equal(nextCycleMode("plan"), "normal");
});

test("isPlanModeEnabledInEntries reads latest plan-mode-state entry", () => {
	assert.equal(isPlanModeEnabledInEntries([]), false);
	assert.equal(
		isPlanModeEnabledInEntries([
			{ type: "custom", customType: "plan-mode-state", data: { enabled: true } },
		]),
		true,
	);
	assert.equal(
		isPlanModeEnabledInEntries([
			{ type: "custom", customType: "plan-mode-state", data: { enabled: true } },
			{ type: "custom", customType: "plan-mode-state", data: { enabled: false } },
		]),
		false,
	);
});

test("selectPlanBackend routes antigravity to agy-native and others to pi-plan-mode", () => {
	assert.equal(selectPlanBackend("antigravity"), "agy-native");
	assert.equal(selectPlanBackend("claude-bridge"), "pi-plan-mode");
	assert.equal(selectPlanBackend("openai-codex"), "pi-plan-mode");
	assert.equal(selectPlanBackend(undefined), "pi-plan-mode");
});

test("formatModeStatusText returns concise statusline label", () => {
	assert.equal(formatModeStatusText("normal"), "mode: normal");
	assert.equal(formatModeStatusText("plan"), "mode: plan");
	assert.equal(formatModeStatusText("poteto"), "mode: poteto");
});

test("buildPotetoPromptBlock includes skill path when discovered", () => {
	const withSkill = buildPotetoPromptBlock("/tmp/pstack/skills/poteto-mode/SKILL.md");
	assert.match(withSkill, /\[POTETO MODE ACTIVE\]/);
	assert.match(withSkill, /\/tmp\/pstack\/skills\/poteto-mode\/SKILL\.md/);

	const withoutSkill = buildPotetoPromptBlock();
	assert.match(withoutSkill, /github\.com\/arulagrawal\/pstack/);
});

test("buildPotetoPromptBlock routes each workflow skill to its absolute path", () => {
	const block = buildPotetoPromptBlock("/tmp/pstack/skills/poteto-mode/SKILL.md");

	assert.equal(pstackSkillsRoot("/tmp/pstack/skills/poteto-mode/SKILL.md"), "/tmp/pstack/skills");
	for (const skill of ["arena", "architect", "swarm", "interrogate", "thermos", "figure-it-out"]) {
		assert.ok(
			block.includes(join("/tmp/pstack/skills", skill, "SKILL.md")),
			`block should route ${skill} to its skill file`,
		);
	}
	assert.ok(block.includes(join("/tmp/pstack/skills", "poteto-mode", "playbooks", "<title>.md")));
});

test("buildPotetoPromptBlock omits routing paths when no skill is installed", () => {
	const block = buildPotetoPromptBlock();

	assert.doesNotMatch(block, /Routed pstack skills/);
	assert.doesNotMatch(block, /SKILL\.md$/m);
});

test("isPstackSkillReadPath matches poteto-mode and sibling pstack SKILL.md files only", () => {
	const skillPath = "/tmp/pstack/skills/poteto-mode/SKILL.md";
	assert.equal(isPstackSkillReadPath("/tmp/pstack/skills/poteto-mode/SKILL.md", skillPath), true);
	assert.equal(isPstackSkillReadPath("/tmp/pstack/skills/swarm/SKILL.md", skillPath), true);
	assert.equal(isPstackSkillReadPath("/tmp/pstack/skills/poteto-mode/playbooks/bug-fix.md", skillPath), false);
	assert.equal(isPstackSkillReadPath("/tmp/other/SKILL.md", skillPath), false);
	assert.equal(isPstackSkillReadPath("/tmp/pstack/skills/poteto-mode/SKILL.md", undefined), false);
});
