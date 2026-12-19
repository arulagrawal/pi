import { join } from 'node:path';
import { patchAgentWidget } from './agent-widget.mjs';
import { patchRuntime } from './runtime.ts';

const modules = process.argv[2];
if (!modules) throw new Error('Usage: node patches/install.mjs <node_modules dir>');

const patched = [
  ...patchRuntime(join(modules, '@earendil-works/pi-coding-agent')),
  ...patchAgentWidget(join(modules, 'pi-subagents/bundle')),
];
if (!patched.length) console.log('already patched');
for (const path of patched) console.log(`patched ${path}`);
