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

mkdir -p "$AGENT_DIR/agents"
for profile in "$REPO_DIR"/config/agents/agy-*.md; do
  copy_if_missing_or_force "$profile" "$AGENT_DIR/agents/${profile##*/}"
done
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

if [[ ! -e "$AGENT_DIR/cpa.json" ]]; then
  if [[ -n "${CPA_BASE_URL:-}" && ( -n "${CPA_PRIMARY_API_KEY:-}" || -n "${CPA_API_KEY:-}" || -n "${CPA_OSS_API_KEY:-}" ) ]]; then
    node - "$AGENT_DIR/cpa.json" << 'EOF'
import { chmodSync, writeFileSync } from "node:fs";
const [outPath] = process.argv.slice(2);
const doc = {
	baseUrl: process.env.CPA_BASE_URL,
	keys: {
		...(process.env.CPA_PRIMARY_API_KEY || process.env.CPA_API_KEY
			? { primary: process.env.CPA_PRIMARY_API_KEY || process.env.CPA_API_KEY }
			: {}),
		...(process.env.CPA_OSS_API_KEY ? { oss: process.env.CPA_OSS_API_KEY } : {}),
	},
	allowAntigravityProxy: false,
	allowClaudeProxy: false,
	allowCodexProxy: false,
	pollTimeoutMs: 10000,
};
writeFileSync(outPath, `${JSON.stringify(doc, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
chmodSync(outPath, 0o600);
console.log(`Wrote ${outPath} (mode 0600)`);
EOF
  else
    echo "No $AGENT_DIR/cpa.json found. Copy $REPO_DIR/config/cpa.example.json to $AGENT_DIR/cpa.json or export CPA_BASE_URL, CPA_PRIMARY_API_KEY, and CPA_OSS_API_KEY."
  fi
fi

echo "Installing npm packages from config/settings.json..."
for pkg in \
  npm:pi-antigravity-thin-client \
  npm:pi-claude-bridge \
  npm:codex-plugin-pi \
  npm:pi-web-access \
  npm:pi-subagents \
  npm:@narumitw/pi-plan-mode \
  npm:pi-cached-compaction \
  npm:pi-ask-question-lite \
  npm:@leo-alvarenga/pi-todo-list; do
  PI_CODING_AGENT_DIR="$AGENT_DIR" pi install "$pkg" >/dev/null
  echo "  ready: $pkg"
done

echo "Checking optional git skill package (github.com/arulagrawal/pstack)..."
if GIT_TERMINAL_PROMPT=0 PI_CODING_AGENT_DIR="$AGENT_DIR" pi install git:github.com/arulagrawal/pstack >/dev/null 2>&1; then
  echo "  ready: git:github.com/arulagrawal/pstack"
else
  echo "  deferred: git:github.com/arulagrawal/pstack (not yet reachable; Pi will retry automatically on startup or /reload once published)"
fi

echo "Done. Run 'bash $REPO_DIR/scripts/verify.sh' to verify."
