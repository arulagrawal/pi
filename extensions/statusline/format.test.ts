import assert from "node:assert/strict";
import test from "node:test";
import {
	formatCompactGit,
	formatContextPercent,
	formatMinimalStatusline,
	formatQuotaWindows,
	formatShortDir,
	parseGitPorcelain,
	resolveDisplayMode,
	type StatuslineStyler,
} from "./format.ts";

const PLAIN_STYLER: StatuslineStyler = {
	dim: (t) => t,
	muted: (t) => t,
	accent: (t) => t,
	success: (t) => t,
	warning: (t) => t,
	error: (t) => t,
	bold: (t) => t,
};

test("resolveDisplayMode prefers plan over poteto over normal", () => {
	assert.equal(resolveDisplayMode(new Map()), "normal");
	assert.equal(resolveDisplayMode(new Map([["mode", "mode: poteto"]])), "poteto");
	assert.equal(resolveDisplayMode(new Map([["mode", "mode: plan"]])), "plan");
	assert.equal(
		resolveDisplayMode(new Map([["mode", "mode: poteto"], ["plan-mode", "plan"]])),
		"plan",
	);
});

test("parseGitPorcelain extracts branch, dirty, staged, and ahead/behind counts", () => {
	const parsed = parseGitPorcelain(
		"## main...origin/main [ahead 2, behind 1]\nM  src/a.ts\n M src/b.ts\n?? c.ts\n",
	);
	assert.equal(parsed.branch, "main");
	assert.equal(parsed.staged, true);
	assert.equal(parsed.dirty, true);
	assert.equal(parsed.ahead, 2);
	assert.equal(parsed.behind, 1);
	assert.equal(formatCompactGit(parsed), "main+*↑2↓1");
});

test("formatShortDir contracts home directory to ~ and otherwise returns basename", () => {
	assert.equal(formatShortDir("/home/arul", "/home/arul"), "~");
	assert.equal(formatShortDir("/home/arul/repos/pi", "/home/arul"), "pi");
	assert.equal(formatShortDir("/", "/home/arul"), "/");
});

test("formatContextPercent maps thresholds cleanly", () => {
	assert.deepEqual(formatContextPercent(null), { label: "0%", severity: "ok" });
	assert.deepEqual(formatContextPercent(42.4), { label: "42%", severity: "ok" });
	assert.deepEqual(formatContextPercent(75), { label: "75%", severity: "warning" });
	assert.deepEqual(formatContextPercent(92), { label: "92%", severity: "error" });
});

test("formatQuotaWindows rounds percentages, settles expired windows, and reports reset durations", () => {
	const baseMs = 1_700_000_000_000;
	const baseSec = baseMs / 1000;
	const readings = formatQuotaWindows(
		{
			providerId: "claude",
			capturedAtMs: baseMs,
			fiveHour: { usedPercent: 32.4, resetsAt: baseSec + 2 * 3600 + 24 * 60 },
			weekly: { usedPercent: 27.6, resetsAt: baseSec - 10 },
		},
		baseMs,
	);
	assert.deepEqual(readings, [
		{ slot: "5h", usedPercent: 32, resetDuration: "2h24m" },
		{ slot: "wk", usedPercent: 0 },
	]);
});

test("formatMinimalStatusline renders compact single-line summary with optional 5h/wk quota", () => {
	const baseMs = 1_700_000_000_000;
	const baseSec = baseMs / 1000;
	const line = formatMinimalStatusline(
		{
			cwd: "/home/arul/repos/pi",
			homeDir: "/home/arul",
			git: { branch: "main", staged: false, dirty: true, ahead: 0, behind: 0 },
			modelId: "claude-sonnet-5-5",
			thinkingLevel: "medium",
			mode: "poteto",
			contextPercent: 12.6,
			nowMs: baseMs,
			quota: {
				providerId: "claude",
				capturedAtMs: baseMs,
				fiveHour: { usedPercent: 32, resetsAt: baseSec + 2 * 3600 + 24 * 60 },
				weekly: { usedPercent: 27, resetsAt: baseSec + 5 * 86400 },
			},
		},
		PLAIN_STYLER,
	);
	assert.equal(
		line,
		"● pi (main*) | claude-sonnet-5-5 (medium) POTETO | 5h 32% (2h24m) · wk 27% (5d) · ctx 13%",
	);
});
