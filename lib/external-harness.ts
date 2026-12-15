/**
 * Providers that run their own agent and prompt inside an external harness.
 * Pi's hidden prompt blocks are host guidance for Pi-owned models, so forwarding
 * them into these providers duplicates the harness's own setup and adds tokens.
 */
const EXTERNAL_HARNESS_PROVIDERS: ReadonlySet<string> = new Set(["antigravity", "claude-bridge"]);

export function isExternalHarnessProvider(provider: string | undefined): boolean {
	return provider !== undefined && EXTERNAL_HARNESS_PROVIDERS.has(provider);
}
