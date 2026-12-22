#!/bin/bash
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
FAIL=0
ok()   { echo "ok   $1"; }
bad()  { echo "FAIL $1"; FAIL=1; }
check(){ if [ "$2" = "$3" ]; then ok "$1"; else bad "$1 (expected [$3], got [$2])"; fi; }

REPOS="$TMP/repos"; mkdir -p "$REPOS/app" "$TMP/bin"
printf '#!/bin/bash\necho "$*" >> "$DOCKER_LOG"\ncase "$1" in inspect) exit 1;; esac\nexit 0\n' > "$TMP/bin/docker"
printf '#!/bin/bash\necho "curl $*" >> "$CURL_LOG"\necho 200\n' > "$TMP/bin/curl"
printf '#!/bin/bash\nexec /bin/sleep 0.1\n' > "$TMP/bin/sleep"
printf '#!/bin/bash\nshift\nexec "$@"\n' > "$TMP/bin/timeout"
chmod +x "$TMP/bin/"*
export DOCKER_LOG="$TMP/docker.log" CURL_LOG="$TMP/curl.log" STUB_LOG="$TMP/calls.log"

fresh_scripts() {
  rm -rf "$TMP/scripts"; cp -R "$ROOT/scripts" "$TMP/scripts"
  for s in clone_pull build deploy verify nginx-config provision-ssl deploy-sentinel preflight; do
    printf '#!/bin/bash\necho "%s $*" >> "$STUB_LOG"\nexit 0\n' "$s" > "$TMP/scripts/$s.sh"; chmod +x "$TMP/scripts/$s.sh"
  done
  : > "$STUB_LOG"; : > "$DOCKER_LOG"; : > "$CURL_LOG"
}
quarantine()   { echo '{"since":"now"}' > "$REPOS/app/quarantined.txt"; }
unquarantine() { rm -f "$REPOS/app/quarantined.txt"; }
RUN_ENV=(PATH="$TMP/bin:$PATH" REPOS_DIR="$REPOS" BACKEND_URL=http://127.0.0.1:9 SENTINEL_API_KEY=k)

fresh_scripts; quarantine
(cd "$TMP/scripts" && env "${RUN_ENV[@]}" bash ./pipeline.sh app dep-1 https://github.com/x/app abc 8080 3000 /health "" main >/dev/null 2>&1); RC=$?
check "pipeline refuses to deploy a quarantined app" "$RC" "1"
check "pipeline ran no stage for a quarantined app" "$(wc -l < "$STUB_LOG" | tr -d ' ')" "0"
fresh_scripts; unquarantine
(cd "$TMP/scripts" && env "${RUN_ENV[@]}" bash ./pipeline.sh app dep-1 https://github.com/x/app abc 8080 3000 /health "" main >/dev/null 2>&1); RC=$?
check "control: pipeline deploys an app that is not quarantined" "$RC" "0"

echo "app:good" > "$REPOS/app/previous_image.txt"; echo "app" > "$REPOS/app/active_container.txt"
fresh_scripts; quarantine
printf '#!/bin/bash\nexit 0\n' > "$TMP/scripts/verify.sh"
(cd "$TMP/scripts" && env "${RUN_ENV[@]}" bash ./rollback.sh app rb-1 http://localhost:8080/health 8080 3000 >/dev/null 2>&1); RC=$?
check "rollback refuses a quarantined app" "$RC" "1"
case "$(cat "$DOCKER_LOG")" in *" -f "*|run*|rm*) bad "rollback touched Docker for a quarantined app: $(cat "$DOCKER_LOG")";; *) ok "rollback made no Docker changes for a quarantined app";; esac
fresh_scripts; unquarantine; printf '#!/bin/bash\nexit 0\n' > "$TMP/scripts/verify.sh"
(cd "$TMP/scripts" && env "${RUN_ENV[@]}" bash ./rollback.sh app rb-1 http://localhost:8080/health 8080 3000 >/dev/null 2>&1); RC=$?
check "control: rollback works for an app that is not quarantined" "$RC" "0"
grep -q '^run ' "$DOCKER_LOG" && ok "control: rollback started a container" || bad "control: rollback did not run a container"

run_monitor() {
  fresh_scripts
  (cd "$TMP/scripts" && env "${RUN_ENV[@]}" bash ./monitor.sh app http://localhost:8080/health >/dev/null 2>&1) &
  local pid=$!
  if [ "${1:-}" = "expect-checks" ]; then
    for _ in $(seq 1 50); do [ -s "$CURL_LOG" ] && break; /bin/sleep 0.1; done
  else
    /bin/sleep 1.5
  fi
  pkill -P "$pid" 2>/dev/null; kill "$pid" 2>/dev/null; wait "$pid" 2>/dev/null
}
echo "app" > "$REPOS/app/active_container.txt"
quarantine; run_monitor expect-idle
check "monitor makes no health checks while the app is quarantined" "$(wc -l < "$CURL_LOG" | tr -d ' ')" "0"
unquarantine; run_monitor expect-checks
[ "$(wc -l < "$CURL_LOG" | tr -d ' ')" -gt 0 ] && ok "control: monitor health-checks an app that is not quarantined" || bad "control: monitor made no health checks"

mkdir -p "$REPOS/other"; echo 8081 > "$REPOS/other/host_port.txt"; echo 8080 > "$REPOS/app/host_port.txt"
fresh_scripts
printf '#!/bin/bash\necho "monitor-started $1" >> "$STUB_LOG"\n' > "$TMP/scripts/monitor.sh"; chmod +x "$TMP/scripts/monitor.sh"
rm -f "$REPOS"/*/.monitor.pid; quarantine
(cd "$TMP/scripts" && env "${RUN_ENV[@]}" bash ./start-monitors.sh >/dev/null 2>&1) &
SPID=$!
for _ in $(seq 1 50); do grep -q "monitor-started other" "$STUB_LOG" 2>/dev/null && break; /bin/sleep 0.1; done
/bin/sleep 0.5
pkill -P "$SPID" 2>/dev/null; kill "$SPID" 2>/dev/null; wait "$SPID" 2>/dev/null
grep -q "monitor-started other" "$STUB_LOG" && ok "supervisor starts a monitor for a normal app" || bad "supervisor did not start the normal app's monitor"
grep -q "monitor-started app" "$STUB_LOG" && bad "supervisor started a monitor for the quarantined app" || ok "supervisor does not start a monitor for the quarantined app"

[ "$FAIL" = 0 ] && echo "all quarantine_guards tests passed" || { echo "quarantine_guards tests FAILED"; exit 1; }
