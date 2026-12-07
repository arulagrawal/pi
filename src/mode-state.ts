export type AgentMode = "normal" | "poteto";

export interface ModeEntryData {
	readonly mode: AgentMode;
	readonly pstackSkillPath?: string;
}

export function parseAgentMode(raw: string): AgentMode | undefined {
	const normalized = raw.trim().toLowerCase();
	if (normalized === "normal" || normalized === "default" || normalized === "off") {
		return "normal";
	}
	if (normalized === "poteto" || normalized === "poteto-mode" || normalized === "on") {
		return "poteto";
	}
	return undefined;
}

export function formatModeStatusText(mode: AgentMode): string {
	return mode === "poteto" ? "mode: poteto" : "mode: normal";
}

export function buildPotetoPromptBlock(skillPath?: string): string {
	const skillPointer = skillPath
		? `The full pstack poteto-mode skill is installed at ${skillPath}. Read it and any referenced playbooks or principle skills on demand when a task triggers them.`
		: "When the pstack skill repository (github.com/arulagrawal/pstack) is installed, read its poteto-mode SKILL.md and playbooks on demand.";

	return [
		"[POTETO MODE ACTIVE]",
		skillPointer,
		"",
		"Follow poteto-mode operating discipline:",
		"1. First response: restate the user's goal and the smallest change that meets it, then act.",
		"2. Complexity gate and effort cap: keep everyday reasoning effort at medium. Escalate to high only after two failed fixes on a stubborn bug or on an approved one-way door. Never auto-escalate to xhigh or max.",
		"3. Single-thread default: keep work touching fewer than 8 files in one subsystem in the main thread to preserve prompt cache. Spawn a subagent only for bulk payload isolation (>500 lines), cross-subsystem changes (>=8 files), or independent review.",
		"4. Data shape first: name core types and state ownership before writing logic. Across a function boundary, sketch two concise architectural options and pick the cleaner boundary.",
		"5. Domain and boundary discipline: encode state in discriminated unions or state machines instead of scattered booleans. Validate external inputs at boundaries and keep internal logic pure.",
		"6. Verification first: run deterministic checks (typecheck, lint, unit tests, real command or tool execution) before declaring done. Prove the real artifact works, never rely on proxies.",
		"7. Writing and code hygiene: use short declarative sentences without em dashes, filler, or AI vocabulary. Delete redundant comments and dead code before finishing.",
		"8. Autonomy: proceed on reversible work without blocking on the human. Pause only before irreversible actions (force-push, deploys, data deletion, external messages).",
	].join("\n");
}
