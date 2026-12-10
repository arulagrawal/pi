import assert from "node:assert/strict";
import test from "node:test";
import { parseEffortLevel } from "./effort.ts";

test("parseEffortLevel parses canonical levels and short aliases", () => {
	assert.equal(parseEffortLevel("off"), "off");
	assert.equal(parseEffortLevel("none"), "off");
	assert.equal(parseEffortLevel("min"), "minimal");
	assert.equal(parseEffortLevel("med"), "medium");
	assert.equal(parseEffortLevel("HIGH"), "high");
	assert.equal(parseEffortLevel("xhigh"), "xhigh");
	assert.equal(parseEffortLevel("max"), "max");
	assert.equal(parseEffortLevel("turbo"), undefined);
});
