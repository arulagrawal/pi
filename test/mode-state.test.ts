import assert from "node:assert/strict";
import test from "node:test";
import {
	buildPotetoPromptBlock,
	formatModeStatusText,
	parseAgentMode,
} from "../src/mode-state.ts";

test("parseAgentMode accepts canonical and alias inputs", () => {
	assert.equal(parseAgentMode("poteto"), "poteto");
	assert.equal(parseAgentMode("poteto-mode"), "poteto");
	assert.equal(parseAgentMode("ON"), "poteto");
	assert.equal(parseAgentMode("normal"), "normal");
	assert.equal(parseAgentMode("off"), "normal");
	assert.equal(parseAgentMode("unknown"), undefined);
});

test("formatModeStatusText returns concise statusline label", () => {
	assert.equal(formatModeStatusText("normal"), "mode: normal");
	assert.equal(formatModeStatusText("poteto"), "mode: poteto");
});

test("buildPotetoPromptBlock includes skill path when discovered", () => {
	const withSkill = buildPotetoPromptBlock("/tmp/pstack/skills/poteto-mode/SKILL.md");
	assert.match(withSkill, /\[POTETO MODE ACTIVE\]/);
	assert.match(withSkill, /\/tmp\/pstack\/skills\/poteto-mode\/SKILL\.md/);

	const withoutSkill = buildPotetoPromptBlock();
	assert.match(withoutSkill, /github\.com\/arulagrawal\/pstack/);
});
