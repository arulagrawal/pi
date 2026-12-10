/**
 * Wraps an editor's `onSubmit` so a handled submission never reaches Pi's handler.
 *
 * A property descriptor is required because Pi's interactive mode wires the editor after construction:
 * `setCustomEditorComponent` builds the component and only then assigns `editor.onSubmit = ...`, so an
 * instance field or a class method would be overwritten. The default handler then consumes `/model`
 * itself, before extension `input` events run, so an extension cannot see that submission otherwise.
 * The getter hands back a wrapper around whatever handler Pi assigned, and the setter keeps it.
 */
export function interceptSubmit(
	editor: { onSubmit?: (text: string) => void },
	intercept: (text: string) => boolean,
): void {
	let delegateSubmit: ((text: string) => void) | undefined;
	Object.defineProperty(editor, "onSubmit", {
		configurable: true,
		enumerable: true,
		get: (): ((text: string) => void) | undefined => {
			if (!delegateSubmit) return undefined;
			return (text: string) => {
				if (intercept(text)) return;
				delegateSubmit?.(text);
			};
		},
		set: (fn: ((text: string) => void) | undefined) => {
			delegateSubmit = fn;
		},
	});
}