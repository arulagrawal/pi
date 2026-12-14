import type { ExtensionAPI, ToolRenderers } from "@earendil-works/pi-coding-agent";
import { Container, MouseRegion, Text, truncateToWidth, visibleWidth, type Component } from "@earendil-works/pi-tui";
import { canonicalToolName, formatToolCallSummary, formatToolRunSummary, isPassThroughTool } from "./format.ts";
import { FoldTracker } from "./folds.ts";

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
function fitLine(line: (width: number) => string): Component {
	return {
		invalidate() {},
		render(width: number): string[] {
			return [truncateToWidth(line(width), width)];
		},
	};
}

/** One line of an expanded folded run that opens that member's output when clicked. */
function selectableLine(line: (width: number) => string, onSelect: () => void): Component {
	return new MouseRegion(fitLine(line), (event) => {
		if (event.type !== "click" || event.button !== "left") return undefined;
		onSelect();
		return { handled: true };
	});
}

class CommandOutput implements Component {
	readonly body: Component;
	readonly guide: string;

	constructor(body: Component, guide: string) {
		this.body = body;
		this.guide = guide;
	}

	invalidate() {
		this.body.invalidate();
	}

	render(width: number): readonly string[] {
		if (width <= 4) return this.body.render(width);
		return this.body.render(width - 4).map((line) => this.guide + line);
	}
}

export default function minimalToolCallsExtension(pi: ExtensionAPI): void {
	const folds = new FoldTracker();

	pi.on("session_start", async (_event, ctx) => folds.reset(ctx.sessionManager));
	pi.on("session_shutdown", async () => folds.reset());
	pi.on("message_update", async (event) => folds.streamed(event.message));
	pi.on("turn_end", async () => folds.settledStream());
	pi.on("agent_end", async () => folds.settledStream());
	pi.on("tool_execution_end", async (event) => {
		if (event.parentToolCallId === undefined) folds.finished(event.toolCallId, event.isError, event.result?.content);
	});

	pi.registerToolRenderer((toolName, next): ToolRenderers => {
		const fallback = next();
		if (isPassThroughTool(toolName) && fallback) return fallback;

		return {
			renderShell: "self",
			renderCall(args, theme, context) {
				const expandKey = context.keyText?.("app.tools.expand") ?? "ctrl+o";
				const hint = theme.fg("dim", `(${expandKey} to expand)`);

				if (context.toolCallId !== undefined) folds.syncExpanded(context.toolCallId, context.expanded);
				const fold = context.toolCallId === undefined ? undefined : folds.fold(context.toolCallId);
				if (context.toolCallId !== undefined) folds.drew(context.toolCallId, context.invalidate, fold);
				const expanded = fold ? fold.open : context.expanded;
				if (fold && !expanded) {
					if (!fold.head) return EMPTY_COMPONENT;
					const summaries = fold.run.members.map((member) => formatToolCallSummary(fold.run.toolName, member.args, context.cwd));
					const dot = theme.fg(fold.running ? "warning" : "success", "●");
					return fitLine((width) => {
						const renderRow = (groupWidth: number) => {
							const group = formatToolRunSummary(fold.run.toolName, summaries, groupWidth);
							const label = theme.bold(theme.fg("text", group.verb));
							const detail = group.detail ? ` ${theme.fg("muted", `(${group.detail})`)}` : "";
							return `${dot} ${label}${detail}`;
						};
						const row = renderRow(width);
						if (fold.running) return row;
						if (visibleWidth(`${row} ${hint}`) <= width) return `${row} ${hint}`;
						const compact = renderRow(Math.max(10, width - visibleWidth(hint) - 1));
						return visibleWidth(`${compact} ${hint}`) <= width ? `${compact} ${hint}` : row;
					});
				}

				if (fold && expanded) {
					const position = fold.run.members.findIndex((member) => member.toolCallId === context.toolCallId);
					const member = fold.run.members[position];
					if (!member) return EMPTY_COMPONENT;
					const summary = formatToolCallSummary(fold.run.toolName, member.args, context.cwd, true);
					const selected = fold.selectedId === member.toolCallId;
					const marker = selected ? theme.fg("accent", "▾") : theme.fg("dim", "▸");
					const counter = theme.fg("muted", `${position + 1}/${fold.run.members.length}`);
					const dot = theme.fg(member.pending ? "warning" : "success", "●");
					const verb = theme.bold(theme.fg(selected ? "accent" : "text", summary.verb));
					const detail = summary.detail ? ` ${theme.fg("muted", `(${summary.detail})`)}` : "";
					const row = selectableLine((width) => `${marker} ${counter} ${dot} ${verb}${detail}`, () => {
						if (context.toolCallId !== undefined) folds.select(context.toolCallId);
					});
					if (!fold.head) return row;

					const summaries = fold.run.members.map((entry) => formatToolCallSummary(fold.run.toolName, entry.args, context.cwd));
					const group = formatToolRunSummary(fold.run.toolName, summaries);
					const groupDot = theme.fg(fold.running ? "warning" : "success", "●");
					const header = fitLine((width) => {
						const label = theme.bold(theme.fg("text", group.verb));
						const note = theme.fg("dim", ` · click a command for its output · ${expandKey} to collapse`);
						return `${groupDot} ${label}${note}`;
					});
					const container = new Container();
					container.addChild(header);
					container.addChild(row);
					return container;
				}

				const summary = formatToolCallSummary(toolName, args, context.cwd, context.expanded);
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
				const fold = context.toolCallId === undefined ? undefined : folds.fold(context.toolCallId);
				const expanded = fold ? fold.open : options.expanded;
				if (fold && (!expanded || fold.selectedId !== context.toolCallId)) return EMPTY_COMPONENT;

				if (!expanded) {
					if (context.isError) {
						const firstLine = extractPlainText(result.content).split("\n")[0]?.trim();
						if (firstLine) {
							return new Text(`  ${theme.fg("error", firstLine.slice(0, 120))}`, 0, 0);
						}
					}
					return EMPTY_COMPONENT;
				}

				const name = canonicalToolName(toolName);
				const command = name === "bash" || name === "powershell";
				let body: Component;
				if (fallback?.renderResult) {
					const previous = context.lastComponent;
					const expandedContext = expanded === context.expanded ? context : { ...context, expanded };
					const fallbackOptions = options.expanded ? options : { ...options, expanded };
					body = fallback.renderResult(result, fallbackOptions, theme, previous instanceof CommandOutput
						? { ...expandedContext, lastComponent: previous.body }
						: expandedContext);
				} else {
					const text = extractPlainText(result.content);
					if (!text) return EMPTY_COMPONENT;
					const indent = command ? "" : "  ";
					body = new Text(text.split("\n").map((line) => indent + theme.fg("toolOutput", line)).join("\n"), 0, 0);
				}
				return command ? new CommandOutput(body, theme.fg("dim", "  │ ")) : body;
			},
		};
	});
}