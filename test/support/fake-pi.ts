export type AnyHandler = (...args: any[]) => any;

export interface RecordedNotification {
	readonly message: string;
	readonly level: string;
}

export interface RecordedEntry {
	readonly customType: string;
	readonly data: unknown;
}

export interface FakePiOptions {
	readonly thinkingLevel?: string;
	readonly setModelResult?: boolean;
	readonly flags?: Record<string, unknown>;
	/** Slash commands `pi.getCommands()` reports, such as `skill:poteto-mode`. */
	readonly slashCommands?: readonly { name: string; source: string; sourceInfo: { path: string } }[];
}

export interface FakePi {
	readonly api: any;
	readonly commands: Map<string, { description?: string; handler: AnyHandler }>;
	readonly shortcuts: Map<string, { description?: string; handler: AnyHandler }>;
	readonly handlers: Map<string, AnyHandler[]>;
	readonly toolRenderers: AnyHandler[];
	readonly providers: Map<string, any>;
	readonly unregisteredProviders: string[];
	readonly entries: RecordedEntry[];
	readonly userMessages: { text: string; options?: unknown }[];
	readonly eventListeners: Map<string, AnyHandler[]>;
	readonly flags: Map<string, unknown>;
	readonly setModelCalls: unknown[];
	thinkingLevel: string;
	setModelResult: boolean;
	fireCommand(name: string, args?: string, ctx?: any): Promise<unknown>;
	fireShortcut(key: string, ctx?: any): Promise<unknown>;
	fireEvent(name: string, event?: unknown, ctx?: any): Promise<unknown[]>;
	emitEvent(name: string, payload: unknown): void;
}

export function createFakePi(options: FakePiOptions = {}): FakePi {
	const commands = new Map<string, { description?: string; handler: AnyHandler }>();
	const shortcuts = new Map<string, { description?: string; handler: AnyHandler }>();
	const handlers = new Map<string, AnyHandler[]>();
	const eventListeners = new Map<string, AnyHandler[]>();
	const flags = new Map<string, unknown>(Object.entries(options.flags ?? {}));

	const state = {
		handlers,
		toolRenderers: [] as AnyHandler[],
		providers: new Map<string, any>(),
		unregisteredProviders: [] as string[],
		entries: [] as RecordedEntry[],
		userMessages: [] as { text: string; options?: unknown }[],
		eventListeners,
		flags,
		setModelCalls: [] as unknown[],
		thinkingLevel: options.thinkingLevel ?? "medium",
		setModelResult: options.setModelResult ?? true,
	};

	const api = {
		on(event: string, handler: AnyHandler) {
			const list = handlers.get(event) ?? [];
			list.push(handler);
			handlers.set(event, list);
		},
		registerCommand(name: string, definition: { description?: string; handler: AnyHandler }) {
			commands.set(name, definition);
		},
		registerShortcut(key: string, definition: { description?: string; handler: AnyHandler }) {
			shortcuts.set(key, definition);
		},
		registerToolRenderer(factory: AnyHandler) {
			state.toolRenderers.push(factory);
		},
		registerProvider(providerId: string, config: any) {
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
		async setModel(model: unknown) {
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
			on(event: string, listener: AnyHandler) {
				const list = eventListeners.get(event) ?? [];
				list.push(listener);
				eventListeners.set(event, list);
			},
			emit(event: string, payload: unknown) {
				for (const listener of eventListeners.get(event) ?? []) listener(payload);
			},
		},
	};

	async function fireEvent(event: string, payload?: unknown, ctx?: any): Promise<unknown[]> {
		const results: unknown[] = [];
		for (const handler of handlers.get(event) ?? []) {
			results.push(await handler(payload, ctx));
		}
		return results;
	}

	const fake: FakePi = {
		api,
		...state,
		commands,
		shortcuts,
		async fireCommand(name: string, args = "", ctx?: any) {
			const command = commands.get(name);
			if (!command) throw new Error(`Command '${name}' was not registered`);
			return command.handler(args, ctx);
		},
		async fireShortcut(key: string, ctx?: any) {
			const shortcut = shortcuts.get(key);
			if (!shortcut) throw new Error(`Shortcut '${key}' was not registered`);
			return shortcut.handler(ctx);
		},
		fireEvent,
		emitEvent(event: string, payload: unknown) {
			for (const listener of eventListeners.get(event) ?? []) listener(payload);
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
	readonly factory: AnyHandler;
	readonly resolve: (value: unknown) => void;
}

export interface FakeCtxOptions {
	readonly cwd?: string;
	readonly hasUI?: boolean;
	readonly editorText?: string;
	readonly idle?: boolean;
	readonly model?: { provider: string; id: string; reasoning?: boolean } | undefined;
	readonly thinkingLevel?: string;
	readonly models?: readonly any[];
	readonly providerDisplayNames?: Record<string, string>;
	readonly apiKeyResult?: unknown;
	readonly contextPercent?: number | null;
	readonly branch?: readonly unknown[];
	readonly entries?: readonly unknown[];
	readonly theme?: any;
	readonly selectAnswers?: readonly (string | undefined)[];
}

export interface FakeCtx {
	readonly ctx: any;
	readonly notifications: RecordedNotification[];
	readonly statuses: Map<string, string | undefined>;
	readonly editorState: { text: string; idle: boolean; aborts: number };
	readonly customCalls: PendingCustom[];
	readonly footerCalls: AnyHandler[];
	readonly editorCalls: AnyHandler[];
	readonly selectCalls: { title: string; options: readonly string[] }[];
	readonly renderRequests: { count: number };
}

export function createFakeTheme(): any {
	const passthrough = (first: unknown, second?: unknown): string =>
		typeof second === "string" ? second : typeof first === "string" ? first : "";
	const target: Record<string, AnyHandler> = { fg: passthrough, bold: passthrough };
	return new Proxy(target, {
		get: (object, property) =>
			typeof property === "string" && property in object ? object[property] : passthrough,
	});
}

export function createFakeTui(columns = 100, renderRequests: { count: number } = { count: 0 }): any {
	return {
		terminal: { columns },
		requestRender() {
			renderRequests.count += 1;
		},
	};
}

export function createFakeCtx(options: FakeCtxOptions = {}): FakeCtx {
	const notifications: RecordedNotification[] = [];
	const statuses = new Map<string, string | undefined>();
	const editorState = { text: options.editorText ?? "", idle: options.idle ?? true, aborts: 0 };
	const customCalls: PendingCustom[] = [];
	const footerCalls: AnyHandler[] = [];
	const editorCalls: AnyHandler[] = [];
	const selectCalls: { title: string; options: readonly string[] }[] = [];
	const renderRequests = { count: 0 };
	const selectAnswers = [...(options.selectAnswers ?? [])];
	const theme = options.theme ?? createFakeTheme();
	const models = options.models ?? [];

	const ctx = {
		cwd: options.cwd ?? "/tmp/fake-cwd",
		hasUI: options.hasUI ?? true,
		model: options.model,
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
			custom(factory: AnyHandler) {
				customCalls.push({ factory, resolve: () => {} });
				return new Promise((resolve) => {
					customCalls[customCalls.length - 1] = { factory, resolve };
				});
			},
			setStatus(key: string, text: string | undefined) {
				statuses.set(key, text);
			},
			setFooter(factory: AnyHandler) {
				footerCalls.push(factory);
			},
			setEditorComponent(factory: AnyHandler) {
				editorCalls.push(factory);
			},
		},
		modelRegistry: {
			getAvailable() {
				return models;
			},
			find(provider: string, modelId: string) {
				return models.find(
					(model: { provider?: string; id?: string }) =>
						model.provider === provider && model.id === modelId,
				);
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
		ctx,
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

export function createFakeFooterData(branch?: string): any {
	const listeners: AnyHandler[] = [];
	return {
		getGitBranch: () => branch,
		onBranchChange(listener: AnyHandler) {
			listeners.push(listener);
			return () => {
				const index = listeners.indexOf(listener);
				if (index >= 0) listeners.splice(index, 1);
			};
		},
		getExtensionStatuses: () => new Map<string, string>(),
		listenerCount: () => listeners.length,
		fireBranchChange(next?: string) {
			for (const listener of listeners) listener(next);
		},
	};
}