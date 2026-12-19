import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

const bundle = pathToFileURL(resolve('node_modules/pi-subagents/bundle') + '/');
const renderers = readdirSync(bundle).filter(file => file.endsWith('.js') &&
  readFileSync(new URL(file, bundle), 'utf8').includes('function renderWidget(ctx,'));
assert.equal(renderers.length, 1, 'Expected one installed pi-subagents widget renderer');
const { renderWidget } = await import(new URL(renderers[0], bundle).href);

test('the installed async workflow widget shows compact worker rows', () => {
  const now = Date.now();
  const workflow = {
    asyncId: 'demo-workflow', mode: 'workflow', status: 'running',
    startedAt: now, updatedAt: now, stepsTotal: 2,
  };
  const children = [1, 2].map(n => ({
    asyncId: `child-${n}`, workflowKey: `task-${n}`, parentWorkflowRunId: workflow.asyncId,
    mode: 'single', agents: ['demo-worker'], status: 'running',
    asyncDir: '/tmp/demo', cwd: '/tmp/demo', startedAt: now, updatedAt: now,
    steps: [{ index: 0, agent: 'demo-worker', model: `model-${n}`, label: `Worker task ${n}`, status: 'running', toolCount: 3 }],
  }));
  let component;
  const ui = { setWidget(_key, value) { component = value; }, getToolsExpanded: () => false };
  renderWidget({ hasUI: true, ui }, [workflow, ...children]);
  const theme = { fg: (_color, text) => text, bold: text => text };
  const output = component({ requestRender() {} }, theme).render(120).map(line => line.trimEnd()).join('\n');

  assert.match(output, /^ Async agents · background\n/, 'Install must apply the compact subagent widget patch');
  for (const n of [1, 2]) {
    assert.match(output, new RegExp(`demo-worker · model-${n} · 3 tool uses[^\n]*\n[^\n]*Worker task ${n} · running`));
  }
  assert.doesNotMatch(output, /workspace:|output:|for live detail/);
});
