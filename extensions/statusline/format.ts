import { basename } from "node:path";
import {
	formatResetDuration,
	settleExpiredQuotaWindows,
	type ProviderQuotaSnapshot,
} from "./quota.ts";

export type DisplayMode = "normal" | "poteto" | "plan";
export type Severity = "ok" | "warning" | "error";

const CONTEXT_WARNING_PERCENT = 70;
const CONTEXT_ERROR_PERCENT = 90;

export interface GitCompactStatus {
	readonly branch?: string;
	readonly staged: boolean;
	readonly dirty: boolean;
	readonly ahead: number;
	readonly behind: number;
}

export interface StatuslineSnapshot {
	readonly cwd: string;
	readonly homeDir: string;
	readonly git: GitCompactStatus;
	readonly modelId?: string;
	readonly thinkingLevel?: string;
	readonly mode: DisplayMode;
	readonly contextPercent: number | null;
	readonly quota?: ProviderQuotaSnapshot;
	readonly nowMs?: number;
}

export interface StatuslineStyler {
	readonly dim: (text: string) => string;
	readonly muted: (text: string) => string;
	readonly accent: (text: string) => string;
	readonly success: (text: string) => string;
	readonly warning: (text: string) => string;
	readonly error: (text: string) => string;
	readonly bold: (text: string) => string;
}

export function resolveDisplayMode(extensionStatuses: ReadonlyMap<string, string>): DisplayMode {
	const planStatus = extensionStatuses.get("plan-mode");
	if (planStatus && planStatus.trim().length > 0) {
		return "plan";
	}
	const modeStatus = extensionStatuses.get("mode")?.toLowerCase() ?? "";
	if (modeStatus.includes("plan")) {
		return "plan";
	}
	if (modeStatus.includes("poteto")) {
		return "poteto";
	}
	return "normal";
}

export function parseGitPorcelain(output: string, fallbackBranch?: string): GitCompactStatus {
	let branch = fallbackBranch;
	let staged = false;
	let dirty = false;
	let ahead = 0;
	let behind = 0;

	for (const line of output.split(/\r?\n/)) {
		if (!line) continue;
		if (line.startsWith("## ")) {
			const header = line.slice(3).trim();
			const aheadMatch = /ahead (\d+)/.exec(header);
			const behindMatch = /behind (\d+)/.exec(header);
			if (aheadMatch?.[1]) ahead = Number(aheadMatch[1]);
			if (behindMatch?.[1]) behind = Number(behindMatch[1]);

			const branchPart = header.split("...")[0]?.split(" ")[0]?.trim();
			if (branchPart && branchPart !== "HEAD" && !branchPart.startsWith("No")) {
				branch = branchPart;
			}
			continue;
		}
		if (line.startsWith("??")) {
			dirty = true;
			continue;
		}
		const indexFlag = line[0] ?? " ";
		const worktreeFlag = line[1] ?? " ";
		if (indexFlag !== " " && indexFlag !== "?") staged = true;
		if (worktreeFlag !== " " && worktreeFlag !== "?") dirty = true;
	}

	return { branch, staged, dirty, ahead, behind };
}

export function formatShortDir(cwd: string, homeDir: string): string {
	const normalizedCwd = cwd.replace(/\/+$/, "") || "/";
	const normalizedHome = homeDir.replace(/\/+$/, "");
	if (normalizedHome && normalizedCwd === normalizedHome) {
		return "~";
	}
	if (normalizedCwd === "/") return "/";
	return basename(normalizedCwd);
}

export function formatCompactGit(git: GitCompactStatus): string {
	if (!git.branch) return "";
	let flags = "";
	if (git.staged) flags += "+";
	if (git.dirty) flags += "*";
	if (git.ahead > 0) flags += `↑${git.ahead}`;
	if (git.behind > 0) flags += `↓${git.behind}`;
	return `${git.branch}${flags}`;
}

export function formatContextPercent(percent: number | null): {
	readonly label: string;
	readonly severity: Severity;
} {
	const value = normalizePercent(percent);
	return { label: `${value}%`, severity: contextSeverity(value) };
}

function contextSeverity(percent: number): Severity {
	if (percent >= CONTEXT_ERROR_PERCENT) return "error";
	if (percent >= CONTEXT_WARNING_PERCENT) return "warning";
	return "ok";
}

function styleBySeverity(severity: Severity, text: string, style: StatuslineStyler): string {
	if (severity === "error") return style.bold(style.error(text));
	if (severity === "warning") return style.bold(style.warning(text));
	return style.bold(style.success(text));
}

function normalizePercent(percent: number | null): number {
	if (percent === null || !Number.isFinite(percent)) return 0;
	return Math.max(0, Math.round(percent));
}

export interface QuotaWindowReading {
	readonly slot: "5h" | "wk";
	readonly usedPercent: number;
	readonly resetDuration?: string;
}

/** Settled, rounded quota windows shared by the footer chips and the /usage command. */
export function formatQuotaWindows(
	snapshot: ProviderQuotaSnapshot,
	nowMs: number,
): readonly QuotaWindowReading[] {
	const settled = settleExpiredQuotaWindows(snapshot, nowMs);
	const windows = [
		["5h", settled.fiveHour],
		["wk", settled.weekly],
	] as const;
	const readings: QuotaWindowReading[] = [];
	for (const [slot, win] of windows) {
		if (!win) continue;
		const resetDuration = win.resetsAt !== undefined ? formatResetDuration(win.resetsAt, nowMs) : undefined;
		readings.push({
			slot,
			usedPercent: normalizePercent(win.usedPercent),
			...(resetDuration ? { resetDuration } : {}),
		});
	}
	return readings;
}

function formatQuotaWindowChip(reading: QuotaWindowReading, style: StatuslineStyler): string {
	const percent = styleBySeverity(
		contextSeverity(reading.usedPercent),
		`${reading.usedPercent}%`,
		style,
	);
	return reading.resetDuration
		? `${style.muted(reading.slot)} ${percent} ${style.dim(`(${reading.resetDuration})`)}`
		: `${style.muted(reading.slot)} ${percent}`;
}

interface ModeStyle {
	readonly dot: (style: StatuslineStyler) => string;
	readonly label: (style: StatuslineStyler) => string;
}

const MODE_STYLE: Record<DisplayMode, ModeStyle> = {
	plan: {
		dot: (style) => style.accent("●"),
		label: (style) => style.bold(style.accent("PLAN")),
	},
	poteto: {
		dot: (style) => style.warning("●"),
		label: (style) => style.bold(style.warning("POTETO")),
	},
	normal: {
		dot: (style) => style.success("●"),
		label: (style) => style.bold(style.accent("NORMAL")),
	},
};

export function formatMinimalStatusline(
	snapshot: StatuslineSnapshot,
	style: StatuslineStyler,
): string {
	const sep = style.dim(" | ");
	const dotSep = style.dim(" · ");

	const modeStyle = MODE_STYLE[snapshot.mode];
	const modeDot = modeStyle.dot(style);
	const modeLabel = modeStyle.label(style);

	const shortDir = formatShortDir(snapshot.cwd, snapshot.homeDir);
	const gitText = formatCompactGit(snapshot.git);
	const leftPart = gitText
		? `${modeDot} ${style.muted(shortDir)} ${style.dim(`(${gitText})`)}`
		: `${modeDot} ${style.muted(shortDir)}`;

	const modelText = snapshot.modelId ?? "no-model";
	const effortSuffix = snapshot.thinkingLevel ? ` (${snapshot.thinkingLevel})` : "";
	const middlePart = `${style.accent(`${modelText}${effortSuffix}`)} ${modeLabel}`;

	const rightSegments: string[] = [];
	if (snapshot.quota) {
		const nowMs = snapshot.nowMs ?? Date.now();
		for (const reading of formatQuotaWindows(snapshot.quota, nowMs)) {
			rightSegments.push(formatQuotaWindowChip(reading, style));
		}
	}

	const ctxInfo = formatContextPercent(snapshot.contextPercent);
	rightSegments.push(`${style.muted("ctx")} ${styleBySeverity(ctxInfo.severity, ctxInfo.label, style)}`);

	return `${leftPart}${sep}${middlePart}${sep}${rightSegments.join(dotSep)}`;
}
