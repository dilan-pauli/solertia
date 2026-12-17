#!/usr/bin/env bash
# The single definition of green. Agents, the commit hook and CI all call this.
#
#   scripts/verify.sh         fast tier (default): run after every step. Budget: under 5 min.
#   scripts/verify.sh full    everything CI runs. Locally only to reproduce a CI failure or for a harness change.
#
# Each step logs to $VERIFY_LOG_DIR/<tier>/<step>.log (default /tmp/verify); only failures are printed.
# A breached time budget is a harness bug: fix the tier, don't skip steps.
set -uo pipefail

TIER="${1:-fast}"
ROOT="$(git rev-parse --show-toplevel)"
LOG_DIR="${VERIFY_LOG_DIR:-/tmp/verify}/$(basename "$ROOT")/$TIER"
mkdir -p "$LOG_DIR"
cd "$ROOT" || exit 1

failed=()
started=$(date +%s)

# run <name> <command...>: logs to $LOG_DIR/<name>.log, prints PASS or FAIL with the log's tail.
run() {
  local name="$1"; shift
  local log="$LOG_DIR/$name.log" t0
  t0=$(date +%s)
  if "$@" >"$log" 2>&1; then
    printf 'PASS  %-12s %4ss  %s\n' "$name" "$(( $(date +%s) - t0 ))" "$log"
  else
    printf 'FAIL  %-12s %4ss  %s\n' "$name" "$(( $(date +%s) - t0 ))" "$log"
    tail -n 30 "$log" | sed 's/^/      /'
    failed+=("$name")
  fi
}

case "$TIER" in
  fast)
    run lint       __LINT__
    run typecheck  __TYPECHECK__
    run unit       __UNIT__
    ;;
  full)
    run lint       __LINT__
    run typecheck  __TYPECHECK__
    run unit       __UNIT__
    run acceptance __ACCEPTANCE__
    ;;
  *)
    echo "usage: scripts/verify.sh [fast|full]" >&2
    exit 64
    ;;
esac

elapsed=$(( $(date +%s) - started ))
if (( ${#failed[@]} )); then
  echo "VERIFY ($TIER): RED in ${elapsed}s, failed: ${failed[*]}"
  exit 1
fi
echo "VERIFY ($TIER): GREEN in ${elapsed}s"
