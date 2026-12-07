export const HIDDEN_THINKING_LABEL = "Thinking...";

const MAX_LIVE_VERDICTS = 200;

export interface ModelIdentity {
	readonly provider?: string;
	readonly model?: string;
}

export interface ThinkingLookupInput {
	readonly markdown: string;
	readonly isStreaming: boolean;
	readonly persistedModel?: ModelIdentity;
}

export function isDeepSeekModel(identity: ModelIdentity | undefined): boolean {
	if (!identity) return false;
	const provider = identity.provider?.trim().toLowerCase() ?? "";
	const model = identity.model?.trim().toLowerCase() ?? "";
	return provider.includes("deepseek") || model.includes("deepseek");
}

function isThinkingContentBlock(value: unknown): value is { readonly type: "thinking"; readonly thinking: string } {
	return (
		typeof value === "object" &&
		value !== null &&
		"type" in value &&
		value.type === "thinking" &&
		"thinking" in value &&
		typeof value.thinking === "string"
	);
}

export function extractThinkingRuns(content: readonly unknown[]): string[] {
	const runs: string[] = [];
	let currentRun: string[] = [];

	const flush = (): void => {
		if (currentRun.length === 0) return;
		runs.push(currentRun.join("\n\n"));
		currentRun = [];
	};

	for (const block of content) {
		if (isThinkingContentBlock(block)) {
			const trimmed = block.thinking.trim();
			if (trimmed) currentRun.push(trimmed);
		} else {
			flush();
		}
	}
	flush();

	return runs;
}

export class DeepSeekThinkingTracker {
	private activeModel: ModelIdentity | undefined;
	private streamingModel: ModelIdentity | undefined;
	private readonly liveVerdicts = new Map<string, boolean>();

	resetSession(model: ModelIdentity | undefined): void {
		this.activeModel = model;
		this.streamingModel = undefined;
		this.liveVerdicts.clear();
	}

	setActiveModel(model: ModelIdentity | undefined): void {
		this.activeModel = model;
	}

	onAssistantMessageStart(model: ModelIdentity | undefined): void {
		this.streamingModel = model ?? this.activeModel;
	}

	onAssistantMessageEnd(model: ModelIdentity | undefined, content: readonly unknown[]): void {
		const effectiveModel = model ?? this.streamingModel ?? this.activeModel;
		const hidden = isDeepSeekModel(effectiveModel);
		for (const run of extractThinkingRuns(content)) {
			this.recordLiveVerdict(run, hidden);
		}
		this.streamingModel = undefined;
	}

	shouldHideThinking(input: ThinkingLookupInput): boolean {
		if (input.persistedModel) {
			return isDeepSeekModel(input.persistedModel);
		}
		if (input.isStreaming) {
			return isDeepSeekModel(this.streamingModel ?? this.activeModel);
		}
		const recorded = this.liveVerdicts.get(input.markdown);
		if (recorded !== undefined) {
			return recorded;
		}
		return isDeepSeekModel(this.streamingModel ?? this.activeModel);
	}

	transformThinkingMarkdown(
		markdown: string,
		input: Omit<ThinkingLookupInput, "markdown">,
	): string {
		if (!markdown.trim()) return markdown;
		if (
			this.shouldHideThinking({
				markdown,
				isStreaming: input.isStreaming,
				persistedModel: input.persistedModel,
			})
		) {
			return HIDDEN_THINKING_LABEL;
		}
		return markdown;
	}

	private recordLiveVerdict(thinkingRun: string, hidden: boolean): void {
		if (this.liveVerdicts.has(thinkingRun)) {
			this.liveVerdicts.delete(thinkingRun);
		} else if (this.liveVerdicts.size >= MAX_LIVE_VERDICTS) {
			const oldest = this.liveVerdicts.keys().next().value;
			if (oldest !== undefined) {
				this.liveVerdicts.delete(oldest);
			}
		}
		this.liveVerdicts.set(thinkingRun, hidden);
	}
}
