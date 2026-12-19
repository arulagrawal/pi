import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// Injected into the renderer so it can reuse the package's theme and task redaction.
function compactAgentTree(roots, theme, width, frame, projectionFor) {
  const rows = [];
  function collect(job, parent) {
    const { steps, children = [], materializedKeys } = projectionFor(job);
    for (const child of children) {
      const lane = steps.find(s => s.runId === child.asyncId || (child.workflowKey && s.workflowKey === child.workflowKey));
      collect(child, lane);
    }
    for (const step of steps) {
      if (materializedKeys?.has(step.workflowKey) || materializedKeys?.has(step.runId)) continue;
      rows.push({ job, step, parent });
    }
    if (!steps.length && !children.length) rows.push({ job, step: parent ?? {}, parent });
  }
  for (const root of roots) collect(root);
  const priority = ({ job, step }) => ({ running: 0, failed: 1, queued: 2, pending: 3 })[step.status ?? job.status] ?? 4;
  rows.sort((a, b) => priority(a) - priority(b));
  const visible = rows.slice(0, Math.max(1, Math.floor((widgetLineBudget(false) - 1) / 2)));
  const hidden = rows.length - visible.length;
  const lines = [theme.fg('accent', 'Async agents') + theme.fg('dim', ' · background' + (hidden ? ` · +${hidden} more` : ''))];
  visible.forEach(({ job, step, parent }, index) => {
    const last = index === visible.length - 1;
    const state = step.status ?? job.status;
    const glyph = widgetStepGlyph(state, theme, widgetStepRunningSeed(step, index), frame, childThinkingLevel(step));
    const name = step.agent || job.agents?.[0] || widgetJobName(job);
    const model = step.model || parent?.model || job.model || 'model pending';
    const task = compactTaskText(step.description, step.label) || compactTaskText(parent?.description, parent?.label) || compactTaskText(job.description, job.label);
    const stats = widgetStepStats(theme, step, job.updatedAt);
    lines.push(`${last ? '└─' : '├─'} ${glyph} ${themeBold(theme, name)} · ${model}${contextModeBadge(theme, step.context)}${stats ? ` · ${stats}` : ''}`);
    lines.push(theme.fg('dim', `${last ? ' ' : '│'}    └─ ${task ? `${task} · ` : ''}${state}`));
  });
  return lines.map(line => truncLine(line, width));
}

export function patchAgentWidget(dir) {
  const targets = readdirSync(dir).filter(file => file.endsWith('.js') && readFileSync(join(dir, file), 'utf8').includes('function buildWidgetLinesWithProjection('));
  if (targets.length !== 1) throw new Error('Expected one pi-subagents widget renderer');
  const renderer = join(dir, targets[0]);
  const source = readFileSync(renderer, 'utf8');
  const anchor = 'function runningWidgetChildCount(';
  const call = 'fitAdaptiveWidgetLines(roots, buildLines, theme, width, expanded, frame, projectionFor, layout, elapsedSuffix)';
  const replacement = `expanded ? ${call} : compactAgentTree(roots, theme, width, frame, projectionFor)`;
  if (source.split(call).length !== 2 || !source.includes(anchor)) throw new Error('pi-subagents widget changed, review compact layout patch');
  const base = source.replace(/function compactAgentTree\([\s\S]*?(?=function runningWidgetChildCount\()/, '').replace(replacement, call);
  const updated = base.replace(anchor, () => `${compactAgentTree}\n${anchor}`).replace(call, replacement);
  if (updated === source) return [];
  writeFileSync(renderer, updated);
  return [renderer];
}
