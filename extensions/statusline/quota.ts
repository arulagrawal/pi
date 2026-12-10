export interface QuotaWindow {
	readonly usedPercent: number;
	readonly resetsAt?: number; // Unix epoch seconds
}

export interface ProviderQuotaSnapshot {
	readonly providerId: string;
	readonly capturedAtMs: number;
	readonly fiveHour?: QuotaWindow;
	readonly weekly?: QuotaWindow;
}

export type QuotaSourceKind = "claude" | "codex";

const MAX_UTILIZATION_FRACTION = 1.5;
const MAX_EPOCH_SECONDS = 10_000_000_000;

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseFiniteNumber(value: unknown): number | undefined {
	if (typeof value === "number") {
		return Number.isFinite(value) ? value : undefined;
	}
	if (typeof value === "string") {
		const trimmed = value.trim();
		if (!trimmed) return undefined;
		const parsed = Number(trimmed);
		return Number.isFinite(parsed) ? parsed : undefined;
	}
	return undefined;
}

function normalizeEpochSeconds(raw: number | undefined): number | undefined {
	if (raw === undefined || raw <= 0 || raw >= MAX_EPOCH_SECONDS) return undefined;
	return Math.floor(raw);
}

function clampPercent(raw: number): number {
	return Math.max(0, Math.min(100, raw));
}

function lowerHeaders(headers: Readonly<Record<string, string | undefined>>): Map<string, string> {
	const map = new Map<string, string>();
	for (const [k, v] of Object.entries(headers)) {
		if (typeof v === "string") {
			map.set(k.toLowerCase(), v);
		}
	}
	return map;
}

export function normalizeQuotaProviderBucket(providerId: string | undefined): QuotaSourceKind | undefined {
	if (!providerId) return undefined;
	if (providerId === "claude-bridge" || providerId === "anthropic") return "claude";
	if (providerId === "openai-codex" || providerId === "openai") return "codex";
	return undefined;
}

export function parseAnthropicRateLimitHeaders(
	headers: Readonly<Record<string, string | undefined>>,
	nowMs: number,
): ProviderQuotaSnapshot | undefined {
	const map = lowerHeaders(headers);
	const prefix = "anthropic-ratelimit-unified-";

	const readWindow = (abbr: string): QuotaWindow | undefined => {
		const util = parseFiniteNumber(map.get(`${prefix}${abbr}-utilization`));
		if (util === undefined || util < 0 || util > MAX_UTILIZATION_FRACTION) return undefined;
		const resetsAt = normalizeEpochSeconds(parseFiniteNumber(map.get(`${prefix}${abbr}-reset`)));
		return {
			usedPercent: clampPercent(util * 100),
			...(resetsAt !== undefined ? { resetsAt } : {}),
		};
	};

	const fiveHour = readWindow("5h");
	const weekly = readWindow("7d");
	if (!fiveHour && !weekly) return undefined;

	return {
		providerId: "claude",
		capturedAtMs: nowMs,
		...(fiveHour ? { fiveHour } : {}),
		...(weekly ? { weekly } : {}),
	};
}

export function parseCodexRateLimitHeaders(
	headers: Readonly<Record<string, string | undefined>>,
	nowMs: number,
): ProviderQuotaSnapshot | undefined {
	const map = lowerHeaders(headers);

	const readCodexWindow = (slot: "primary" | "secondary"): QuotaWindow | undefined => {
		const used = parseFiniteNumber(map.get(`x-codex-${slot}-used-percent`));
		if (used === undefined || used < 0 || used > 150) return undefined;

		let resetsAt = normalizeEpochSeconds(parseFiniteNumber(map.get(`x-codex-${slot}-reset-at`)));
		if (resetsAt === undefined) {
			const resetAfter = parseFiniteNumber(map.get(`x-codex-${slot}-reset-after-seconds`));
			if (resetAfter !== undefined && resetAfter > 0) {
				resetsAt = Math.floor(nowMs / 1000 + resetAfter);
			}
		}
		return {
			usedPercent: clampPercent(used),
			...(resetsAt !== undefined ? { resetsAt } : {}),
		};
	};

	const fiveHour = readCodexWindow("primary");
	const weekly = readCodexWindow("secondary");
	if (!fiveHour && !weekly) return undefined;

	return {
		providerId: "codex",
		capturedAtMs: nowMs,
		...(fiveHour ? { fiveHour } : {}),
		...(weekly ? { weekly } : {}),
	};
}

export function parseCodexWhamUsagePayload(
	payload: unknown,
	nowMs: number,
): ProviderQuotaSnapshot | undefined {
	if (!isRecord(payload)) return undefined;
	const rateLimit = isRecord(payload.rate_limit) ? payload.rate_limit : undefined;
	if (!rateLimit) return undefined;

	const parseWindowObj = (raw: unknown): QuotaWindow | undefined => {
		if (!isRecord(raw)) return undefined;
		const used = parseFiniteNumber(raw.used_percent);
		if (used === undefined || used < 0 || used > 150) return undefined;

		let resetsAt = normalizeEpochSeconds(parseFiniteNumber(raw.reset_at));
		if (resetsAt === undefined) {
			const after = parseFiniteNumber(raw.reset_after_seconds);
			if (after !== undefined && after > 0) {
				resetsAt = Math.floor(nowMs / 1000 + after);
			}
		}
		return {
			usedPercent: clampPercent(used),
			...(resetsAt !== undefined ? { resetsAt } : {}),
		};
	};

	const fiveHour = parseWindowObj(rateLimit.primary_window);
	const weekly = parseWindowObj(rateLimit.secondary_window);
	if (!fiveHour && !weekly) return undefined;

	return {
		providerId: "codex",
		capturedAtMs: nowMs,
		...(fiveHour ? { fiveHour } : {}),
		...(weekly ? { weekly } : {}),
	};
}

export function settleExpiredQuotaWindows(
	snapshot: ProviderQuotaSnapshot,
	nowMs: number,
): ProviderQuotaSnapshot {
	const nowSec = Math.floor(nowMs / 1000);
	const settle = (win: QuotaWindow | undefined): QuotaWindow | undefined => {
		if (!win) return undefined;
		if (win.resetsAt !== undefined && win.resetsAt <= nowSec) {
			return { usedPercent: 0 };
		}
		return win;
	};

	return {
		providerId: snapshot.providerId,
		capturedAtMs: snapshot.capturedAtMs,
		...(snapshot.fiveHour ? { fiveHour: settle(snapshot.fiveHour) } : {}),
		...(snapshot.weekly ? { weekly: settle(snapshot.weekly) } : {}),
	};
}

export function formatResetDuration(resetsAtSec: number, nowMs: number): string | undefined {
	const remainingSec = Math.floor(resetsAtSec - nowMs / 1000);
	if (remainingSec <= 0) return undefined;

	const totalMinutes = Math.floor(remainingSec / 60);
	if (totalMinutes < 1) return "<1m";

	const days = Math.floor(totalMinutes / (60 * 24));
	const hours = Math.floor((totalMinutes % (60 * 24)) / 60);
	const minutes = totalMinutes % 60;

	if (days > 0) {
		return hours > 0 ? `${days}d${hours}h` : `${days}d`;
	}
	if (hours > 0) {
		return minutes > 0 ? `${hours}h${minutes}m` : `${hours}h`;
	}
	return `${minutes}m`;
}
