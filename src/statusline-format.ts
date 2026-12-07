import { basename } from "node:path";
import {
	formatResetDuration,
	settleExpiredQuotaWindows,
	type ProviderQuotaSnapshot,
	type QuotaWindow,
} from "./quota-usage.ts";

export type DisplayMode = "normal" | "poteto" | "plan";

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
	readonly severity: "ok" | "warning" | "error";
} {
	const value = percent === null || !Number.isFinite(percent) ? 0 : Math.max(0, Math.round(percent));
	const severity = value >= 90 ? "error" : value >= 70 ? "warning" : "ok";
	return { label: `${value}%`, severity };
}

function stylePercent(percent: number, style: StatuslineStyler): string {
	const rounded = Math.max(0, Math.round(percent));
	const label = `${rounded}%`;
	if (rounded >= 90) return style.bold(style.error(label));
	if (rounded >= 70) return style.bold(style.warning(label));
	return style.bold(style.success(label));
}

function formatQuotaWindowChip(
	prefix: string,
	win: QuotaWindow,
	nowMs: number,
	style: StatuslineStyler,
): string {
	const pct = stylePercent(win.usedPercent, style);
	const reset = win.resetsAt !== undefined ? formatResetDuration(win.resetsAt, nowMs) : undefined;
	return reset
		? `${style.muted(prefix)} ${pct} ${style.dim(`(${reset})`)}`
		: `${style.muted(prefix)} ${pct}`;
}

export function formatMinimalStatusline(
	snapshot: StatuslineSnapshot,
	style: StatuslineStyler,
): string {
	const sep = style.dim(" | ");
	const dotSep = style.dim(" · ");

	const modeDot =
		snapshot.mode === "plan"
			? style.accent("●")
			: snapshot.mode === "poteto"
				? style.warning("●")
				: style.success("●");

	const modeLabel =
		snapshot.mode === "plan"
			? style.bold(style.accent("PLAN"))
			: snapshot.mode === "poteto"
				? style.bold(style.warning("POTETO"))
				: style.bold(style.accent("NORMAL"));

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
		const settled = settleExpiredQuotaWindows(snapshot.quota, nowMs);
		if (settled.fiveHour) {
			rightSegments.push(formatQuotaWindowChip("5h", settled.fiveHour, nowMs, style));
		}
		if (settled.weekly) {
			rightSegments.push(formatQuotaWindowChip("wk", settled.weekly, nowMs, style));
		}
	}

	const ctxInfo = formatContextPercent(snapshot.contextPercent);
	const ctxValue =
		ctxInfo.severity === "error"
			? style.bold(style.error(ctxInfo.label))
			: ctxInfo.severity === "warning"
				? style.bold(style.warning(ctxInfo.label))
				: style.bold(style.success(ctxInfo.label));
	rightSegments.push(`${style.muted("ctx")} ${ctxValue}`);

	return `${leftPart}${sep}${middlePart}${sep}${rightSegments.join(dotSep)}`;
}
