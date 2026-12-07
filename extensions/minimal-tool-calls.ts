import type { ExtensionAPI, ToolRenderers } from "@earendil-works/pi-coding-agent";
import { Text, type Component } from "@earendil-works/pi-tui";
import { formatToolCallSummary } from "../src/tool-call-format.ts";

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

export default function minimalToolCallsExtension(pi: ExtensionAPI): void {
	pi.registerToolRenderer((toolName, next): ToolRenderers => {
		const fallback = next();

		return {
			renderShell: "self",
			renderCall(args, theme, context) {
				const summary = formatToolCallSummary(toolName, args, context.cwd);
				const running = !context.argsComplete || context.isPartial || (!context.executionStarted && context.durationMs === undefined);

				const dot = context.isError
					? theme.fg("error", "●")
					: running
						? theme.fg("warning", "●")
						: theme.fg("success", "●");

				const verb = theme.bold(theme.fg("text", summary.verb));
				const detail = summary.detail ? ` ${theme.fg("muted", `(${summary.detail})`)}` : "";
				const expandHint = !running && !context.expanded ? ` ${theme.fg("dim", "(ctrl+o to expand)")}` : "";

				return new Text(`${dot} ${verb}${detail}${expandHint}`, 0, 0);
			},
			renderResult(result, options, theme, context) {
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
