#!/bin/bash
set -euo pipefail


PASS=0
FAIL=0
SCRIPT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
DEPLOY_SCRIPT="$SCRIPT_DIR/scripts/deploy.sh"
RUN_OPTS_SCRIPT="$SCRIPT_DIR/scripts/common.sh"

assert() {
  local name="$1" cond="$2"
  if eval "$cond"; then
    echo "  PASS: $name"
    PASS=$((PASS + 1))
  else
    echo "  FAIL: $name"
    FAIL=$((FAIL + 1))
  fi
}

echo ""
echo "=== QA Smoke Test: Non-Root Container Support ==="
echo ""

assert "deploy.sh exists" "[ -f '$DEPLOY_SCRIPT' ]"

assert "tmpfs /var/cache/nginx:uid=1000" \
  "grep -q '/var/cache/nginx:uid=1000' '$RUN_OPTS_SCRIPT'"

assert "tmpfs /var/run:uid=1000" \
  "grep -q '/var/run:uid=1000' '$RUN_OPTS_SCRIPT'"

assert "tmpfs /tmp:uid=1000" \
  "grep -q '/tmp:uid=1000' '$RUN_OPTS_SCRIPT'"

assert "--user=1000:1000 present" \
  "grep -q -- '--user=1000:1000' '$RUN_OPTS_SCRIPT'"

assert "no-new-privileges present" \
  "grep -q 'no-new-privileges:true' '$RUN_OPTS_SCRIPT'"

assert "cap-drop=ALL present" \
  "grep -q 'cap-drop=ALL' '$RUN_OPTS_SCRIPT'"

assert "cap-add=NET_BIND_SERVICE present" \
  "grep -q 'NET_BIND_SERVICE' '$RUN_OPTS_SCRIPT'"

assert "memory limit present" \
  "grep -q -- '--memory=.512m.' '$RUN_OPTS_SCRIPT'"

assert "CPU limit present" \
  "grep -q -- '--cpus=.1.0.' '$RUN_OPTS_SCRIPT'"

assert "ENV_FILE readable check added" \
  "grep -q 'ENV_FILE.*-r' '$DEPLOY_SCRIPT'"

assert "active_container_file write protected" \
  "grep -q 'update_state.*active_container_file' '$DEPLOY_SCRIPT'"

ROLLBACK_SCRIPT="$SCRIPT_DIR/scripts/rollback.sh"
assert "rollback.sh has update_state for missing image" \
  "grep -q 'No previous image' '$ROLLBACK_SCRIPT'"
assert "rollback.sh checks ACTIVE_CONTAINER_FILE exists" \
  "grep -q 'No active container file' '$ROLLBACK_SCRIPT'"
assert "rollback.sh uses docker rm -f" \
  "grep -q 'docker rm -f' '$ROLLBACK_SCRIPT'"
assert "rollback.sh calls update_state on docker run failure" \
  "grep -q 'update_state.*docker run' '$ROLLBACK_SCRIPT'"

COMMON_SCRIPT="$SCRIPT_DIR/scripts/common.sh"
assert "common.sh uses _build_json helper" \
  "grep -q '_build_json' '$COMMON_SCRIPT'"
assert "common.sh prefers jq for JSON" \
  "grep -q 'command -v jq' '$COMMON_SCRIPT'"
assert "common.sh falls back to python3 for JSON" \
  "grep -q 'command -v python3' '$COMMON_SCRIPT'"

echo ""
echo "=== Results: $PASS passed, $FAIL failed ==="
exit $((FAIL > 0 ? 1 : 0))
