import type { ExtensionAPI, ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import { Text, truncateToWidth, type Component, type TuiMouseEvent } from "@earendil-works/pi-tui";
import { findTodoState, formatTodoDetail, formatTodoRow, type Todo } from "./view.ts";

const WIDGET_KEY = "todos-click";
const ORIGINAL_WIDGET_KEY = "todos";
/** Rendered lines before the first todo: the title row. */
const TITLE_ROWS = 1;

function showDetail(ctx: ExtensionContext, todo: Todo, all: readonly Todo[]): void {
	void ctx.ui.custom<void>(
		(_tui, _theme, _kb, done) => {
			const body = new Text(formatTodoDetail(todo, all).join("\n"), 1, 1);
			return {
				render: (width: number) => body.render(width),
				invalidate: () => body.invalidate(),
				handleInput: () => done(),
				handleMouse: (event: TuiMouseEvent) => {
					if (event.type === "click") done();
					return { handled: true as const };
				},
			};
		},
		{ overlay: true },
	);
}

export class TodoList implements Component {
	private readonly ctx: ExtensionContext;
	private readonly theme: Theme;
	private readonly todos: readonly Todo[];

	constructor(ctx: ExtensionContext, theme: Theme, todos: readonly Todo[]) {
		this.ctx = ctx;
		this.theme = theme;
		this.todos = todos;
	}

	render(width: number): string[] {
		const title = `  ${this.theme.fg("muted", "Todos")} ${this.theme.fg("dim", "(click a row to view)")}`;
		const rows = this.todos.map((t) => truncateToWidth(`  ${formatTodoRow(t, this.todos, this.theme)}`, width));
		return [truncateToWidth(title, width), ...rows, ""];
	}

	handleMouse(event: TuiMouseEvent) {
		if (event.type !== "click" || event.button !== "left") return undefined;
		// Rows follow the title row; the trailing blank row and any click outside the list are not a todo.
		const index = event.y - TITLE_ROWS;
		if (index < 0 || index >= this.todos.length) return undefined;
		showDetail(this.ctx, this.todos[index]!, this.todos);
		return { handled: true as const };
	}

	invalidate(): void {}
}

function refresh(ctx: ExtensionContext): void {
	if (!ctx.hasUI) return;
	ctx.ui.setWidget(ORIGINAL_WIDGET_KEY, undefined);
	const state = findTodoState(ctx.sessionManager.getEntries());
	const open = state.todos.some((t) => t.status !== "completed");
	ctx.ui.setWidget(WIDGET_KEY, open ? (_tui, theme) => new TodoList(ctx, theme, state.todos) : undefined);
}

export default function (pi: ExtensionAPI): void {
	pi.on("session_start", (_e, ctx) => refresh(ctx));
	pi.on("session_tree", (_e, ctx) => refresh(ctx));
	pi.on("before_agent_start", (_e, ctx) => refresh(ctx));
	pi.on("tool_result", (_e, ctx) => refresh(ctx));
	pi.on("turn_end", (_e, ctx) => refresh(ctx));
	pi.on("session_shutdown", (_e, ctx) => {
		if (ctx.hasUI) ctx.ui.setWidget(WIDGET_KEY, undefined);
	});
}
