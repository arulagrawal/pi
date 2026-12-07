import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import {
	getAgentDir,
	type ExtensionAPI,
	type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { truncateToWidth } from "@earendil-works/pi-tui";
import {
	formatResetDuration,
	normalizeQuotaProviderBucket,
	parseAnthropicRateLimitHeaders,
	parseCodexRateLimitHeaders,
	parseCodexWhamUsagePayload,
	settleExpiredQuotaWindows,
	type ProviderQuotaSnapshot,
	type QuotaSourceKind,
} from "../src/quota-usage.ts";
import {
	formatMinimalStatusline,
	parseGitPorcelain,
	resolveDisplayMode,
	type GitCompactStatus,
	type StatuslineStyler,
} from "../src/statusline-format.ts";

const CODEX_USAGE_URL = "https://chatgpt.com/backend-api/wham/usage";
const CODEX_POLL_MIN_INTERVAL_MS = 60_000;

interface QuotaCacheDoc {
	readonly claude?: ProviderQuotaSnapshot;
	readonly codex?: ProviderQuotaSnapshot;
}

function queryGitStatus(
	cwd: string,
	fallbackBranch: string | undefined,
	onResult: (status: GitCompactStatus) => void,
): void {
	execFile(
		"git",
		["status", "--porcelain=v1", "--branch"],
		{ cwd, timeout: 1500, maxBuffer: 64 * 1024 },
		(error, stdout) => {
			if (error) {
				onResult({
					branch: fallbackBranch,
					staged: false,
					dirty: false,
					ahead: 0,
					behind: 0,
				});
				return;
			}
			onResult(parseGitPorcelain(stdout, fallbackBranch));
		},
	);
}

function readQuotaCache(cachePath: string): Map<QuotaSourceKind, ProviderQuotaSnapshot> {
	const map = new Map<QuotaSourceKind, ProviderQuotaSnapshot>();
	if (!existsSync(cachePath)) return map;
	try {
		const raw = JSON.parse(readFileSync(cachePath, "utf8")) as QuotaCacheDoc;
		if (raw.claude) map.set("claude", raw.claude);
		if (raw.codex) map.set("codex", raw.codex);
	} catch {
		// Ignore malformed cache file.
	}
	return map;
}

function writeQuotaCache(
	cachePath: string,
	snapshots: ReadonlyMap<QuotaSourceKind, ProviderQuotaSnapshot>,
): void {
	try {
		mkdirSync(dirname(cachePath), { recursive: true });
		const doc: QuotaCacheDoc = {
			...(snapshots.get("claude") ? { claude: snapshots.get("claude") } : {}),
			...(snapshots.get("codex") ? { codex: snapshots.get("codex") } : {}),
		};
		writeFileSync(cachePath, `${JSON.stringify(doc, null, 2)}\n`, "utf8");
	} catch {
		// Cache persistence is best-effort.
	}
}

export default function minimalStatuslineExtension(pi: ExtensionAPI): void {
	const homeDir = homedir();
	const cachePath = join(getAgentDir(), "cache", "quota-usage.json");
	const quotaByKind = readQuotaCache(cachePath);

	let cachedGit: GitCompactStatus = { staged: false, dirty: false, ahead: 0, behind: 0 };
	let requestRender: (() => void) | undefined;
	let currentCwd = process.cwd();
	let currentBranch: string | undefined;
	let lastCodexPollAt = 0;
	let codexPollInFlight = false;

	function storeQuota(kind: QuotaSourceKind, snapshot: ProviderQuotaSnapshot): void {
		const prev = quotaByKind.get(kind);
		const merged: ProviderQuotaSnapshot = {
			providerId: snapshot.providerId,
			capturedAtMs: snapshot.capturedAtMs,
			fiveHour: snapshot.fiveHour ?? prev?.fiveHour,
			weekly: snapshot.weekly ?? prev?.weekly,
		};
		quotaByKind.set(kind, merged);
		writeQuotaCache(cachePath, quotaByKind);
		requestRender?.();
	}

	async function maybePollCodexUsage(ctx: ExtensionContext, force = false): Promise<void> {
		const bucket = normalizeQuotaProviderBucket(ctx.model?.provider);
		if (bucket !== "codex" || !ctx.model) return;
		const now = Date.now();
		if (codexPollInFlight || (!force && now - lastCodexPollAt < CODEX_POLL_MIN_INTERVAL_MS)) {
			return;
		}

		codexPollInFlight = true;
		lastCodexPollAt = now;
		try {
			const auth = await ctx.modelRegistry.getApiKeyAndHeaders(ctx.model);
			if (!auth.ok || !auth.apiKey) return;
			const headers: Record<string, string> = {
				Accept: "application/json",
				Authorization: `Bearer ${auth.apiKey}`,
				...(auth.headers ?? {}),
			};
			const response = await fetch(CODEX_USAGE_URL, {
				method: "GET",
				headers,
				signal: AbortSignal.timeout(8_000),
			});
			if (!response.ok) return;
			const payload: unknown = await response.json();
			const parsed = parseCodexWhamUsagePayload(payload, Date.now());
			if (parsed) storeQuota("codex", parsed);
		} catch {
			// Usage polling never interrupts coding turns.
		} finally {
			codexPollInFlight = false;
		}
	}

	function refreshGit(): void {
		const targetCwd = currentCwd;
		const fallbackBranch = currentBranch;
		queryGitStatus(targetCwd, fallbackBranch, (next) => {
			if (targetCwd !== currentCwd) return;
			cachedGit = next;
			requestRender?.();
		});
	}

	function installFooter(ctx: ExtensionContext): void {
		if (!ctx.hasUI) return;
		currentCwd = ctx.cwd;

		ctx.ui.setFooter((tui, theme, footerData) => {
			requestRender = () => tui.requestRender();
			currentBranch = footerData.getGitBranch() ?? undefined;
			refreshGit();

			const unsubBranch = footerData.onBranchChange(() => {
				currentBranch = footerData.getGitBranch() ?? undefined;
				refreshGit();
				tui.requestRender();
			});

			const styler: StatuslineStyler = {
				dim: (text) => theme.fg("dim", text),
				muted: (text) => theme.fg("muted", text),
				accent: (text) => theme.fg("accent", text),
				success: (text) => theme.fg("success", text),
				warning: (text) => theme.fg("warning", text),
				error: (text) => theme.fg("error", text),
				bold: (text) => theme.bold(text),
			};

			return {
				dispose() {
					unsubBranch();
					requestRender = undefined;
				},
				invalidate() {},
				render(width: number): string[] {
					const liveBranch = footerData.getGitBranch() ?? undefined;
					if (liveBranch !== currentBranch) {
						currentBranch = liveBranch;
						refreshGit();
					}

					const git: GitCompactStatus = {
						...cachedGit,
						branch: liveBranch ?? cachedGit.branch,
					};
					const mode = resolveDisplayMode(footerData.getExtensionStatuses());
					const usage = ctx.getContextUsage();
					const thinking = ctx.model?.reasoning ? pi.getThinkingLevel() : undefined;
					const quotaKind = normalizeQuotaProviderBucket(ctx.model?.provider);
					const quota = quotaKind ? quotaByKind.get(quotaKind) : undefined;

					const line = formatMinimalStatusline(
						{
							cwd: ctx.cwd,
							homeDir,
							git,
							modelId: ctx.model?.id,
							thinkingLevel: thinking,
							mode,
							contextPercent: usage?.percent ?? null,
							quota,
							nowMs: Date.now(),
						},
						styler,
					);

					return [truncateToWidth(line, width)];
				},
			};
		});
	}

	pi.on("after_provider_response", (event) => {
		const now = Date.now();
		const claude = parseAnthropicRateLimitHeaders(event.headers, now);
		if (claude) {
			storeQuota("claude", claude);
			return;
		}
		const codex = parseCodexRateLimitHeaders(event.headers, now);
		if (codex) {
			storeQuota("codex", codex);
		}
	});

	pi.registerCommand("usage", {
		description: "Show 5-hour and weekly subscription usage for the active provider",
		handler: async (_args, ctx) => {
			const provider = ctx.model?.provider;
			const kind = normalizeQuotaProviderBucket(provider);

			if (!kind) {
				const reason =
					provider === "antigravity"
						? "Antigravity (agy acp) does not expose 5h/weekly quota over ACP; keeping ToS-safe thin-client mode."
						: `Provider '${provider ?? "none"}' does not expose 5h/weekly subscription windows.`;
				ctx.ui.notify(reason, "info");
				return;
			}

			if (kind === "codex") {
				await maybePollCodexUsage(ctx, true);
			}

			const snapshot = quotaByKind.get(kind);
			if (!snapshot) {
				const hint =
					kind === "claude"
						? "No Claude quota observation yet. Claude Code reports 5h/weekly usage on response rate_limit_event updates."
						: "No Codex quota observation yet. Sign in via /login openai-codex or send one turn.";
				ctx.ui.notify(hint, "info");
				return;
			}

			const now = Date.now();
			const settled = settleExpiredQuotaWindows(snapshot, now);
			const lines: string[] = [`Usage (${provider}):`];
			if (settled.fiveHour) {
				const reset = settled.fiveHour.resetsAt
					? ` (resets in ${formatResetDuration(settled.fiveHour.resetsAt, now) ?? "now"})`
					: "";
				lines.push(`  5h: ${Math.round(settled.fiveHour.usedPercent)}% used${reset}`);
			}
			if (settled.weekly) {
				const reset = settled.weekly.resetsAt
					? ` (resets in ${formatResetDuration(settled.weekly.resetsAt, now) ?? "now"})`
					: "";
				lines.push(`  wk: ${Math.round(settled.weekly.usedPercent)}% used${reset}`);
			}
			ctx.ui.notify(lines.join("\n"), "info");
		},
	});

	pi.on("session_start", (_event, ctx) => {
		installFooter(ctx);
		void maybePollCodexUsage(ctx);
	});

	pi.on("model_select", (_event, ctx) => {
		void maybePollCodexUsage(ctx);
		requestRender?.();
	});

	pi.on("turn_end", (_event, ctx) => {
		currentCwd = ctx.cwd;
		refreshGit();
	});

	pi.on("agent_end", (_event, ctx) => {
		currentCwd = ctx.cwd;
		refreshGit();
	});
}
