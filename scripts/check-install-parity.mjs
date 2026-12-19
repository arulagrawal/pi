import { existsSync, lstatSync, readFileSync, readdirSync, readlinkSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

const [lockPath, source, npmModules, nixRoot] = process.argv.slice(2);
if (!nixRoot) throw new Error('Usage: check-install-parity.mjs <lockfile> <runtime-source> <npm-node_modules> <nix-output>');

const readJson = path => JSON.parse(readFileSync(path, 'utf8'));
const lock = readJson(lockPath).packages;
const nixModules = join(nixRoot, 'node_modules');
const errors = [];
let fileCount = 0;
let packageCount = 0;

function files(root, skip = () => false, dir = '') {
  return readdirSync(join(root, dir), { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name);
    if (skip(path, entry.name)) return [];
    return entry.isDirectory() ? files(root, skip, path) : [path];
  });
}

function executable(stat) {
  return (stat.mode & 0o111) !== 0;
}

function portableShebang(content) {
  if (content[0] !== 35 || content[1] !== 33) return content;
  const end = content.indexOf(10);
  if (end === -1) return content;
  const line = content.subarray(0, end).toString();
  const portable = line.replace(/^#!\/nix\/store\/[a-z0-9]{32}-[^/]+\/bin\/(node|bash)(?=\s|$)/, '#!/usr/bin/env $1');
  return portable === line ? content : Buffer.concat([Buffer.from(portable), content.subarray(end)]);
}

function compareFile(left, right, label, elfFixup = false) {
  const a = lstatSync(left);
  const b = lstatSync(right);
  fileCount++;
  if (a.isSymbolicLink() && b.isSymbolicLink()) {
    if (readlinkSync(left) !== readlinkSync(right)) errors.push(`${label}: different link targets`);
    return;
  }
  if (!a.isFile() || !b.isFile() || executable(a) !== executable(b)) {
    errors.push(`${label}: different file kind or executable bit`);
    return;
  }
  const x = readFileSync(left);
  const y = readFileSync(right);
  if (elfFixup && [x, y].every(data => data.subarray(0, 4).equals(Buffer.from('\x7fELF')))) return;
  if (!x.equals(y) && !portableShebang(x).equals(portableShebang(y))) errors.push(`${label}: different contents`);
}

function compareTree(left, right, label, { skip, pruned = () => false, map = path => path, generated, elfFixup } = {}) {
  if (!existsSync(left) || !existsSync(right)) {
    errors.push(`${label}: missing from ${existsSync(left) ? 'Nix' : 'reference'}`);
    return;
  }
  const expected = new Set();
  const actual = new Set(files(right, skip));
  for (const path of files(left, skip)) {
    if (pruned(path)) continue;
    const target = map(path);
    expected.add(target);
    if (!actual.has(target)) errors.push(`${label}/${path}: missing from Nix`);
    else compareFile(join(left, path), join(right, target), `${label}/${path}`, elfFixup?.(path));
  }
  for (const path of actual) if (!expected.has(path) && path !== generated) errors.push(`${label}/${path}: unexpected in Nix`);
}

const manifest = readJson(join(source, 'package.json'));
const testFile = path => /\.test\.(ts|mjs)$/.test(path);
compareFile(join(source, 'package.json'), join(nixRoot, 'package.json'), 'package.json');
for (const dir of manifest.files) {
  compareTree(join(source, dir), join(nixRoot, dir), dir, {
    skip: testFile,
    ...(dir === 'bin' ? { map: path => path === 'pi' ? '.pi-wrapped' : path, generated: 'pi' } : {}),
  });
}

const nativeOS = process.platform;
const nativeArch = `${nativeOS}-${process.arch}`;
const moduleDirs = new Set(['.']);
const devPackages = [];
for (const [location, spec] of Object.entries(lock)) {
  if (!location) continue;
  const pkg = relative('node_modules', location);
  if (spec.dev) {
    devPackages.push(pkg);
    continue;
  }
  const nesting = pkg.lastIndexOf('/node_modules/');
  if (nesting !== -1) moduleDirs.add(pkg.slice(0, nesting + '/node_modules'.length));
  const left = resolve(npmModules, pkg);
  const right = resolve(nixModules, pkg);
  if (spec.optional && !existsSync(left) && !existsSync(right)) continue;
  packageCount++;
  compareTree(left, right, location, {
    skip: (_path, name) => name === 'node_modules',
    pruned: path => {
      if (pkg !== '@earendil-works/pi-tui') return false;
      const [native, os, prebuilds, arch] = path.split('/');
      return native === 'native' && ['linux', 'darwin', 'win32'].includes(os) &&
        (os !== nativeOS || (prebuilds === 'prebuilds' && arch !== nativeArch));
    },
    elfFixup: path => nativeOS === 'linux' && (
      (pkg === '@earendil-works/pi-tui' && path === `native/linux/prebuilds/${nativeArch}/linux-platform-x11.node`) ||
      (pkg === `@anthropic-ai/claude-agent-sdk-${nativeArch}` && path === 'claude')
    ),
  });
}

function binLinks(modules, dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter(name => {
    const path = join(dir, name);
    if (!lstatSync(path).isSymbolicLink()) return true;
    const target = relative(modules, resolve(dir, readlinkSync(path)));
    return !devPackages.some(pkg => target === pkg || target.startsWith(`${pkg}/`));
  });
}

for (const dir of moduleDirs) {
  const left = join(npmModules, dir, '.bin');
  const right = join(nixModules, dir, '.bin');
  const actual = new Set(binLinks(nixModules, right));
  for (const name of binLinks(npmModules, left)) {
    const label = join('node_modules', dir, '.bin', name);
    if (!actual.delete(name)) errors.push(`${label}: missing from Nix`);
    else compareFile(join(left, name), join(right, name), label);
  }
  for (const name of actual) errors.push(`${join('node_modules', dir, '.bin', name)}: unexpected in Nix`);
}

if (errors.length) {
  for (const error of errors.slice(0, 30)) console.error(error);
  throw new Error(`npm/Nix install parity failed: ${errors.length} differences`);
}
console.log(`npm/Nix install parity passed: ${packageCount} runtime packages, ${fileCount} files`);
