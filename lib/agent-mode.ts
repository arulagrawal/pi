/** Modes a session can be in. Plan mode is an overlay owned by a plan extension, not a stored mode. */
export type AgentMode = "normal" | "poteto";

export function parseAgentMode(raw: string): AgentMode | undefined {
	switch (raw.trim().toLowerCase()) {
		case "normal":
		case "default":
		case "off":
			return "normal";
		case "poteto":
		case "poteto-mode":
		case "on":
			return "poteto";
		default:
			return undefined;
	}
}
