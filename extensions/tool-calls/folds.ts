import { groupToolRuns, resultStatus, type CallStatus, type SessionEntryLike, type ToolRun } from "./runs.ts";

export interface Fold {
	readonly run: ToolRun;
	readonly head: boolean;
	/** True while any call in the run has no result yet. */
	readonly running: boolean;
	/** True when the run is expanded into a list of its commands. */
	readonly open: boolean;
	/** Member whose output is visible while the run is open. */
	readonly selectedId: string;
}

/** The part of the session manager the tracker reads. */
export interface BranchSource {
	getBranch(): readonly unknown[];
	getSessionId(): string;
	getLeafId(): string | null;
}

interface Row {
	readonly invalidate?: () => void;
	readonly drawn: string;
}

type Part = Record<string, unknown>;

/** What a row looks like for a given fold. Two folds with the same signature draw the same. */
function signature(fold: Fold | undefined): string {
	if (!fold) return "solo";
	if (!fold.open && !fold.head) return "hidden";
	const members = fold.run.members.map((member) => (member.pending ? `${member.toolCallId}*` : member.toolCallId));
	return `${fold.head ? "head" : "member"}:${fold.open ? "open" : "closed"}:${fold.selectedId}:${members.join(",")}`;
}

function partsOf(message: unknown): Part[] {
	const content = (message as { content?: unknown } | null)?.content;
	if (!Array.isArray(content)) return [];
	return content.filter((part): part is Part => typeof part === "object" && part !== null);
}

/**
 * Decides which rows fold, early enough that a row never draws alone and then
 * merges. Pi announces a streaming message and a finished tool to extensions
 * before it draws them, but saves the message and its results to the branch only
 * afterwards. So the fold reads the branch plus the streaming message, with live
 * results laid over it, and redraws just the rows whose fold changed.
 */
export class FoldTracker {
	private session: BranchSource | undefined;
	private streaming: SessionEntryLike | undefined;
	private streamingKey = "";
	private readonly live = new Map<string, CallStatus>();
	private readonly rows = new Map<string, Row>();
	private readonly openHeads = new Set<string>();
	private readonly selected = new Map<string, string>();
	private version = 0;
	private cache: { readonly key: string; readonly index: Map<string, Fold> } | undefined;

	/** Starts over for a new session, or none. */
	reset(session?: BranchSource): void {
		this.session = session;
		this.streaming = undefined;
		this.streamingKey = "";
		this.live.clear();
		this.rows.clear();
		this.openHeads.clear();
		this.selected.clear();
		this.version++;
		this.cache = undefined;
	}

	/** The model streams a message. Rows are redrawn only when a call or visible text appears. */
	streamed(message: unknown): void {
		if ((message as { role?: unknown } | null)?.role !== "assistant") return;
		const parts = partsOf(message);
		const calls = parts.filter((part) => part.type === "toolCall" && typeof part.id === "string");
		const hasText = parts.some((part) => part.type === "text" && typeof part.text === "string" && part.text.trim() !== "");
		const key = calls.length === 0 ? "" : `${hasText}:${calls.map((call) => call.id).join(",")}`;
		this.streaming = key === "" ? undefined : { type: "message", message: { role: "assistant", content: parts } };
		if (key !== this.streamingKey) {
			this.streamingKey = key;
			this.refresh();
		}
	}

	/** The streaming message is saved or abandoned. */
	settledStream(): void {
		if (this.streaming === undefined) return;
		this.streaming = undefined;
		this.streamingKey = "";
		this.refresh();
	}

	/** A tool finished. Its result reaches the branch later. */
	finished(toolCallId: string, isError: boolean, content: unknown): void {
		this.live.set(toolCallId, resultStatus(isError, content));
		this.refresh();
	}

	fold(toolCallId: string): Fold | undefined {
		return this.index().get(toolCallId);
	}

	/**
	 * The host expands one row per click, so a folded run opens or closes as a whole
	 * from its head row. Other members are invalidated so they redraw at once.
	 */
	syncExpanded(toolCallId: string, expanded: boolean): void {
		const fold = this.index().get(toolCallId);
		if (!fold?.head) return;
		const headId = fold.run.members[0]?.toolCallId;
		if (headId === undefined || this.openHeads.has(headId) === expanded) return;
		if (expanded) this.openHeads.add(headId);
		else this.openHeads.delete(headId);
		this.version++;
		this.cache = undefined;
		for (const member of fold.run.members) {
			if (member.toolCallId !== toolCallId) this.rows.get(member.toolCallId)?.invalidate?.();
		}
	}

	/** Opens one member's output inside its run and redraws every row of that run. */
	select(toolCallId: string): void {
		const fold = this.index().get(toolCallId);
		if (!fold) return;
		const headId = fold.run.members[0]?.toolCallId;
		if (headId === undefined || this.selected.get(headId) === toolCallId) return;
		this.selected.set(headId, toolCallId);
		this.version++;
		this.cache = undefined;
		for (const member of fold.run.members) this.rows.get(member.toolCallId)?.invalidate?.();
	}

	/** A row was drawn with this fold. It is redrawn when the fold later changes. */
	drew(toolCallId: string, invalidate: () => void, fold: Fold | undefined): void {
		this.rows.set(toolCallId, { invalidate, drawn: signature(fold) });
	}

	private refresh(): void {
		this.version++;
		const index = this.index();
		for (const [toolCallId, row] of this.rows) {
			if (signature(index.get(toolCallId)) !== row.drawn) row.invalidate?.();
		}
	}

	private index(): Map<string, Fold> {
		const none = new Map<string, Fold>();
		if (!this.session) return none;
		try {
			const branch = this.session.getBranch() as readonly { readonly id?: string }[];
			const key = `${this.session.getSessionId()}:${this.session.getLeafId()}:${branch.length}:${branch[branch.length - 1]?.id ?? ""}:${this.version}`;
			if (this.cache?.key === key) return this.cache.index;
			const entries = this.streaming ? [...(branch as readonly SessionEntryLike[]), this.streaming] : (branch as readonly SessionEntryLike[]);
			const index = new Map<string, Fold>();
			for (const run of groupToolRuns(entries, this.live)) {
				const running = run.members.some((member) => member.pending);
				const head = run.members[0]?.toolCallId ?? "";
				const open = this.openHeads.has(head);
				const chosen = this.selected.get(head);
				const selectedId = chosen !== undefined && run.members.some((member) => member.toolCallId === chosen) ? chosen : head;
				run.members.forEach((member, position) => {
					const isHead = head === "" ? position === 0 : member.toolCallId === head;
					index.set(member.toolCallId, { run, head: isHead, running, open, selectedId });
				});
			}
			this.cache = { key, index };
			return index;
		} catch {
			return none;
		}
	}
}
