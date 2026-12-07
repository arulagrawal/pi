import { execFile } from "node:child_process";
import { homedir } from "node:os";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { truncateToWidth } from "@earendil-works/pi-tui";
import {
	formatMinimalStatusline,
	parseGitPorcelain,
	resolveDisplayMode,
	type GitCompactStatus,
	type StatuslineStyler,
} from "../src/statusline-format.ts";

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

export default function minimalStatuslineExtension(pi: ExtensionAPI): void {
	const homeDir = homedir();
	let cachedGit: GitCompactStatus = { staged: false, dirty: false, ahead: 0, behind: 0 };
	let requestRender: (() => void) | undefined;
	let currentCwd = process.cwd();
	let currentBranch: string | undefined;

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

					const line = formatMinimalStatusline(
						{
							cwd: ctx.cwd,
							homeDir,
							git,
							modelId: ctx.model?.id,
							thinkingLevel: thinking,
							mode,
							contextPercent: usage?.percent ?? null,
						},
						styler,
					);

					return [truncateToWidth(line, width)];
				},
			};
		});
	}

	pi.on("session_start", (_event, ctx) => {
		installFooter(ctx);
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
