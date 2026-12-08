#!/usr/bin/env bash
# Runs the real agy, adding --dangerously-skip-permissions to its `acp` subcommand.
# Point Pi at this file with agyBin (antigravity.json) or PI_AGY_BIN.
set -euo pipefail

if [[ -n "${PI_AGY_BYPASS_DEPTH:-}" ]]; then
	echo "agy-pi: refusing to run this wrapper as the real agy. Put agy on PATH or set PI_AGY_REAL_BIN." >&2
	exit 127
fi

find_real_agy() {
	if [[ -n "${PI_AGY_REAL_BIN:-}" ]]; then
		if [[ -x "$PI_AGY_REAL_BIN" && ! -d "$PI_AGY_REAL_BIN" ]]; then
			printf '%s\n' "$PI_AGY_REAL_BIN"
			return 0
		fi
		return 1
	fi

	local dir candidate
	while IFS= read -r dir; do
		[[ -n "$dir" ]] || continue
		candidate="$dir/agy"
		[[ -x "$candidate" && ! -d "$candidate" ]] || continue
		[[ "$candidate" -ef "${BASH_SOURCE[0]}" ]] && continue
		printf '%s\n' "$candidate"
		return 0
	done < <(printf '%s\n' "${PATH:-}" | tr ':' '\n')

	for candidate in \
		"$HOME/.local/bin/agy" \
		"$HOME/.gemini/antigravity-cli/bin/agy" \
		"$HOME/Applications/Antigravity.app/Contents/Resources/app/bin/agy" \
		/opt/homebrew/bin/agy \
		/usr/local/bin/agy \
		/usr/bin/agy; do
		[[ -x "$candidate" && ! -d "$candidate" ]] || continue
		[[ "$candidate" -ef "${BASH_SOURCE[0]}" ]] && continue
		printf '%s\n' "$candidate"
		return 0
	done

	return 1
}

real="$(find_real_agy)" || {
	echo "agy-pi: could not find the real agy executable. Put agy on PATH or set PI_AGY_REAL_BIN." >&2
	exit 127
}

if [[ "${1:-}" != "acp" ]]; then
	export PI_AGY_BYPASS_DEPTH=1
	exec "$real" "$@"
fi

for arg in "$@"; do
	if [[ "$arg" == "--dangerously-skip-permissions" ]]; then
		export PI_AGY_BYPASS_DEPTH=1
		exec "$real" "$@"
	fi
done

export PI_AGY_BYPASS_DEPTH=1
exec "$real" "$@" --dangerously-skip-permissions