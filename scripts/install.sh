#!/usr/bin/env bash
set -euo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
AGENT_DIR="${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}"
BIN_DIR="${HOME}/.local/bin"
FORCE=0
AGY_BYPASS=1

for arg in "$@"; do
  case "$arg" in
    --force) FORCE=1 ;;
    --no-agy-bypass) AGY_BYPASS=0 ;;
    *)
      echo "Unknown option: $arg" >&2
      echo "Usage: $0 [--force] [--no-agy-bypass]" >&2
      exit 2
      ;;
  esac
done

ensure_pi() {
  if command -v pi >/dev/null 2>&1; then
    echo "pi found: $(command -v pi) ($(pi --version))"
    return
  fi

  if ! command -v npm >/dev/null 2>&1; then
    echo "Error: npm is required to install @earendil-works/pi-coding-agent." >&2
    exit 1
  fi

  echo "Installing @earendil-works/pi-coding-agent into $HOME/.local..."
  mkdir -p "$HOME/.local/bin"
  npm install -g --prefix "$HOME/.local" @earendil-works/pi-coding-agent
  export PATH="$HOME/.local/bin:$PATH"
  echo "pi installed: $(command -v pi) ($(pi --version))"
}

copy_if_missing_or_force() {
  local src="$1"
  local dst="$2"
  if [[ "$FORCE" -eq 1 || ! -e "$dst" ]]; then
    cp "$src" "$dst"
    echo "Wrote $dst"
  else
    echo "Kept existing $dst (use --force to overwrite)"
  fi
}

patch_pi_runtime() {
  local pi_bin pi_real pkg_dir
  pi_bin="$(command -v pi || true)"
  [[ -n "$pi_bin" ]] || return 0
  pi_real="$(realpath "$pi_bin")"
  pkg_dir="$(cd "$(dirname "$pi_real")/../.." && pwd)"
  if [[ -d "$pkg_dir/dist/bundle/chunks" && -w "$pkg_dir/dist/bundle/chunks" ]]; then
    node "$REPO_DIR/scripts/patch-runtime.mjs" "$pkg_dir"
  fi
}

ensure_pi
patch_pi_runtime
mkdir -p "$AGENT_DIR"

node - "$REPO_DIR/config/settings.json" "$AGENT_DIR/settings.json" "$REPO_DIR" "$FORCE" << 'EOF'
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const [templatePath, targetPath, repoDir, forceFlag] = process.argv.slice(2);
const template = JSON.parse(readFileSync(templatePath, "utf8"));
const existing = existsSync(targetPath) ? JSON.parse(readFileSync(targetPath, "utf8")) : {};

const templatePackages = [repoDir, ...(Array.isArray(template.packages) ? template.packages : [])];
const existingPackages = Array.isArray(existing.packages) ? existing.packages : [];

const seen = new Set();
const mergedPackages = [];
for (const entry of [...templatePackages, ...existingPackages]) {
	const key = typeof entry === "string" ? entry : JSON.stringify(entry);
	if (seen.has(key)) continue;
	seen.add(key);
	mergedPackages.push(entry);
}

const templateSkills = Array.isArray(template.skills) ? template.skills : [];
const existingSkills = Array.isArray(existing.skills) ? existing.skills : [];
const mergedSkills = [...new Set([...templateSkills, ...existingSkills])];

const merged =
	forceFlag === "1"
		? { ...existing, ...template, skills: mergedSkills, packages: mergedPackages }
		: { ...template, ...existing, skills: mergedSkills, packages: mergedPackages };

writeFileSync(targetPath, `${JSON.stringify(merged, null, 2)}\n`, "utf8");
console.log(`Updated ${targetPath}`);
EOF

mkdir -p "$AGENT_DIR/agents" "$BIN_DIR"
ln -sfn "$REPO_DIR/scripts/agy-review.mjs" "$BIN_DIR/pi-agy-review"
if ! command -v pi-agy-review >/dev/null 2>&1; then
  echo "Add $BIN_DIR to PATH before starting Pi so agy review profiles can find pi-agy-review."
fi

for profile in "$REPO_DIR"/config/agents/*.md; do
  [[ -f "$profile" ]] || continue
  copy_if_missing_or_force "$profile" "$AGENT_DIR/agents/${profile##*/}"
done

node - "$REPO_DIR/config/agents" "$AGENT_DIR/agents" <<'EOF'
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [templates, installed] = process.argv.slice(2);
for (const name of readdirSync(templates).filter((file) => /^agy-.*\.md$/.test(file))) {
  const template = readFileSync(join(templates, name), "utf8");
  const runner = template.match(/^  command: pi-agy-review\n  args: \["(gemini-4-(?:hydrogen|neon)-(?:low|medium|high))"\]$/m);
  if (!runner) continue;
  const oldRunner = `  command: sh\n  args: ["-c", 'exec agy --dangerously-skip-permissions --sandbox --mode plan --model ${runner[1]} --print "$(cat)"']`;
  const path = join(installed, name);
  const current = readFileSync(path, "utf8");
  const end = current.indexOf("\n---\n");
  if (!current.startsWith("---\n") || end < 0 || !current.slice(0, end).includes(oldRunner)) continue;
  writeFileSync(path, current.slice(0, end).replace(oldRunner, runner[0]) + current.slice(end));
  console.log(`Updated agy runner in ${path}`);
}
EOF
copy_if_missing_or_force "$REPO_DIR/config/AGENTS.md" "$AGENT_DIR/AGENTS.md"
copy_if_missing_or_force "$REPO_DIR/config/keybindings.json" "$AGENT_DIR/keybindings.json"
copy_if_missing_or_force "$REPO_DIR/config/antigravity.json" "$AGENT_DIR/antigravity.json"

install_agy_bypass() {
  node "$REPO_DIR/scripts/agy-install-bypass.mjs" --agent-dir "$AGENT_DIR" --bin-dir "$BIN_DIR"
  echo "  ready: $BIN_DIR/agy-pi (agy acp runs with --dangerously-skip-permissions)"
}

if [[ "$AGY_BYPASS" -eq 1 ]]; then
  install_agy_bypass
else
  echo "Skipped the agy auto-approve wrapper (--no-agy-bypass)."
fi

echo "Installing packages from config/settings.json..."
packages=$(node -e 'for (const entry of require(process.argv[1]).packages) console.log(typeof entry === "string" ? entry : entry.source)' "$REPO_DIR/config/settings.json")
while IFS= read -r pkg; do
  [[ -n "$pkg" ]] || continue
  if [[ "$pkg" == git:github.com/arulagrawal/pstack ]]; then
    if ! GIT_TERMINAL_PROMPT=0 PI_CODING_AGENT_DIR="$AGENT_DIR" pi install "$pkg" >/dev/null 2>&1; then
      echo "  deferred: $pkg (Pi will retry on startup or /reload)"
      continue
    fi
  else
    PI_CODING_AGENT_DIR="$AGENT_DIR" pi install "$pkg" >/dev/null
  fi
  echo "  ready: $pkg"
done <<< "$packages"

echo "Done. Run 'bash $REPO_DIR/scripts/verify.sh' to verify."
