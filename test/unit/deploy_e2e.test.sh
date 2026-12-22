#!/bin/bash
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
if ! docker info >/dev/null 2>&1; then echo "SKIP: no Docker daemon reachable"; exit 0; fi
if ! docker image inspect nginx:alpine >/dev/null 2>&1; then echo "SKIP: nginx:alpine not present locally (test never pulls images)"; exit 0; fi

TMP="$(mktemp -d)"
APP="sntle2e$$"; APP2="${APP}b"
FAIL=0
cleanup() {
  docker rm -f "$APP" "$APP-candidate" "$APP2" "$APP2-candidate" >/dev/null 2>&1
  docker images --format '{{.Repository}}:{{.Tag}}' | grep "^$APP" | while read -r i; do docker rmi "$i" >/dev/null 2>&1; done
  rm -rf "$TMP"
}
trap cleanup EXIT
ok()   { echo "ok   $1"; }
bad()  { echo "FAIL $1"; FAIL=1; }
check(){ if [ "$2" = "$3" ]; then ok "$1"; else bad "$1 (expected [$3], got [$2])"; fi; }

REPOS="$TMP/repos"; mkdir -p "$REPOS/$APP/builds" "$REPOS/$APP2/builds"
cd "$ROOT/scripts" && . ./common.sh
PORT="$(find_free_port)"; PORT2="$(find_free_port)"
[ -n "$PORT" ] && [ -n "$PORT2" ] || { echo "no free port"; exit 1; }

build_image() {
  local ctx="$TMP/ctx-$1"; mkdir -p "$ctx"; echo "$2" > "$ctx/health"
  if [ "$3" = "good" ]; then printf 'FROM nginx:alpine\nCOPY health /usr/share/nginx/html/health\n' > "$ctx/Dockerfile"
  else printf 'FROM nginx:alpine\nRUN echo "this is not valid nginx config" > /etc/nginx/conf.d/default.conf\n' > "$ctx/Dockerfile"; fi
  docker build -q -t "$1" "$ctx" >/dev/null
}
body() { curl -s --max-time 3 "http://localhost:$1/health" 2>/dev/null; }
wait_body() { local i; for i in $(seq 1 25); do [ "$(body "$1")" = "$2" ] && return 0; sleep 1; done; return 1; }
run_script() {
  ( cd "$ROOT/scripts" && "$@" >"$TMP/last.log" 2>&1 ); return $?
}
deploy() {
  local app="$1" id="$2" port="$3"; shift 3
  run_script env "$@" REPOS_DIR="$REPOS" VERIFY_MAX_ATTEMPTS=3 bash ./deploy.sh "$app" "$id" "$port" 80 /health "$REPOS/$app/.env.deployment"
}
set_build() { echo "$2" > "$REPOS/$1/builds/current_build.txt"; }

echo "SENTINEL_TEST_VAR=hello" > "$REPOS/$APP/.env.deployment"
build_image "$APP:d1" v1 good; build_image "$APP:d2" v2-broken bad; build_image "$APP:d3" v3 good

set_build "$APP" "$APP:d1"
deploy "$APP" dep-1 "$PORT" SAFE_ROLLOUT=0; check "S1 first deploy exits 0" "$?" "0"
wait_body "$PORT" v1 && ok "S1 v1 is serving" || bad "S1 v1 not serving"

set_build "$APP" "$APP:d2"
deploy "$APP" dep-2 "$PORT" SAFE_ROLLOUT=1; check "S2 broken candidate -> exit 20" "$?" "20"
[ "$(body "$PORT")" = "v1" ] && ok "S2 v1 still serving (never replaced)" || bad "S2 v1 was disturbed"
check "S2 no candidate container left" "$(docker ps -aq --filter "name=$APP-candidate" | wc -l | tr -d ' ')" "0"
check "S2 active image unchanged" "$(cat "$REPOS/$APP/active_image.txt")" "$APP:d1"
[ -f "$REPOS/$APP/previous_image.txt" ] && bad "S2 previous_image must not be written on rejection" || ok "S2 previous image untouched"

set_build "$APP" "$APP:d3"
deploy "$APP" dep-3 "$PORT" SAFE_ROLLOUT=1; check "S3 healthy candidate -> exit 0" "$?" "0"
wait_body "$PORT" v3 && ok "S3 v3 is serving after the switch" || bad "S3 v3 not serving"
check "S3 active image is d3" "$(cat "$REPOS/$APP/active_image.txt")" "$APP:d3"
check "S3 previous image is d1" "$(cat "$REPOS/$APP/previous_image.txt")" "$APP:d1"
check "S3 no candidate container left" "$(docker ps -aq --filter "name=$APP-candidate" | wc -l | tr -d ' ')" "0"

run_script env REPOS_DIR="$REPOS" VERIFY_MAX_ATTEMPTS=5 bash ./rollback.sh "$APP" rb-1 "http://localhost:$PORT/health" "$PORT" 80
check "S4 rollback exits 0" "$?" "0"
wait_body "$PORT" v1 && ok "S4 v1 is serving after rollback" || bad "S4 v1 not serving after rollback"
check "S4 rolled-back container keeps memory limit" "$(docker inspect -f '{{.HostConfig.Memory}}' "$APP")" "536870912"
check "S4 rolled-back container runs as uid 1000" "$(docker inspect -f '{{.Config.User}}' "$APP")" "1000:1000"
case "$(docker inspect -f '{{.Config.Env}}' "$APP")" in *SENTINEL_TEST_VAR=hello*) ok "S4 rolled-back container has its env file";; *) bad "S4 env file missing after rollback";; esac

set_build "$APP2" "$APP:d3"
deploy "$APP2" dep-5 "$PORT2" SAFE_ROLLOUT=1; check "S5 first deploy with SAFE_ROLLOUT=1 exits 0" "$?" "0"
wait_body "$PORT2" v3 && ok "S5 serving" || bad "S5 not serving"
case "$(cat "$TMP/last.log")" in *"Safe Rollout: starting candidate"*) bad "S5 must not use a candidate on a first deploy";; *) ok "S5 no candidate on first deploy";; esac

build_image "$APP:d4" v4 good
set_build "$APP" "$APP:d3"; deploy "$APP" dep-6a "$PORT" SAFE_ROLLOUT=0; wait_body "$PORT" v3 || bad "S6 setup: v3 not serving"
set_build "$APP" "$APP:d4"; deploy "$APP" dep-6b "$PORT" SAFE_ROLLOUT=0; wait_body "$PORT" v4 || bad "S6 setup: v4 not serving"
check "S6 previous image is d3 (so a rollback without a target would pick v3)" "$(cat "$REPOS/$APP/previous_image.txt")" "$APP:d3"
run_script env REPOS_DIR="$REPOS" VERIFY_MAX_ATTEMPTS=5 ROLLBACK_TARGET_IMAGE="$APP:d1" bash ./rollback.sh "$APP" rb-2 "http://localhost:$PORT/health" "$PORT" 80
check "S6 rollback to d1 exits 0" "$?" "0"
wait_body "$PORT" v1 && ok "S6 serving v1: the requested version, not the previous one" || bad "S6 did not restore the requested version"
check "S6 active image is d1" "$(cat "$REPOS/$APP/active_image.txt")" "$APP:d1"

set_build "$APP" "$APP:d4"; deploy "$APP" dep-7 "$PORT" SAFE_ROLLOUT=0; wait_body "$PORT" v4 || bad "S7 setup: v4 not serving"
run_script env REPOS_DIR="$REPOS" ROLLBACK_TARGET_IMAGE="$APP:gone" bash ./rollback.sh "$APP" rb-3 "http://localhost:$PORT/health" "$PORT" 80
check "S7 rollback to a missing image exits 1" "$?" "1"
[ "$(body "$PORT")" = "v4" ] && ok "S7 live app untouched after failed rollback" || bad "S7 live app was disturbed"
run_script env REPOS_DIR="$REPOS" ROLLBACK_TARGET_IMAGE='bad image;rm -rf /' bash ./rollback.sh "$APP" rb-4 "http://localhost:$PORT/health" "$PORT" 80
check "S7 malformed target image is refused" "$?" "1"
[ "$(body "$PORT")" = "v4" ] && ok "S7 live app untouched after refused target" || bad "S7 live app was disturbed by malformed target"

[ "$FAIL" = 0 ] && echo "all deploy_e2e tests passed" || { echo "deploy_e2e tests FAILED"; echo "--- last script log ---"; tail -25 "$TMP/last.log"; exit 1; }
