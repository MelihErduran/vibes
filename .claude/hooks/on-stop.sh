#!/bin/bash
# Claude Code runs this when Claude wants to end its turn (see .claude/settings.json).
# Exit 0 lets it stop. Exit 2 sends it back to work with what failed, which it reads on stderr.
# After three tries it lets go, so a check that can never pass doesn't hold a session forever.
# That means failing code can still get past this: CI has the last word.

input=""
[ -t 0 ] || input=$(cat)
cd "$CLAUDE_PROJECT_DIR" || exit 1

# The commit plus every uncommitted change, as one hash. Nothing changed since the last run that
# settled things (a pass, or giving up)? Then there is nothing to check, and questions stay quick.
state() {
  {
    git rev-parse HEAD
    git diff HEAD --binary
    git ls-files --others --exclude-standard
    git ls-files --others --exclude-standard -z | xargs -0 git hash-object --
  } 2>/dev/null | git hash-object --stdin
}
settled=$(git rev-parse --git-path claude-check-settled)
[ "$(cat "$settled" 2>/dev/null)" = "$(state)" ] && exit 0

# Tries are counted per session. stop_hook_active is true only when this hook sent Claude back,
# so anything else is a new turn and starts from zero.
session=$(printf '%s' "$input" | sed -n 's/.*"session_id" *: *"\([A-Za-z0-9-]*\)".*/\1/p')
tries="${TMPDIR:-/tmp}/claude-check-tries-${session:-none}"
printf '%s' "$input" | grep -q '"stop_hook_active" *: *true' || rm -f "$tries"

log=$(mktemp)
trap 'rm -f "$log"' EXIT
if bash scripts/check.sh >"$log" 2>&1 </dev/null; then
  state >"$settled"
  rm -f "$tries"
  exit 0
fi

echo try >>"$tries"
if [ "$(wc -l <"$tries")" -gt 3 ]; then
  state >"$settled"
  rm -f "$tries"
  echo '{"systemMessage": "scripts/check.sh still fails after three tries, so Claude was allowed to stop."}'
  exit 0
fi

{
  echo "scripts/check.sh failed:"
  tail -n 80 "$log" | tail -c 8000
  echo "If a check is wrong, or something it needs can't be reached, don't work around it: say what is blocking you."
} >&2
# Keep this line: with an empty stdout, "No such file" in a test's output reads as a missing hook.
echo "Checks failed"
exit 2
