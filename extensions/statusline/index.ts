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
	normalizeQuotaProviderBucket,
	parseAnthropicRateLimitHeaders,
	parseCodexRateLimitHeaders,
	parseQuotaCacheDoc,
	type ProviderQuotaSnapshot,
	type QuotaCacheDoc,
	type QuotaSourceKind,
} from "./quota.ts";
import {
	formatMinimalStatusline,
	formatQuotaWindows,
	parseGitPorcelain,
	resolveDisplayMode,
	type GitCompactStatus,
	type StatuslineStyler,
} from "./format.ts";

const EMPTY_GIT: GitCompactStatus = { staged: false, dirty: false, ahead: 0, behind: 0 };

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
				onResult({ ...EMPTY_GIT, branch: fallbackBranch });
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
		const doc = parseQuotaCacheDoc(JSON.parse(readFileSync(cachePath, "utf8")));
		if (doc.claude) map.set("claude", doc.claude);
		if (doc.codex) map.set("codex", doc.codex);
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

	let cachedGit: GitCompactStatus = EMPTY_GIT;
	let requestRender: (() => void) | undefined;
	let currentCwd = process.cwd();
	let currentBranch: string | undefined;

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
					const statuses = footerData.getExtensionStatuses();
					const confirmation = statuses.get("exit-confirmation");
					if (confirmation) return [truncateToWidth(styler.warning(confirmation), width)];

					const liveBranch = footerData.getGitBranch() ?? undefined;
					if (liveBranch !== currentBranch) {
						currentBranch = liveBranch;
						refreshGit();
					}

					const git: GitCompactStatus = {
						...cachedGit,
						branch: liveBranch ?? cachedGit.branch,
					};
					const mode = resolveDisplayMode(statuses);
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
			const lines: string[] = [`Usage (${provider}):`];
			for (const reading of formatQuotaWindows(snapshot, now)) {
				const reset = reading.resetDuration ? ` (resets in ${reading.resetDuration})` : "";
				lines.push(`  ${reading.slot}: ${reading.usedPercent}% used${reset}`);
			}
			ctx.ui.notify(lines.join("\n"), "info");
		},
	});

	pi.on("session_start", (_event, ctx) => {
		installFooter(ctx);
	});

	pi.on("model_select", () => {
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
