import type { Theme } from "@earendil-works/pi-coding-agent";

export type TodoStatus = "pending" | "in-progress" | "completed";

export interface Todo {
	readonly id: number;
	readonly text: string;
	readonly status: TodoStatus;
	readonly blockedBy: readonly number[];
}

export interface TodoState {
	readonly todos: readonly Todo[];
}

const STATE_ENTRY = "todos.state";
const ICONS: Record<TodoStatus, string> = { pending: "○", "in-progress": "◐", completed: "●" };
const ORDER: Record<TodoStatus, number> = { "in-progress": 0, pending: 1, completed: 2 };

interface EntryLike {
	readonly type?: string;
	readonly customType?: string;
	readonly data?: unknown;
}

export function findTodoState(entries: readonly EntryLike[]): { todos: Todo[] } {
	for (let i = entries.length - 1; i >= 0; i--) {
		const entry = entries[i];
		if (entry?.customType !== STATE_ENTRY) continue;
		const todos: unknown = (entry.data as Partial<TodoState> | undefined)?.todos;
		if (Array.isArray(todos)) return { todos: [...(todos as Todo[])].sort((a, b) => ORDER[a.status] - ORDER[b.status] || a.id - b.id) };
	}
	return { todos: [] };
}

export function formatTodoRow(todo: Todo, all: readonly Todo[], theme: Pick<Theme, "fg">): string {
	const blocked = openBlockers(todo, all).length > 0;
	const color = todo.status === "in-progress" ? "accent" : todo.status === "completed" ? "dim" : "text";
	const suffix = blocked ? theme.fg("warning", " (blocked)") : "";
	return `${theme.fg(color, `${ICONS[todo.status]} #${todo.id} ${todo.text}`)}${suffix}`;
}

export function formatTodoDetail(todo: Todo, all: readonly Todo[]): string[] {
	const lines = [`Todo #${todo.id}`, "", todo.text, "", `Status: ${todo.status}`];
	if (todo.blockedBy.length > 0) {
		const names = todo.blockedBy.map((id) => {
			const dep = all.find((t) => t.id === id);
			return dep ? `#${id} ${dep.text} [${dep.status}]` : `#${id} (missing)`;
		});
		lines.push("Blocked by:", ...names.map((n) => `  ${n}`));
	}
	lines.push("", "Press any key or click to close");
	return lines;
}

function openBlockers(todo: Todo, all: readonly Todo[]): Todo[] {
	return all.filter((t) => todo.blockedBy.includes(t.id) && t.status !== "completed");
}
