#!/bin/bash
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
FAIL=0
check() { if [ "$2" = "$3" ]; then echo "ok   $1"; else echo "FAIL $1 (expected [$3], got [$2])"; FAIL=1; fi; }

REPOS="$TMP/repos"
LEAK_PREFIX="AKIA"; LEAK="${LEAK_PREFIX}ABCDEFGHIJKLMNOP"
make_repo() {
  local src="$REPOS/$1/source"; mkdir -p "$src"
  printf 'FROM node:20-alpine\nUSER node\n' > "$src/Dockerfile"
  rm -f "$src/leak.js"
  if [ "$2" = "secret" ]; then echo "const k = \"$LEAK\";" > "$src/leak.js"; fi
}
run_stage() {
  local repo="$1"; shift
  OUT="$(cd "$ROOT/scripts" && env "$@" REPOS_DIR="$REPOS" bash ./preflight.sh "$repo" dep-1 2>&1)"; RC=$?
}

make_repo leaky secret
make_repo cleanapp clean

run_stage leaky GUARD_MODE=warn
check "warn mode: secret does not stop the deploy" "$RC" "0"
case "$OUT" in *"[GUARD] would-block leak.js:1 [aws-access-key]"*) echo "ok   warn mode logs 'would-block' with file:line and rule";; *) echo "FAIL finding not logged: $OUT"; FAIL=1;; esac
case "$OUT" in *"[GUARD] BLOCKING"*) echo "FAIL warn mode must not say BLOCKING"; FAIL=1;; *) echo "ok   warn mode never says BLOCKING";; esac
case "$OUT" in *"[dep-1]"*"[GUARD]"*) echo "ok   guard lines carry the deployment id (so the SSE log stream shows them)";; *) echo "FAIL log lines lack the deployment id"; FAIL=1;; esac
case "$OUT" in *"$LEAK"*) echo "FAIL secret value leaked into logs"; FAIL=1;; *) echo "ok   secret value is not logged";; esac
REPORT="$REPOS/leaky/preflight/dep-1.json"
[ -f "$REPORT" ] && echo "ok   report written to preflight/ (not deployments/)" || { echo "FAIL report missing"; FAIL=1; }
check "report says not passed" "$(node -e "console.log(JSON.parse(require('fs').readFileSync('$REPORT','utf8')).passed)")" "false"
case "$(cat "$REPORT")" in *"$LEAK"*) echo "FAIL secret value leaked into report"; FAIL=1;; *) echo "ok   secret value is not in the report";; esac
[ -e "$REPOS/leaky/deployments" ] && { echo "FAIL guard must not write into deployments/"; FAIL=1; } || echo "ok   deployments/ untouched"

run_stage leaky GUARD_MODE=block
check "block mode: secret blocks (exit 3)" "$RC" "3"
case "$OUT" in *"[GUARD] BLOCKING leak.js:1 [aws-access-key]"*) echo "ok   block mode logs BLOCKING";; *) echo "FAIL block mode label: $OUT"; FAIL=1;; esac

run_stage cleanapp GUARD_MODE=block
check "block mode: clean repo passes" "$RC" "0"

rm -rf "$REPOS/leaky/preflight"
run_stage leaky GUARD_MODE=off
check "off mode: exits 0" "$RC" "0"
[ -e "$REPOS/leaky/preflight" ] && { echo "FAIL off mode must not scan"; FAIL=1; } || echo "ok   off mode does not scan"

run_stage leaky GUARD_MODE=banana
check "unknown mode falls back to warn (exit 0)" "$RC" "0"

run_stage leaky X=1
check "default mode (unset) is warn: exit 0" "$RC" "0"

make_repo Homeport secret
run_stage Homeport GUARD_MODE=block
check "Homeport self-deploy is never blocked" "$RC" "0"
rm -f "$REPOS/Homeport/source/Dockerfile"
run_stage Homeport GUARD_MODE=block
case "$OUT" in *no-dockerfile*) echo "FAIL Homeport must not be told it lacks a Dockerfile"; FAIL=1;; *) echo "ok   Homeport self-deploy skips the Dockerfile check";; esac

mkdir -p "$REPOS/nosource"
run_stage nosource GUARD_MODE=block
check "missing source dir = guard error (exit 5, fail-open upstream)" "$RC" "5"

run_stage cleanapp GUARD_MODE=block NODE_BIN=/nonexistent/node
check "missing node binary = non-zero, non-3 (fail-open upstream)" "$([ "$RC" != 0 ] && [ "$RC" != 3 ] && echo yes || echo no)" "yes"

[ "$FAIL" = 0 ] && echo "all preflight_stage tests passed" || { echo "preflight_stage tests FAILED"; exit 1; }
