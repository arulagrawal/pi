import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { TextContent } from "@earendil-works/pi-ai";
import {
	getAgentDir,
	type ExtensionAPI,
	type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { Key } from "@earendil-works/pi-tui";
import {
	buildPotetoPromptBlock,
	formatModeStatusText,
	parseAgentMode,
	type AgentMode,
	type ModeEntryData,
} from "../src/mode-state.ts";

const MODE_STATUS_KEY = "mode";
const MODE_ENTRY_TYPE = "poteto-mode";
const MODE_CONTEXT_TYPE = "poteto-mode-context";
const POTETO_MARKER = "[POTETO MODE ACTIVE]";

function findPotetoSkillPath(agentDir: string): string | undefined {
	const home = homedir();
	const candidates = [
		join(agentDir, "git", "github.com", "arulagrawal", "pstack", "pi", "skills", "poteto-mode", "SKILL.md"),
		join(agentDir, "git", "github.com", "arulagrawal", "pstack", "skills", "poteto-mode", "SKILL.md"),
		join(agentDir, "skills", "poteto-mode", "SKILL.md"),
		join(home, ".agents", "skills", "poteto-mode", "SKILL.md"),
		join(home, ".gemini", "config", "plugins", "pstack", "skills", "poteto-mode", "SKILL.md"),
	];
	for (const candidate of candidates) {
		if (existsSync(candidate)) return candidate;
	}
	return undefined;
}

export default function potetoModeExtension(pi: ExtensionAPI): void {
	const agentDir = getAgentDir();
	let activeMode: AgentMode = "normal";
	let pstackSkillPath = findPotetoSkillPath(agentDir);

	pi.registerFlag("poteto", {
		description: "Start in poteto mode (pstack discipline, medium effort cap, single-thread default)",
		type: "boolean",
		default: false,
	});

	function syncStatus(ctx: ExtensionContext): void {
		ctx.ui.setStatus(MODE_STATUS_KEY, formatModeStatusText(activeMode));
	}

	function persistMode(): void {
		const data: ModeEntryData = {
			mode: activeMode,
			...(pstackSkillPath ? { pstackSkillPath } : {}),
		};
		pi.appendEntry(MODE_ENTRY_TYPE, data);
	}

	function applyMode(next: AgentMode, ctx: ExtensionContext, announce: boolean): void {
		activeMode = next;
		pstackSkillPath = findPotetoSkillPath(agentDir);

		if (activeMode === "poteto") {
			const currentThinking = pi.getThinkingLevel();
			if (currentThinking === "xhigh" || currentThinking === "max") {
				pi.setThinkingLevel("medium");
			}
		}

		syncStatus(ctx);
		persistMode();

		if (announce) {
			const skillNote =
				activeMode === "poteto" && pstackSkillPath
					? ` (skill: ${pstackSkillPath})`
					: "";
			ctx.ui.notify(`Switched to ${activeMode} mode${skillNote}.`, "info");
		}
	}

	pi.registerCommand("poteto", {
		description: "Toggle poteto mode or pass on/off",
		handler: async (args, ctx) => {
			const trimmed = args.trim();
			if (!trimmed) {
				applyMode(activeMode === "poteto" ? "normal" : "poteto", ctx, true);
				return;
			}
			const parsed = parseAgentMode(trimmed);
			if (!parsed) {
				ctx.ui.notify("Usage: /poteto [on|off]", "warning");
				return;
			}
			applyMode(parsed, ctx, true);
		},
	});

	pi.registerCommand("mode", {
		description: "Switch agent mode: normal, poteto, or plan (via /plan)",
		handler: async (args, ctx) => {
			const trimmed = args.trim().toLowerCase();
			if (!trimmed) {
				if (!ctx.hasUI) {
					ctx.ui.notify(`Current mode: ${activeMode}`, "info");
					return;
				}
				const choice = await ctx.ui.select(`Select mode (current: ${activeMode})`, [
					"normal - Standard Pi coding agent",
					"poteto - pstack poteto-mode discipline",
					"plan - Use /plan for read-only planning mode",
				]);
				if (!choice) return;
				if (choice.startsWith("poteto")) {
					applyMode("poteto", ctx, true);
				} else if (choice.startsWith("normal")) {
					applyMode("normal", ctx, true);
				} else if (choice.startsWith("plan")) {
					ctx.ui.notify("Run /plan to enter read-only planning mode.", "info");
				}
				return;
			}

			if (trimmed === "plan") {
				ctx.ui.notify("Run /plan to enter read-only planning mode.", "info");
				return;
			}

			const parsed = parseAgentMode(trimmed);
			if (!parsed) {
				ctx.ui.notify("Unknown mode. Use /mode normal, /mode poteto, or /plan.", "warning");
				return;
			}
			applyMode(parsed, ctx, true);
		},
	});

	pi.registerShortcut(Key.ctrlAlt("o"), {
		description: "Toggle poteto mode",
		handler: async (ctx) => {
			applyMode(activeMode === "poteto" ? "normal" : "poteto", ctx, true);
		},
	});

	pi.on("context", async (event) => {
		if (activeMode === "poteto") return;

		return {
			messages: event.messages.filter((message) => {
				const custom = message as AgentMessage & { customType?: string };
				if (custom.customType === MODE_CONTEXT_TYPE) return false;
				if (custom.role !== "user") return true;
				if (typeof custom.content === "string") {
					return !custom.content.includes(POTETO_MARKER);
				}
				if (Array.isArray(custom.content)) {
					return !custom.content.some(
						(part) => part.type === "text" && (part as TextContent).text.includes(POTETO_MARKER),
					);
				}
				return true;
			}),
		};
	});

	pi.on("before_agent_start", async (event) => {
		if (event.messageType !== "user") return;
		if (activeMode !== "poteto") return;

		return {
			message: {
				customType: MODE_CONTEXT_TYPE,
				content: buildPotetoPromptBlock(pstackSkillPath),
				display: false,
			},
		};
	});

	pi.on("session_start", async (_event, ctx) => {
		pstackSkillPath = findPotetoSkillPath(agentDir);
		let restoredMode: AgentMode = pi.getFlag("poteto") === true ? "poteto" : "normal";

		for (const entry of ctx.sessionManager.getEntries()) {
			const record = entry as { type?: string; customType?: string; data?: Partial<ModeEntryData> };
			if (record.type === "custom" && record.customType === MODE_ENTRY_TYPE && record.data?.mode) {
				const parsed = parseAgentMode(record.data.mode);
				if (parsed) restoredMode = parsed;
			}
		}

		activeMode = restoredMode;
		syncStatus(ctx);
	});
}
