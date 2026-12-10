import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Api, Model } from "@earendil-works/pi-ai";
import {
	DynamicBorder,
	type ExtensionAPI,
	type ExtensionContext,
	type KeybindingsManager,
	type Theme,
} from "@earendil-works/pi-coding-agent";
import {
	Container,
	type Focusable,
	Input,
	Key,
	matchesKey,
	Spacer,
	Text,
	type TUI,
	truncateToWidth,
	visibleWidth,
} from "@earendil-works/pi-tui";
import {
	buildProviderGroups,
	filterModelsInGroup,
	filterProviderGroups,
	formatContextWindow,
	matchesSearchTokens,
	modelsMatch,
	providerHaystack,
	type PickerView,
	type ProviderGroup,
	resolveModelCommandIntent,
} from "./picker.ts";

export const OPEN_MODEL_PICKER_EVENT = "arul:open-model-picker";

export interface OpenModelPickerEventPayload {
	readonly query?: string;
	readonly ctx?: ExtensionContext;
	handled: boolean;
}

interface DefaultModelSetting {
	readonly provider: string;
	readonly id: string;
}

type ModelCommit = "session" | "default";

type PickerOutcome =
	| { readonly kind: "select"; readonly model: Model<Api>; readonly commit: ModelCommit }
	| { readonly kind: "cancel" };

const MAX_VISIBLE_ROWS = 10;

/** Pi's selection bindings, so users who rebind them keep their chosen navigation keys. */
const SELECT_KEYBINDINGS = {
	up: "tui.select.up",
	down: "tui.select.down",
	pageUp: "tui.select.pageUp",
	pageDown: "tui.select.pageDown",
} as const;

function getSettingsPath(): string {
	const agentDir = process.env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent");
	return join(agentDir, "settings.json");
}

function readDefaultModelSetting(): DefaultModelSetting | undefined {
	try {
		const path = getSettingsPath();
		if (!existsSync(path)) return undefined;
		const parsed = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
		if (typeof parsed.defaultProvider === "string" && typeof parsed.defaultModel === "string") {
			return { provider: parsed.defaultProvider, id: parsed.defaultModel };
		}
		return undefined;
	} catch {
		return undefined;
	}
}

function writeDefaultModelSetting(model: Model<Api>): boolean {
	try {
		const path = getSettingsPath();
		const existing = existsSync(path)
			? (JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>)
			: {};
		const updated = {
			...existing,
			defaultProvider: model.provider,
			defaultModel: model.id,
		};
		writeFileSync(path, `${JSON.stringify(updated, null, 2)}\n`, "utf8");
		return true;
	} catch {
		return false;
	}
}

function padBetween(left: string, right: string, width: number): string {
	const leftWidth = visibleWidth(left);
	const rightWidth = visibleWidth(right);
	if (rightWidth === 0) return truncateToWidth(left, width);
	const gap = Math.max(2, width - leftWidth - rightWidth);
	if (leftWidth + gap + rightWidth <= width) {
		return `${left}${" ".repeat(gap)}${right}`;
	}
	const maxLeft = Math.max(8, width - rightWidth - 2);
	const clippedLeft = truncateToWidth(left, maxLeft);
	const remaining = Math.max(1, width - visibleWidth(clippedLeft) - rightWidth);
	return truncateToWidth(`${clippedLeft}${" ".repeat(remaining)}${right}`, width);
}

class ProviderModelPickerComponent extends Container implements Focusable {
	readonly capturesViewportInput = true;
	private _focused = false;
	private readonly tui: TUI;
	private readonly theme: Theme;
	private readonly keybindings: KeybindingsManager;
	private readonly groups: readonly ProviderGroup<Model<Api>>[];
	private readonly activeModel: Model<Api> | undefined;
	private readonly defaultModel: DefaultModelSetting | undefined;
	private readonly onComplete: (outcome: PickerOutcome) => void;
	private readonly headerText: Text;
	private readonly searchInput: Input;
	private readonly listContainer: Container;
	private readonly hintText: Text;
	private view: PickerView;

	get focused(): boolean {
		return this._focused;
	}

	set focused(value: boolean) {
		this._focused = value;
		this.searchInput.focused = value;
	}

	constructor(
		tui: TUI,
		theme: Theme,
		keybindings: KeybindingsManager,
		groups: readonly ProviderGroup<Model<Api>>[],
		initialView: PickerView,
		activeModel: Model<Api> | undefined,
		defaultModel: DefaultModelSetting | undefined,
		onComplete: (outcome: PickerOutcome) => void,
	) {
		super();
		this.tui = tui;
		this.theme = theme;
		this.keybindings = keybindings;
		this.groups = groups;
		this.view = initialView;
		this.activeModel = activeModel;
		this.defaultModel = defaultModel;
		this.onComplete = onComplete;

		this.headerText = new Text("", 0, 0);
		this.searchInput = new Input();
		if (initialView.query) {
			this.searchInput.setValue(initialView.query);
		}
		this.listContainer = new Container();
		this.hintText = new Text("", 0, 0);

		this.addChild(new DynamicBorder());
		this.addChild(this.headerText);
		this.addChild(new Spacer(1));
		this.addChild(this.searchInput);
		this.addChild(new Spacer(1));
		this.addChild(this.listContainer);
		this.addChild(new Spacer(1));
		this.addChild(this.hintText);
		this.addChild(new DynamicBorder());

		this.refreshView();
	}

	private getFilteredProviders(): ProviderGroup<Model<Api>>[] {
		const query = this.view.level === "providers" ? this.view.query : "";
		return filterProviderGroups(this.groups, query);
	}

	private getCurrentProviderGroup(): ProviderGroup<Model<Api>> | undefined {
		if (this.view.level !== "models") return undefined;
		const providerId = this.view.providerId;
		return this.groups.find((group) => group.providerId === providerId);
	}

	private getFilteredModels(): Model<Api>[] {
		const group = this.getCurrentProviderGroup();
		if (!group || this.view.level !== "models") return [];
		return filterModelsInGroup(group, this.view.query);
	}

	private getItemCount(): number {
		return this.view.level === "providers"
			? this.getFilteredProviders().length
			: this.getFilteredModels().length;
	}

	private clampIndex(index: number, count: number): number {
		if (count <= 0) return 0;
		return Math.max(0, Math.min(index, count - 1));
	}

	private moveSelection(delta: number): void {
		const count = this.getItemCount();
		if (count <= 0) return;
		const next = (this.view.selectedIndex + delta + count) % count;
		this.view = { ...this.view, selectedIndex: next };
		this.refreshView();
		this.tui.requestRender();
	}

	private openProvider(group: ProviderGroup<Model<Api>>): void {
		const providerQuery = this.view.level === "providers" ? this.view.query.trim() : "";
		const carryQuery =
			providerQuery.length > 0 && !matchesSearchTokens(providerHaystack(group), providerQuery)
				? providerQuery
				: "";

		const filtered = carryQuery ? filterModelsInGroup(group, carryQuery) : [...group.models];
		const activeIdx = filtered.findIndex((model) => modelsMatch(model, this.activeModel));

		this.view = {
			level: "models",
			providerId: group.providerId,
			query: carryQuery,
			selectedIndex: activeIdx >= 0 ? activeIdx : 0,
		};
		this.searchInput.setValue(carryQuery);
		this.refreshView();
		this.tui.requestRender();
	}

	private goBackToProviders(): void {
		const previousProviderId = this.view.level === "models" ? this.view.providerId : undefined;
		const providerIdx = previousProviderId
			? this.groups.findIndex((group) => group.providerId === previousProviderId)
			: 0;
		this.view = {
			level: "providers",
			query: "",
			selectedIndex: providerIdx >= 0 ? providerIdx : 0,
		};
		this.searchInput.setValue("");
		this.refreshView();
		this.tui.requestRender();
	}

	private completeSelection(commit: ModelCommit): void {
		const selected = this.getFilteredModels()[this.view.selectedIndex];
		if (selected) this.onComplete({ kind: "select", model: selected, commit });
	}

	private selectCurrent(): void {
		if (this.view.level === "providers") {
			const selected = this.getFilteredProviders()[this.view.selectedIndex];
			if (selected) this.openProvider(selected);
			return;
		}
		this.completeSelection("session");
	}

	private isBackKey(data: string): boolean {
		if (matchesKey(data, Key.escape)) return true;
		return (
			this.view.level === "models" &&
			this.searchInput.getValue().length === 0 &&
			(matchesKey(data, Key.left) || matchesKey(data, Key.backspace))
		);
	}

	handleInput(data: string): void {
		if (matchesKey(data, Key.ctrl("c"))) {
			this.onComplete({ kind: "cancel" });
			return;
		}

		if (this.isBackKey(data)) {
			if (this.view.level === "models") {
				this.goBackToProviders();
			} else {
				this.onComplete({ kind: "cancel" });
			}
			return;
		}

		// ctrl+p/ctrl+n are not default select bindings, so they stay fixed aliases next to the
		// configurable ones.
		if (this.keybindings.matches(data, SELECT_KEYBINDINGS.up) || matchesKey(data, Key.ctrl("p"))) {
			this.moveSelection(-1);
			return;
		}

		if (this.keybindings.matches(data, SELECT_KEYBINDINGS.down) || matchesKey(data, Key.ctrl("n"))) {
			this.moveSelection(1);
			return;
		}

		if (this.keybindings.matches(data, SELECT_KEYBINDINGS.pageUp)) {
			this.moveSelection(-MAX_VISIBLE_ROWS);
			return;
		}

		if (this.keybindings.matches(data, SELECT_KEYBINDINGS.pageDown)) {
			this.moveSelection(MAX_VISIBLE_ROWS);
			return;
		}

		if (matchesKey(data, Key.enter) || matchesKey(data, Key.return)) {
			this.selectCurrent();
			return;
		}

		if (matchesKey(data, Key.ctrl("s")) && this.view.level === "models") {
			this.completeSelection("default");
			return;
		}

		if (
			this.view.level === "providers" &&
			matchesKey(data, Key.right) &&
			this.searchInput.getValue().length === 0
		) {
			this.selectCurrent();
			return;
		}

		this.searchInput.handleInput(data);
		const nextQuery = this.searchInput.getValue();
		if (nextQuery !== this.view.query) {
			this.view = { ...this.view, query: nextQuery, selectedIndex: 0 };
			this.refreshView();
		}
		this.tui.requestRender();
	}

	private renderWindowBounds(total: number, selectedIndex: number): { start: number; end: number } {
		if (total <= MAX_VISIBLE_ROWS) return { start: 0, end: total };
		const half = Math.floor(MAX_VISIBLE_ROWS / 2);
		const start = Math.max(0, Math.min(selectedIndex - half, total - MAX_VISIBLE_ROWS));
		return { start, end: start + MAX_VISIBLE_ROWS };
	}

	private renderList<T>(
		rows: readonly T[],
		selectedIndex: number,
		renderRow: (row: T, isSelected: boolean) => string,
	): void {
		const { start, end } = this.renderWindowBounds(rows.length, selectedIndex);
		for (let i = start; i < end; i++) {
			this.listContainer.addChild(new Text(renderRow(rows[i]!, i === selectedIndex), 0, 0));
		}
		if (rows.length > MAX_VISIBLE_ROWS) {
			this.listContainer.addChild(
				new Text(this.theme.fg("dim", `  (${selectedIndex + 1}/${rows.length})`), 0, 0),
			);
		}
	}

	private refreshView(): void {
		const rowWidth = Math.max(40, (this.tui.terminal.columns || 80) - 4);
		this.listContainer.clear();

		if (this.view.level === "providers") {
			const providers = this.getFilteredProviders();
			const selectedIndex = this.clampIndex(this.view.selectedIndex, providers.length);
			if (selectedIndex !== this.view.selectedIndex) {
				this.view = { ...this.view, selectedIndex };
			}

			const activeSummary = this.activeModel
				? this.theme.fg("dim", `  current: ${this.activeModel.provider}/${this.activeModel.id}`)
				: "";
			this.headerText.setText(`  ${this.theme.fg("accent", this.theme.bold("Select provider"))}${activeSummary}`);
			this.hintText.setText(
				this.theme.fg("dim", "  ↑↓ navigate · Enter/→ open · type to filter · Esc cancel"),
			);

			if (providers.length === 0) {
				this.listContainer.addChild(new Text(this.theme.fg("muted", "  No matching providers"), 0, 0));
				return;
			}

			this.renderList(providers, selectedIndex, (group, isSelected) => {
				const cursor = isSelected ? this.theme.fg("accent", "› ") : "  ";
				const nameText = isSelected
					? this.theme.fg("accent", this.theme.bold(group.displayName))
					: group.displayName;
				const activeMark = group.hasActiveModel ? ` ${this.theme.fg("success", "✓")}` : "";
				const matchingCount = this.view.query.trim()
					? filterModelsInGroup(group, this.view.query).length
					: group.models.length;
				const shownCount =
					matchingCount > 0 && matchingCount < group.models.length
						? `${matchingCount}/${group.models.length}`
						: `${group.models.length}`;
				const rightMeta = this.theme.fg(
					isSelected ? "text" : "dim",
					`${shownCount} ${group.models.length === 1 ? "model" : "models"} →`,
				);
				return padBetween(`${cursor}${nameText}${activeMark}`, rightMeta, rowWidth);
			});
			return;
		}

		const group = this.getCurrentProviderGroup();
		if (!group) {
			this.goBackToProviders();
			return;
		}
		const models = this.getFilteredModels();
		const selectedIndex = this.clampIndex(this.view.selectedIndex, models.length);
		if (selectedIndex !== this.view.selectedIndex) {
			this.view = { ...this.view, selectedIndex };
		}

		const countLabel = this.theme.fg(
			"dim",
			`  ${models.length} ${models.length === 1 ? "model" : "models"}`,
		);
		this.headerText.setText(
			`  ${this.theme.fg("accent", this.theme.bold(`← ${group.displayName}`))}${countLabel}`,
		);
		this.hintText.setText(
			this.theme.fg("dim", "  ↑↓ navigate · Enter select · Ctrl+S default · ←/Esc back"),
		);

		if (models.length === 0) {
			this.listContainer.addChild(new Text(this.theme.fg("muted", "  No matching models"), 0, 0));
			return;
		}

		this.renderList(models, selectedIndex, (model, isSelected) => {
			const isActive = modelsMatch(model, this.activeModel);
			const isDefault = modelsMatch(model, this.defaultModel);

			const cursor = isSelected ? this.theme.fg("accent", "› ") : "  ";
			const modelLabel = isSelected ? this.theme.fg("accent", this.theme.bold(model.id)) : model.id;
			const activeMark = isActive ? ` ${this.theme.fg("success", "✓")}` : "";
			const defaultBadge = isDefault ? ` ${this.theme.fg("dim", "(default)")}` : "";

			const metaParts: string[] = [];
			const ctxLabel = formatContextWindow(model.contextWindow);
			if (ctxLabel) metaParts.push(ctxLabel);
			if (model.reasoning) metaParts.push("thinking");
			const rightMeta = metaParts.length > 0 ? this.theme.fg("dim", metaParts.join(" · ")) : "";

			return padBetween(`${cursor}${modelLabel}${activeMark}${defaultBadge}`, rightMeta, rowWidth);
		});
	}
}

export default function groupedModelPickerExtension(pi: ExtensionAPI): void {
	let activeCtx: ExtensionContext | undefined;
	let pickerOpen = false;

	async function applySelectedModel(
		ctx: ExtensionContext,
		model: Model<Api>,
		commit: ModelCommit,
	): Promise<void> {
		const ok = await pi.setModel(model);
		if (!ok) {
			ctx.ui.notify(`Cannot switch to ${model.provider}/${model.id}: missing credentials.`, "error");
			return;
		}
		if (commit === "default") {
			const saved = writeDefaultModelSetting(model);
			ctx.ui.notify(
				saved
					? `Default model: ${model.provider}/${model.id}`
					: `Model: ${model.provider}/${model.id} (failed to save default)`,
				saved ? "info" : "warning",
			);
			return;
		}
		ctx.ui.notify(`Model: ${model.provider}/${model.id}`, "info");
	}

	async function openGroupedPicker(ctx: ExtensionContext, rawArgs?: string): Promise<void> {
		if (!ctx.hasUI || pickerOpen) return;
		// A scoped session sees only its scoped models, mirroring the built-in picker.
		const scopedModels = ctx.scopedModels;
		const allModels =
			scopedModels.length > 0
				? scopedModels.map((entry) => entry.model)
				: ctx.modelRegistry.getAvailable();
		if (allModels.length === 0) {
			ctx.ui.notify("No models available. Run /login or configure a provider first.", "warning");
			return;
		}

		const intent = resolveModelCommandIntent(rawArgs, allModels, {
			activeModel: ctx.model ? { provider: ctx.model.provider, id: ctx.model.id } : undefined,
			getProviderDisplayName: (providerId) => ctx.modelRegistry.getProviderDisplayName(providerId),
		});

		if (intent.kind === "select") {
			await applySelectedModel(ctx, intent.model, "session");
			return;
		}

		const groups = buildProviderGroups(allModels, {
			activeModel: ctx.model ? { provider: ctx.model.provider, id: ctx.model.id } : undefined,
			showAll: intent.showAll,
			getProviderDisplayName: (providerId) => ctx.modelRegistry.getProviderDisplayName(providerId),
		});

		if (groups.length === 0) {
			ctx.ui.notify("No models available after filtering.", "warning");
			return;
		}

		pickerOpen = true;
		try {
			const defaultModel = readDefaultModelSetting();
			const outcome = await ctx.ui.custom<PickerOutcome>(
				(tui, theme, keybindings, done) =>
					new ProviderModelPickerComponent(
						tui,
						theme,
						keybindings,
						groups,
						intent.initialView,
						ctx.model,
						defaultModel,
						done,
					),
			);
			if (outcome?.kind === "select") {
				await applySelectedModel(ctx, outcome.model, outcome.commit);
			}
		} finally {
			pickerOpen = false;
		}
	}

	pi.on("session_start", (_event, ctx) => {
		activeCtx = ctx;
	});

	pi.on("model_select", (_event, ctx) => {
		activeCtx = ctx;
	});

	pi.events.on(OPEN_MODEL_PICKER_EVENT, (rawPayload: unknown) => {
		const payload = rawPayload as OpenModelPickerEventPayload | undefined;
		const ctx = payload?.ctx ?? activeCtx;
		if (!payload || !ctx?.hasUI) return;
		payload.handled = true;
		void openGroupedPicker(ctx, payload.query);
	});

	pi.registerShortcut("ctrl+l", {
		description: "Select model grouped by provider",
		handler: async (ctx) => {
			activeCtx = ctx;
			await openGroupedPicker(ctx);
		},
	});

	pi.registerCommand("models", {
		description: "Select model grouped by provider (supports provider name or --all)",
		handler: async (args, ctx) => {
			activeCtx = ctx;
			await openGroupedPicker(ctx, args);
		},
	});
}
