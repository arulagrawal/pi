/**
 * Label shown for a collapsed thinking run. Tool calls render as "● Verb (detail)",
 * so thinking uses a different glyph, no verb, and a click hint instead of ctrl+o.
 * `patches/runtime.ts` adds `×N` before the `·` when a turn folds several runs into one row.
 */
export const COLLAPSED_THINKING_LABEL = "∴ thinking · click to expand, ctrl+t toggles all";
