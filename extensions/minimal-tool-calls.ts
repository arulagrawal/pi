import type { ExtensionAPI, ExtensionContext, ToolRenderers } from "@earendil-works/pi-coding-agent";
import { Text, truncateToWidth, type Component } from "@earendil-works/pi-tui";
import { formatToolCallSummary, formatToolRunSummary, type ToolCallSummary } from "../src/tool-call-format.ts";
import { groupToolRuns, type SessionEntryLike, type ToolRun } from "../src/tool-runs.ts";

const EMPTY_COMPONENT: Component = {
	invalidate() {},
	render(): string[] {
		return [];
	},
};

function extractPlainText(content: readonly { type: string; text?: string }[]): string {
	return content
		.filter((part) => part.type === "text" && typeof part.text === "string")
		.map((part) => part.text ?? "")
		.join("\n")
		.trim();
}

/** Keep a folded run on one row instead of letting it wrap. */
function fitLine(text: string): Component {
	return {
		invalidate() {},
		render(width: number): string[] {
			return [truncateToWidth(text, width)];
		},
	};
}

interface Fold {
	readonly run: ToolRun;
	readonly head: boolean;
}

export default function minimalToolCallsExtension(pi: ExtensionAPI): void {
	let sessionManager: ExtensionContext["sessionManager"] | undefined;
	let folds: { readonly key: string; readonly index: Map<string, Fold> } | undefined;

	/**
	 * A tool renderer only sees its own call, so the run a call belongs to is read
	 * back from the session branch. Rebuilt when the branch moves, cached between
	 * renders because every row asks on every frame.
	 */
	function foldedRuns(): Map<string, Fold> | undefined {
		if (!sessionManager) return undefined;
		try {
			const branch = sessionManager.getBranch();
			const last = branch[branch.length - 1] as { readonly id?: string } | undefined;
			const key = `${sessionManager.getSessionId()}:${sessionManager.getLeafId()}:${branch.length}:${last?.id ?? ""}`;
			if (folds?.key !== key) {
				const index = new Map<string, Fold>();
				for (const run of groupToolRuns(branch as readonly SessionEntryLike[])) {
					run.members.forEach((member, position) => index.set(member.toolCallId, { run, head: position === 0 }));
				}
				folds = { key, index };
			}
			return folds.index;
		} catch {
			return undefined;
		}
	}

	pi.on("session_start", async (_event, ctx) => {
		sessionManager = ctx.sessionManager;
		folds = undefined;
	});

	pi.on("session_shutdown", async () => {
		sessionManager = undefined;
		folds = undefined;
	});

	pi.registerToolRenderer((toolName, next): ToolRenderers => {
		const fallback = next();
		if (toolName === "agy_run" && fallback) return fallback;

		return {
			renderShell: "self",
			renderCall(args, theme, context) {
				const expandKey = context.keyText?.("app.tools.expand") ?? "ctrl+o";
				const hint = theme.fg("dim", `(${expandKey} to expand)`);

				const fold = context.toolCallId === undefined ? undefined : foldedRuns()?.get(context.toolCallId);
				if (fold && !context.expanded) {
					if (!fold.head) return EMPTY_COMPONENT;
					const summaries = fold.run.members.map((member) => formatToolCallSummary(fold.run.toolName, member.args, context.cwd));
					const group = formatToolRunSummary(fold.run.toolName, summaries);
					const label = theme.bold(theme.fg("text", group.verb));
					const detail = group.detail ? ` ${theme.fg("muted", `(${group.detail})`)}` : "";
					return fitLine(`${theme.fg("success", "●")} ${label}${detail} ${hint}`);
				}

				const summary = formatToolCallSummary(toolName, args, context.cwd);
				const running = !context.argsComplete || context.isPartial || (!context.executionStarted && context.durationMs === undefined);

				const dot = context.isError
					? theme.fg("error", "●")
					: running
						? theme.fg("warning", "●")
						: theme.fg("success", "●");

				const verb = theme.bold(theme.fg("text", summary.verb));
				const detail = summary.detail ? ` ${theme.fg("muted", `(${summary.detail})`)}` : "";
				const expandHint = !running && !context.expanded ? ` ${hint}` : "";

				return new Text(`${dot} ${verb}${detail}${expandHint}`, 0, 0);
			},
			renderResult(result, options, theme, context) {
				const fold = context.toolCallId === undefined ? undefined : foldedRuns()?.get(context.toolCallId);
				if (fold && !options.expanded) return EMPTY_COMPONENT;

				if (!options.expanded) {
					if (context.isError) {
						const firstLine = extractPlainText(result.content).split("\n")[0]?.trim();
						if (firstLine) {
							return new Text(`  ${theme.fg("error", firstLine.slice(0, 120))}`, 0, 0);
						}
					}
					return EMPTY_COMPONENT;
				}

				if (fallback?.renderResult) {
					return fallback.renderResult(result, options, theme, context);
				}

				const text = extractPlainText(result.content);
				if (!text) return EMPTY_COMPONENT;
				const indented = text
					.split("\n")
					.map((line) => `  ${theme.fg("toolOutput", line)}`)
					.join("\n");
				return new Text(indented, 0, 0);
			},
		};
	});
}