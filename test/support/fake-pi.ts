import type { Api, Model } from "@earendil-works/pi-ai";
import type {
	ExtensionAPI,
	ExtensionContext,
	KeybindingsManager,
	ProviderConfig,
	SlashCommandInfo,
	Theme,
	ToolRenderers,
} from "@earendil-works/pi-coding-agent";
import type { Component, EditorComponent, TUI } from "@earendil-works/pi-tui";

/**
 * A host callback as the fake records it.
 *
 * Concrete host handlers are assignable to a `never[]` rest parameter, while
 * the fake supplies their arguments through {@link invokeRecorded}, the single
 * place that knows a handler's real signature.
 */
export type RecordedHandler = (...args: never[]) => unknown;

function invokeRecorded(handler: RecordedHandler, ...args: unknown[]): unknown {
	// The recorded handler carries the host's parameter types; the fake passes the values it recorded.
	return (handler as (...args: unknown[]) => unknown)(...args);
}

export interface RecordedNotification {
	readonly message: string;
	readonly level: string;
}

export interface RecordedEntry {
	readonly customType: string;
	readonly data: unknown;
}

/** Model fields tests supply. Extensions only read these, so a partial model is enough. */
export type FakeModel = Pick<Model<Api>, "provider" | "id"> & { readonly reasoning?: boolean };

/** The slash-command fields `pi.getCommands()` callers read. */
export type FakeSlashCommand = {
	readonly name: string;
	readonly description?: string;
	readonly source: SlashCommandInfo["source"];
	readonly sourceInfo: { readonly path: string };
};

export interface FakeCommand {
	readonly description?: string;
	readonly handler: RecordedHandler;
}

export interface FakePiOptions {
	readonly thinkingLevel?: string;
	readonly setModelResult?: boolean;
	readonly flags?: Record<string, unknown>;
	/** Slash commands `pi.getCommands()` reports, such as `skill:poteto-mode`. */
	readonly slashCommands?: readonly FakeSlashCommand[];
}

/** A registered tool renderer as tests see it: they answer `next()` with the fallback they want. */
export type FakeToolRendererResolver = (
	toolName: string,
	next: () => Partial<ToolRenderers> | undefined,
) => ToolRenderers | undefined;

export interface FakePi {
	readonly api: ExtensionAPI;
	readonly commands: Map<string, FakeCommand>;
	readonly shortcuts: Map<string, FakeCommand>;
	readonly handlers: Map<string, RecordedHandler[]>;
	readonly toolRenderers: FakeToolRendererResolver[];
	readonly providers: Map<string, ProviderConfig>;
	readonly unregisteredProviders: string[];
	readonly entries: RecordedEntry[];
	readonly userMessages: { text: string; options?: unknown }[];
	readonly eventListeners: Map<string, RecordedHandler[]>;
	readonly flags: Map<string, unknown>;
	readonly setModelCalls: Model<Api>[];
	thinkingLevel: string;
	setModelResult: boolean;
	fireCommand(name: string, args?: string, ctx?: ExtensionContext): Promise<unknown>;
	fireShortcut(key: string, ctx?: ExtensionContext): Promise<unknown>;
	fireEvent(name: string, event?: unknown, ctx?: ExtensionContext): Promise<unknown[]>;
	emitEvent(name: string, payload: unknown): void;
}

export function createFakePi(options: FakePiOptions = {}): FakePi {
	const commands = new Map<string, FakeCommand>();
	const shortcuts = new Map<string, FakeCommand>();
	const handlers = new Map<string, RecordedHandler[]>();
	const eventListeners = new Map<string, RecordedHandler[]>();
	const flags = new Map<string, unknown>(Object.entries(options.flags ?? {}));

	const state = {
		handlers,
		toolRenderers: [] as FakeToolRendererResolver[],
		providers: new Map<string, ProviderConfig>(),
		unregisteredProviders: [] as string[],
		entries: [] as RecordedEntry[],
		userMessages: [] as { text: string; options?: unknown }[],
		eventListeners,
		flags,
		setModelCalls: [] as Model<Api>[],
		thinkingLevel: options.thinkingLevel ?? "medium",
		setModelResult: options.setModelResult ?? true,
	};

	const api = {
		on(event: string, handler: RecordedHandler) {
			const list = handlers.get(event) ?? [];
			list.push(handler);
			handlers.set(event, list);
		},
		registerCommand(name: string, definition: FakeCommand) {
			commands.set(name, definition);
		},
		registerShortcut(key: string, definition: FakeCommand) {
			shortcuts.set(key, definition);
		},
		registerToolRenderer(factory: FakeToolRendererResolver) {
			state.toolRenderers.push(factory);
		},
		registerProvider(providerId: string, config: ProviderConfig) {
			state.providers.set(providerId, config);
		},
		unregisterProvider(providerId: string) {
			state.providers.delete(providerId);
			state.unregisteredProviders.push(providerId);
		},
		registerFlag(name: string, definition: { default?: unknown }) {
			if (!flags.has(name)) flags.set(name, definition.default);
		},
		getFlag(name: string) {
			return flags.get(name);
		},
		getCommands() {
			return options.slashCommands ?? [];
		},
		getThinkingLevel() {
			return state.thinkingLevel;
		},
		setThinkingLevel(level: string) {
			state.thinkingLevel = level;
		},
		async setModel(model: Model<Api>) {
			state.setModelCalls.push(model);
			return state.setModelResult;
		},
		sendUserMessage(text: string, messageOptions?: unknown) {
			state.userMessages.push({ text, options: messageOptions });
		},
		appendEntry(customType: string, data?: unknown) {
			state.entries.push({ customType, data });
		},
		events: {
			on(event: string, listener: RecordedHandler) {
				const list = eventListeners.get(event) ?? [];
				list.push(listener);
				eventListeners.set(event, list);
			},
			emit(event: string, payload: unknown) {
				for (const listener of eventListeners.get(event) ?? []) invokeRecorded(listener, payload);
			},
		},
	};

	async function fireEvent(event: string, payload?: unknown, ctx?: ExtensionContext): Promise<unknown[]> {
		const results: unknown[] = [];
		for (const handler of handlers.get(event) ?? []) {
			results.push(await invokeRecorded(handler, payload, ctx));
		}
		return results;
	}

	const fake: FakePi = {
		// The fake implements only the API surface the extensions under test use.
		api: api as unknown as ExtensionAPI,
		...state,
		commands,
		shortcuts,
		async fireCommand(name: string, args = "", ctx?: ExtensionContext) {
			const command = commands.get(name);
			if (!command) throw new Error(`Command '${name}' was not registered`);
			return invokeRecorded(command.handler, args, ctx);
		},
		async fireShortcut(key: string, ctx?: ExtensionContext) {
			const shortcut = shortcuts.get(key);
			if (!shortcut) throw new Error(`Shortcut '${key}' was not registered`);
			return invokeRecorded(shortcut.handler, ctx);
		},
		fireEvent,
		emitEvent(event: string, payload: unknown) {
			for (const listener of eventListeners.get(event) ?? []) invokeRecorded(listener, payload);
		},
	};

	// Mutations made through `api` must stay visible on the handle tests hold.
	Object.defineProperty(fake, "setModelResult", {
		enumerable: true,
		get: () => state.setModelResult,
		set: (value: boolean) => {
			state.setModelResult = value;
		},
	});
	Object.defineProperty(fake, "thinkingLevel", {
		enumerable: true,
		get: () => state.thinkingLevel,
		set: (value: string) => {
			state.thinkingLevel = value;
		},
	});

	return fake;
}

export interface PendingCustom {
	readonly factory: FakeCustomFactory;
	readonly resolve: (value: unknown) => void;
}

/** A `ctx.ui.custom()` factory as tests call it: the picker component also handles terminal input. */
export type FakeCustomFactory = (
	tui: TUI,
	theme: Theme,
	keybindings: KeybindingsManager,
	done: (result: unknown) => void,
) => Component & { handleInput(data: string): void };

/** A `ctx.ui.setFooter()` factory as tests call it. */
export type FakeFooterFactory = (
	tui: TUI,
	theme: Theme,
	footerData: FakeFooterData,
) => Component & { dispose?(): void };

/**
 * A `ctx.ui.setEditorComponent()` factory as tests call it. The host passes an
 * `EditorTheme`; tests pass the fake `Theme` for both theme arguments.
 */
export type FakeEditorFactory = (tui: TUI, theme: Theme, keybindings: KeybindingsManager) => EditorComponent;

export interface FakeCtxOptions {
	readonly cwd?: string;
	readonly hasUI?: boolean;
	readonly editorText?: string;
	readonly idle?: boolean;
	readonly model?: FakeModel | undefined;
	readonly thinkingLevel?: string;
	readonly models?: readonly FakeModel[];
	/** Models the session is scoped to, as `ctx.scopedModels`; empty means every model is usable. */
	readonly scopedModels?: readonly { readonly model: FakeModel; readonly thinkingLevel?: string }[];
	readonly providerDisplayNames?: Record<string, string>;
	readonly apiKeyResult?: unknown;
	readonly contextPercent?: number | null;
	readonly branch?: readonly unknown[];
	readonly entries?: readonly unknown[];
	readonly theme?: Theme;
	readonly selectAnswers?: readonly (string | undefined)[];
}

export interface FakeCtx {
	readonly ctx: ExtensionContext;
	readonly notifications: RecordedNotification[];
	readonly statuses: Map<string, string | undefined>;
	readonly editorState: { text: string; idle: boolean; aborts: number };
	readonly customCalls: PendingCustom[];
	readonly footerCalls: FakeFooterFactory[];
	readonly editorCalls: FakeEditorFactory[];
	readonly selectCalls: { title: string; options: readonly string[] }[];
	readonly renderRequests: { count: number };
}

export function createFakeTheme(): Theme {
	const passthrough = (first: unknown, second?: unknown): string =>
		typeof second === "string" ? second : typeof first === "string" ? first : "";
	const target: Record<string, (first: unknown, second?: unknown) => string> = {
		fg: passthrough,
		bold: passthrough,
	};
	// Extensions only call `fg`/`bold` on the theme; the passthrough proxy stands in for the host's Theme class.
	return new Proxy(target, {
		get: (object, property) =>
			typeof property === "string" && property in object ? object[property] : passthrough,
	}) as unknown as Theme;
}

export function createFakeTui(columns = 100, renderRequests: { count: number } = { count: 0 }): TUI {
	const tui = {
		terminal: { columns },
		requestRender() {
			renderRequests.count += 1;
		},
	};
	// Extensions only read `terminal.columns` and request renders; the rest of the host TUI is never touched.
	return tui as unknown as TUI;
}

/**
 * Keybindings stand-in: every lookup resolves to a matcher that never matches, unless
 * `overrides` lists the raw terminal input each keybinding id should match.
 */
export function createFakeKeybindings(
	overrides: Readonly<Record<string, readonly string[]>> = {},
): KeybindingsManager {
	const match = (data: string, keybinding: string): boolean =>
		(overrides[keybinding] ?? []).includes(data);
	// Every host keybinding method resolves to this matcher; only `matches` is called by the extensions under test.
	return new Proxy({}, { get: () => match }) as unknown as KeybindingsManager;
}

export interface FakeFooterData {
	getGitBranch(): string | undefined;
	onBranchChange(listener: RecordedHandler): () => void;
	getExtensionStatuses(): Map<string, string>;
	getAvailableProviderCount(): number;
	listenerCount(): number;
	fireBranchChange(next?: string): void;
}

export function createFakeFooterData(branch?: string): FakeFooterData {
	const listeners: RecordedHandler[] = [];
	return {
		getGitBranch: () => branch,
		onBranchChange(listener: RecordedHandler) {
			listeners.push(listener);
			return () => {
				const index = listeners.indexOf(listener);
				if (index >= 0) listeners.splice(index, 1);
			};
		},
		getExtensionStatuses: () => new Map<string, string>(),
		getAvailableProviderCount: () => 0,
		listenerCount: () => listeners.length,
		fireBranchChange(next?: string) {
			for (const listener of listeners) invokeRecorded(listener, next);
		},
	};
}

export function createFakeCtx(options: FakeCtxOptions = {}): FakeCtx {
	const notifications: RecordedNotification[] = [];
	const statuses = new Map<string, string | undefined>();
	const editorState = { text: options.editorText ?? "", idle: options.idle ?? true, aborts: 0 };
	const customCalls: PendingCustom[] = [];
	const footerCalls: FakeFooterFactory[] = [];
	const editorCalls: FakeEditorFactory[] = [];
	const selectCalls: { title: string; options: readonly string[] }[] = [];
	const renderRequests = { count: 0 };
	const selectAnswers = [...(options.selectAnswers ?? [])];
	const theme = options.theme ?? createFakeTheme();
	const models: readonly FakeModel[] = options.models ?? [];

	const ctx = {
		cwd: options.cwd ?? "/tmp/fake-cwd",
		hasUI: options.hasUI ?? true,
		model: options.model,
		scopedModels: options.scopedModels ?? [],
		thinkingLevel: options.thinkingLevel,
		isIdle: () => editorState.idle,
		abort: () => {
			editorState.aborts += 1;
			editorState.idle = true;
		},
		ui: {
			theme,
			getEditorText: () => editorState.text,
			setEditorText: (text: string) => {
				editorState.text = text;
			},
			notify(message: string, level = "info") {
				notifications.push({ message, level });
			},
			async select(title: string, choices: readonly string[]) {
				selectCalls.push({ title, options: choices });
				return selectAnswers.shift();
			},
			custom(factory: FakeCustomFactory) {
				customCalls.push({ factory, resolve: () => {} });
				return new Promise((resolve) => {
					customCalls[customCalls.length - 1] = { factory, resolve };
				});
			},
			setStatus(key: string, text: string | undefined) {
				statuses.set(key, text);
			},
			setFooter(factory: FakeFooterFactory) {
				footerCalls.push(factory);
			},
			setEditorComponent(factory: FakeEditorFactory) {
				editorCalls.push(factory);
			},
		},
		modelRegistry: {
			getAvailable() {
				return models;
			},
			find(provider: string, modelId: string) {
				return models.find((model) => model.provider === provider && model.id === modelId);
			},
			getProviderDisplayName(providerId: string) {
				return options.providerDisplayNames?.[providerId] ?? providerId;
			},
			async getApiKeyAndHeaders() {
				return options.apiKeyResult ?? { ok: false };
			},
		},
		getContextUsage() {
			return { percent: options.contextPercent ?? 0 };
		},
		sessionManager: {
			getBranch() {
				return options.branch ?? [];
			},
			getEntries() {
				return options.entries ?? [];
			},
		},
	};

	return {
		// The fake implements only the context surface the extensions under test use.
		ctx: ctx as unknown as ExtensionContext,
		notifications,
		statuses,
		editorState,
		customCalls,
		footerCalls,
		editorCalls,
		selectCalls,
		renderRequests,
	};
}