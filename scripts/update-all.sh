#!/usr/bin/env bash
set -euo pipefail

case "${1:-}" in
  --help|-h) echo "Usage: $0 [--local-pi]"; exit 0 ;;
  ''|--local-pi) [[ $# -le 1 ]] || { echo "Usage: $0 [--local-pi]" >&2; exit 2; } ;;
  *) echo "Usage: $0 [--local-pi]" >&2; exit 2 ;;
esac

for tool in node npm nix git; do
  command -v "$tool" >/dev/null || { echo "$tool is required" >&2; exit 1; }
done
if [[ "${1:-}" == --local-pi ]]; then
  command -v pi >/dev/null || { echo "pi is required for --local-pi" >&2; exit 1; }
fi

cd "$(dirname "${BASH_SOURCE[0]}")/.."
rev="$(git ls-remote --exit-code https://github.com/arulagrawal/pi-cpa.git refs/heads/main | awk '{print $1}')"
[[ "$rev" =~ ^[0-9a-f]{40}$ ]] || { echo "Invalid pi-cpa revision" >&2; exit 1; }

node --input-type=module - "$rev" <<'NODE'
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';

const readManifest = () => JSON.parse(readFileSync('nix/package.json', 'utf8'));
const specs = Object.keys(readManifest().dependencies).map(name => `${name}@latest`);
execFileSync('npm', [
  'install', '--prefix', 'nix', '--save-exact', '--package-lock-only',
  '--ignore-scripts', '--no-audit', '--no-fund', ...specs,
], { stdio: 'inherit' });

const version = readManifest().dependencies['@earendil-works/pi-coding-agent'];
const flakePath = 'flake.nix';
let flake = readFileSync(flakePath, 'utf8');
for (const [pattern, value] of [
  [/(piCpa = builtins\.fetchGit \{[^}]*?\brev = ")[a-f0-9]{40}(";)/, process.argv[2]],
  [/(pname = "arul-pi-runtime";\s*version = ")[^"]+(";)/, version],
  [/(pname = "pi";\s*version = ")[^"]+(";)/, version],
]) {
  if (!pattern.test(flake)) throw new Error(`Missing flake pin: ${pattern}`);
  flake = flake.replace(pattern, (_, before, after) => before + value + after);
}
writeFileSync(flakePath, flake);
NODE

nix flake update

# Build only the npm cache so an unrelated fixed-output derivation cannot supply the hash.
if ! log="$(nix build --no-link .#runtime.npmDeps 2>&1)"; then
  printf '%s\n' "$log" >&2
  hash="$(printf '%s\n' "$log" | awk '
    /hash mismatch in fixed-output derivation/ { npmCache = /arul-pi-runtime-.*-npm-deps\.drv/ }
    npmCache && /^[[:space:]]*got:[[:space:]]+sha256-/ { print $2; npmCache = 0 }
  ')"
  [[ "$hash" =~ ^sha256-[A-Za-z0-9+/]{43}=$ ]] || exit 1
  node --input-type=module - "$hash" <<'NODE'
import { readFileSync, writeFileSync } from 'node:fs';
const path = 'flake.nix';
const flake = readFileSync(path, 'utf8');
const pattern = /(npmDepsHash = ")[^"]+(";)/;
if (!pattern.test(flake)) throw new Error('Missing npmDepsHash in flake.nix');
writeFileSync(path, flake.replace(pattern, (_, before, after) => before + process.argv[2] + after));
NODE
fi

nix build --no-link -L .#default
nix flake check -L
nix run .# -- --version

if [[ "${1:-}" == --local-pi ]]; then
  pi update --all --no-approve
fi

printf '%s\n' 'Review the updated pins with: git diff -- flake.nix flake.lock nix/package.json nix/package-lock.json'
