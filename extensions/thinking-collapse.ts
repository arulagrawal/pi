import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { COLLAPSED_THINKING_LABEL } from "../src/thinking-label.ts";

export default function thinkingCollapseExtension(pi: ExtensionAPI): void {
	pi.on("session_start", (_event, ctx) => {
		if (ctx.hasUI) ctx.ui.setHiddenThinkingLabel(COLLAPSED_THINKING_LABEL);
	});
}
