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

export interface QuotaCacheDoc {
	readonly claude?: ProviderQuotaSnapshot;
	readonly codex?: ProviderQuotaSnapshot;
}

const MAX_UTILIZATION_FRACTION = 1.5;
const MAX_UTILIZATION_PERCENT = MAX_UTILIZATION_FRACTION * 100;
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

interface RawQuotaWindow {
	readonly usedPercent: unknown;
	readonly resetsAt?: unknown;
	readonly resetAfterSeconds?: unknown;
}

function toQuotaWindow(raw: RawQuotaWindow, nowMs: number): QuotaWindow | undefined {
	const used = parseFiniteNumber(raw.usedPercent);
	if (used === undefined || used < 0 || used > MAX_UTILIZATION_PERCENT) return undefined;

	let resetsAt = normalizeEpochSeconds(parseFiniteNumber(raw.resetsAt));
	if (resetsAt === undefined) {
		const after = parseFiniteNumber(raw.resetAfterSeconds);
		if (after !== undefined && after > 0) {
			resetsAt = Math.floor(nowMs / 1000 + after);
		}
	}
	return {
		usedPercent: clampPercent(used),
		...(resetsAt !== undefined ? { resetsAt } : {}),
	};
}

function makeSnapshot(
	kind: QuotaSourceKind,
	fiveHour: QuotaWindow | undefined,
	weekly: QuotaWindow | undefined,
	nowMs: number,
): ProviderQuotaSnapshot | undefined {
	if (!fiveHour && !weekly) return undefined;
	return {
		providerId: kind,
		capturedAtMs: nowMs,
		...(fiveHour ? { fiveHour } : {}),
		...(weekly ? { weekly } : {}),
	};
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

	return makeSnapshot("claude", readWindow("5h"), readWindow("7d"), nowMs);
}

export function parseCodexRateLimitHeaders(
	headers: Readonly<Record<string, string | undefined>>,
	nowMs: number,
): ProviderQuotaSnapshot | undefined {
	const map = lowerHeaders(headers);

	const readCodexWindow = (slot: "primary" | "secondary"): QuotaWindow | undefined =>
		toQuotaWindow(
			{
				usedPercent: map.get(`x-codex-${slot}-used-percent`),
				resetsAt: map.get(`x-codex-${slot}-reset-at`),
				resetAfterSeconds: map.get(`x-codex-${slot}-reset-after-seconds`),
			},
			nowMs,
		);

	return makeSnapshot("codex", readCodexWindow("primary"), readCodexWindow("secondary"), nowMs);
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
		return toQuotaWindow(
			{
				usedPercent: raw.used_percent,
				resetsAt: raw.reset_at,
				resetAfterSeconds: raw.reset_after_seconds,
			},
			nowMs,
		);
	};

	return makeSnapshot(
		"codex",
		parseWindowObj(rateLimit.primary_window),
		parseWindowObj(rateLimit.secondary_window),
		nowMs,
	);
}

function toCachedQuotaWindow(raw: unknown): QuotaWindow | undefined {
	if (!isRecord(raw)) return undefined;
	const usedPercent = parseFiniteNumber(raw.usedPercent);
	if (usedPercent === undefined || usedPercent < 0 || usedPercent > 100) return undefined;
	const resetsAt = normalizeEpochSeconds(parseFiniteNumber(raw.resetsAt));
	return {
		usedPercent,
		...(resetsAt !== undefined ? { resetsAt } : {}),
	};
}

function toCachedSnapshot(raw: unknown, kind: QuotaSourceKind): ProviderQuotaSnapshot | undefined {
	if (!isRecord(raw) || typeof raw.providerId !== "string") return undefined;
	const capturedAtMs = parseFiniteNumber(raw.capturedAtMs);
	if (capturedAtMs === undefined || capturedAtMs < 0) return undefined;
	return makeSnapshot(
		kind,
		toCachedQuotaWindow(raw.fiveHour),
		toCachedQuotaWindow(raw.weekly),
		capturedAtMs,
	);
}

export function parseQuotaCacheDoc(raw: unknown): QuotaCacheDoc {
	if (!isRecord(raw)) return {};
	const doc: { claude?: ProviderQuotaSnapshot; codex?: ProviderQuotaSnapshot } = {};
	const claude = toCachedSnapshot(raw.claude, "claude");
	if (claude) doc.claude = claude;
	const codex = toCachedSnapshot(raw.codex, "codex");
	if (codex) doc.codex = codex;
	return doc;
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
