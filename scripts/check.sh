#!/usr/bin/env bash
# What has to pass before a change is done: typecheck, lint and tests, side by side (about ten
# seconds). `npm run check`, CI and Claude Code's Stop hook (.claude/hooks/on-stop.sh) all run
# this. The smoke and live checks are left out: they need a screen, the network or Spotify.
cd "$(dirname "$0")/.." || exit 1

# Install only when it is needed: a fresh clone, or a lockfile that changed since.
if [ ! node_modules/.package-lock.json -nt package-lock.json ]; then
  npm ci || { echo "Failed: npm ci" >&2; exit 1; }
fi

logs=$(mktemp -d)
trap 'rm -rf "$logs"' EXIT
run() {
  local name=$1
  shift
  "$@" >"$logs/$name.log" 2>&1 || touch "$logs/$name.failed"
}

run typecheck npm run --silent typecheck &
run lint npm run --silent lint &
run test npm run --silent test &
wait

failed=()
for name in typecheck lint test; do
  [ -e "$logs/$name.failed" ] || continue
  failed+=("$name")
  printf '\n=== %s ===\n' "$name"
  cat "$logs/$name.log"
done
if [ ${#failed[@]} -gt 0 ]; then
  printf '\nFailed: %s\n' "${failed[*]}" >&2
  exit 1
fi
echo "All checks passed: typecheck, lint, test."
