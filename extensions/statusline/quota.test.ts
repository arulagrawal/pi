import assert from "node:assert/strict";
import test from "node:test";
import {
	formatResetDuration,
	normalizeQuotaProviderBucket,
	parseAnthropicRateLimitHeaders,
	parseCodexRateLimitHeaders,
	parseCodexWhamUsagePayload,
	parseQuotaCacheDoc,
	settleExpiredQuotaWindows,
} from "./quota.ts";

test("normalizeQuotaProviderBucket maps supported subscription providers", () => {
	assert.equal(normalizeQuotaProviderBucket("claude-bridge"), "claude");
	assert.equal(normalizeQuotaProviderBucket("anthropic"), "claude");
	assert.equal(normalizeQuotaProviderBucket("openai-codex"), "codex");
	assert.equal(normalizeQuotaProviderBucket("openai"), "codex");
	assert.equal(normalizeQuotaProviderBucket("antigravity"), undefined);
	assert.equal(normalizeQuotaProviderBucket("cpa-deepseek"), undefined);
});

test("parseAnthropicRateLimitHeaders extracts 5h and 7d utilization and reset timestamps", () => {
	const nowMs = 1_700_000_000_000;
	const parsed = parseAnthropicRateLimitHeaders(
		{
			"anthropic-ratelimit-unified-5h-utilization": "0.32",
			"anthropic-ratelimit-unified-5h-reset": "1700008640",
			"anthropic-ratelimit-unified-7d-utilization": "0.27",
			"anthropic-ratelimit-unified-7d-reset": "1700432000",
		},
		nowMs,
	);
	assert.ok(parsed);
	assert.equal(parsed.providerId, "claude");
	assert.equal(Math.round(parsed.fiveHour!.usedPercent), 32);
	assert.equal(parsed.fiveHour!.resetsAt, 1_700_008_640);
	assert.equal(Math.round(parsed.weekly!.usedPercent), 27);
	assert.equal(parsed.weekly!.resetsAt, 1_700_432_000);
});

test("parseCodexRateLimitHeaders and parseCodexWhamUsagePayload parse 5h and weekly windows", () => {
	const nowMs = 1_700_000_000_000;
	const fromHeaders = parseCodexRateLimitHeaders(
		{
			"x-codex-primary-used-percent": "43",
			"x-codex-primary-reset-after-seconds": "6840",
			"x-codex-secondary-used-percent": "29",
			"x-codex-secondary-reset-at": "1700428400",
		},
		nowMs,
	);
	assert.ok(fromHeaders);
	assert.equal(fromHeaders.fiveHour?.usedPercent, 43);
	assert.equal(fromHeaders.fiveHour?.resetsAt, 1_700_006_840);
	assert.equal(fromHeaders.weekly?.usedPercent, 29);

	const fromWham = parseCodexWhamUsagePayload(
		{
			rate_limit: {
				primary_window: { used_percent: 18, reset_after_seconds: 3600 },
				secondary_window: { used_percent: 61, reset_at: 1_700_400_000 },
			},
		},
		nowMs,
	);
	assert.ok(fromWham);
	assert.equal(fromWham.fiveHour?.usedPercent, 18);
	assert.equal(fromWham.weekly?.usedPercent, 61);
});

test("formatResetDuration formats compact timers matching 2h24m, 4d23h, and 5d", () => {
	const baseMs = 1_700_000_000_000;
	const baseSec = baseMs / 1000;
	assert.equal(formatResetDuration(baseSec + 2 * 3600 + 24 * 60, baseMs), "2h24m");
	assert.equal(formatResetDuration(baseSec + 5 * 86400, baseMs), "5d");
	assert.equal(formatResetDuration(baseSec + 4 * 86400 + 23 * 3600, baseMs), "4d23h");
	assert.equal(formatResetDuration(baseSec + 45 * 60, baseMs), "45m");
	assert.equal(formatResetDuration(baseSec + 30, baseMs), "<1m");
	assert.equal(formatResetDuration(baseSec - 10, baseMs), undefined);
});

test("settleExpiredQuotaWindows zeroes windows whose reset timestamp has passed", () => {
	const nowMs = 1_700_010_000_000;
	const settled = settleExpiredQuotaWindows(
		{
			providerId: "claude",
			capturedAtMs: nowMs - 60_000,
			fiveHour: { usedPercent: 80, resetsAt: 1_700_009_000 },
			weekly: { usedPercent: 27, resetsAt: 1_700_442_000 },
		},
		nowMs,
	);
	assert.equal(settled.fiveHour?.usedPercent, 0);
	assert.equal(settled.fiveHour?.resetsAt, undefined);
	assert.equal(settled.weekly?.usedPercent, 27);
});

test("parseQuotaCacheDoc keeps well-formed cached snapshots intact", () => {
	const doc = parseQuotaCacheDoc({
		claude: {
			providerId: "claude",
			capturedAtMs: 1_700_000_000_000,
			fiveHour: { usedPercent: 32, resetsAt: 1_700_008_640 },
			weekly: { usedPercent: 27 },
		},
		codex: {
			providerId: "codex",
			capturedAtMs: 1_700_000_100_000,
			weekly: { usedPercent: 41, resetsAt: 1_700_432_000 },
		},
	});
	assert.deepEqual(doc, {
		claude: {
			providerId: "claude",
			capturedAtMs: 1_700_000_000_000,
			fiveHour: { usedPercent: 32, resetsAt: 1_700_008_640 },
			weekly: { usedPercent: 27 },
		},
		codex: {
			providerId: "codex",
			capturedAtMs: 1_700_000_100_000,
			weekly: { usedPercent: 41, resetsAt: 1_700_432_000 },
		},
	});
});

test("parseQuotaCacheDoc drops corrupt entries rather than producing NaN", () => {
	assert.deepEqual(parseQuotaCacheDoc(null), {});
	assert.deepEqual(parseQuotaCacheDoc("garbage"), {});
	assert.deepEqual(parseQuotaCacheDoc([{ claude: {} }]), {});
	assert.deepEqual(
		parseQuotaCacheDoc({ claude: { providerId: "claude", capturedAtMs: 1 } }),
		{},
		"snapshots without any valid window are dropped",
	);

	const doc = parseQuotaCacheDoc({
		claude: {
			providerId: "claude",
			capturedAtMs: 1_700_000_000_000,
			fiveHour: { usedPercent: "not-a-number", resetsAt: 1_700_008_640 },
			weekly: { usedPercent: 27, resetsAt: "bogus" },
		},
		codex: { providerId: 42, capturedAtMs: 1, fiveHour: { usedPercent: 5 } },
	});
	assert.equal(doc.codex, undefined, "entries with an invalid providerId are dropped");
	assert.deepEqual(doc.claude, {
		providerId: "claude",
		capturedAtMs: 1_700_000_000_000,
		weekly: { usedPercent: 27 },
	});
});
