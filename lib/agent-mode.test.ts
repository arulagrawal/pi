import assert from "node:assert/strict";
import test from "node:test";
import { parseAgentMode } from "./agent-mode.ts";

test("parseAgentMode accepts canonical and alias inputs", () => {
	assert.equal(parseAgentMode("poteto"), "poteto");
	assert.equal(parseAgentMode("poteto-mode"), "poteto");
	assert.equal(parseAgentMode("ON"), "poteto");
	assert.equal(parseAgentMode("normal"), "normal");
	assert.equal(parseAgentMode("off"), "normal");
	assert.equal(parseAgentMode("unknown"), undefined);
});
