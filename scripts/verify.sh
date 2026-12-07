#!/usr/bin/env bash
set -euo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
LIVE=0

for arg in "$@"; do
  case "$arg" in
    --live) LIVE=1 ;;
    *)
      echo "Unknown option: $arg" >&2
      echo "Usage: $0 [--live]" >&2
      exit 2
      ;;
  esac
done

echo "[1/4] Running unit tests..."
node --test "$REPO_DIR"/test/*.test.ts

echo "[2/4] Checking Pi installation and packages..."
pi --version
pi list

echo "[3/4] Checking discovered models..."
MODELS_OUT="$(GIT_TERMINAL_PROMPT=0 pi --list-models 2>&1)"
echo "$MODELS_OUT" | head -n 45

for expected in antigravity claude-bridge cpa-deepseek cpa-zlm; do
  if ! grep -q "^$expected " <<< "$MODELS_OUT"; then
    echo "Warning: provider '$expected' not present in pi --list-models output." >&2
  fi
done

if grep -qE "^cpa-(claude|codex) |^cpa-.*gemini-" <<< "$MODELS_OUT"; then
  echo "FAIL: Subscription provider (Claude, Codex, or Gemini) leaked into CPA proxy!" >&2
  exit 1
fi
echo "Confirmed: no Antigravity, Claude, or Codex models routed through CPA proxy providers."

if [[ "$LIVE" -eq 1 ]]; then
  echo "[4/4] Running live tool-call smoke tests..."
  for spec in \
    "claude-bridge/claude-haiku-4-5" \
    "cpa-deepseek/deepseek-v4.1-flash" \
    "cpa-zlm/glm-5.3"; do
    echo "  testing $spec..."
    out="$(GIT_TERMINAL_PROMPT=0 timeout 60 pi --no-session --model "$spec" --thinking low \
      -p "Use the read tool to read $REPO_DIR/package.json and reply with ONLY the exact value of the name field." 2>&1)"
    if [[ "$out" != *"arul-pi-config"* ]]; then
      echo "FAIL on $spec: got '$out'" >&2
      exit 1
    fi
    echo "  PASS $spec"
  done
else
  echo "[4/4] Skipping live provider calls (pass --live to test tool calls)."
fi
