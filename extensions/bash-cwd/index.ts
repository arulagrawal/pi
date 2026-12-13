import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

/** Pi spawns bash in the session cwd, so the `cd <cwd> &&` models prepend to commands is dead weight. */
export const CWD_RULE =
	"Bash commands already start in the directory shown in `<cwd>`; do not begin them with `cd` to that directory. " +
	"Run independent commands in separate bash calls so each result appears under its command. Keep pipelines and commands that share shell state together.";

export default function bashCwdExtension(pi: ExtensionAPI): void {
	pi.on("before_agent_start", (event) => {
		// A section, not promptGuidelines: delegated sessions render sections and skip `<rules>`.
		if (!event.systemPromptOptions.selectedTools.includes("bash")) return;
		event.systemPromptOptions.sections["bash-cwd"] = CWD_RULE;
	});
}
