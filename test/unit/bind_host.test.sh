#!/bin/bash
# #5 (docs/bugs/S5/SPEC.md): app ports are published on APP_BIND_HOST (default 127.0.0.1), never on all interfaces by
# default. An invalid APP_BIND_HOST stops deploy.sh / rollback.sh before any container is touched.
# Run: bash test/unit/bind_host.test.sh   (no Docker daemon: fake `docker` and `curl` on PATH record their calls)
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
FAIL=0
ok() { echo "ok   $1"; }
bad() { echo "FAIL $1"; [ -n "${2:-}" ] && echo "  $2"; FAIL=1; }
has() { case "$2" in *"$3"*) ok "$1";; *) bad "$1" "expected to contain: $3 | got: $2";; esac; }

# --- fakes: docker records every call; curl records update_state payloads and answers 200
mkdir -p "$TMP/bin"
cat > "$TMP/bin/docker" <<'EOF'
#!/bin/bash
echo "$*" >> "$FAKE_DOCKER_LOG"
case "$1" in inspect) [ "${FAKE_LIVE:-0}" = 1 ] && { echo true; exit 0; }; exit 1;; esac
exit 0
EOF
cat > "$TMP/bin/curl" <<'EOF'
#!/bin/bash
for a in "$@"; do case "$prev" in -d) echo "$a" >> "$FAKE_STATE_LOG";; esac; prev="$a"; done
echo 200
EOF
chmod +x "$TMP/bin/docker" "$TMP/bin/curl"
export FAKE_DOCKER_LOG="$TMP/docker.log" FAKE_STATE_LOG="$TMP/state.log"

# --- 1. build_run_opts: default, explicit values, invalid values
opts() { (cd "$ROOT/scripts" && DEPLOYMENT_ID=t && . ./common.sh && build_run_opts myapp 8080 3000 "" && echo "${RUN_OPTS[*]}") 2>"$TMP/err"; }

OUT="$(unset APP_BIND_HOST; opts)"
has "T1 default publishes on loopback" "$OUT" "-p 127.0.0.1:8080:3000 "

OUT="$(APP_BIND_HOST=0.0.0.0 opts)"; has "T2 APP_BIND_HOST=0.0.0.0 is honoured" "$OUT" "-p 0.0.0.0:8080:3000 "
OUT="$(APP_BIND_HOST=::1 opts)";     has "T2 IPv6 is bracketed" "$OUT" "-p [::1]:8080:3000 "
OUT="$(APP_BIND_HOST= opts)";        has "T2 empty means the default" "$OUT" "-p 127.0.0.1:8080:3000 "
OUT="$(APP_BIND_HOST=10.0.0.5 opts)"; has "T2 another IPv4 address" "$OUT" "-p 10.0.0.5:8080:3000 "

for v in localhost 1.2.3 999.1.1.1 '0.0.0.0;rm -rf x' '[::1]' '1.2.3.4 ' 'example.com' '1.2.3.4.5' ':' 'gggg::1' \
         127.0.0.01 010.0.0.1 ':::1' '1::2::3' '1:2:3:4:5:6:7:8:9' '12345::' '::::' '1:2:3:4:5:6:7' ':1' '1:' ':1:2:3:4:5:6:7:8' '1:2:3:4:5:6:7:8:' '1::2:3:4:5:6:7:8'; do
  OUT="$(APP_BIND_HOST="$v" opts)"; RC=$?
  ERR="$(cat "$TMP/err")"
  if [ "$RC" -ne 0 ] && [ -z "$OUT" ] && [[ "$ERR" == *"APP_BIND_HOST must be an IP address like 127.0.0.1"* ]]; then
    ok "T3 invalid APP_BIND_HOST '$v' is refused"
  else
    bad "T3 invalid APP_BIND_HOST '$v' is refused" "rc=$RC out=$OUT err=$ERR"
  fi
done

# --- 2. rollback.sh / deploy.sh with an invalid value: refused before any container is touched
cp -R "$ROOT/scripts" "$TMP/scripts"
printf '#!/bin/bash\nexit 0\n' > "$TMP/scripts/verify.sh"
mkdir -p "$TMP/repos/myapp"
echo "myapp:good" > "$TMP/repos/myapp/previous_image.txt"
echo "myapp" > "$TMP/repos/myapp/active_container.txt"
runit() { (cd "$TMP/scripts" && PATH="$TMP/bin:$PATH" REPOS_DIR="$TMP/repos" BACKEND_URL=http://backend.test SENTINEL_API_KEY=k "$@" >/dev/null 2>&1); }

: > "$FAKE_DOCKER_LOG"; : > "$FAKE_STATE_LOG"
APP_BIND_HOST=localhost runit bash ./rollback.sh myapp rb-1 http://localhost:8080/health 8080 3000; RC=$?
[ "$RC" -ne 0 ] && ok "T4 rollback.sh exits non-zero on an invalid APP_BIND_HOST" || bad "T4 rollback.sh exits non-zero on an invalid APP_BIND_HOST" "rc=$RC"
[ ! -s "$FAKE_DOCKER_LOG" ] && ok "T4 rollback.sh touches no container" || bad "T4 rollback.sh touches no container" "$(cat "$FAKE_DOCKER_LOG")"
has "T4 rollback.sh reports state FAILED" "$(cat "$FAKE_STATE_LOG")" '"state": "FAILED"'
has "T4 rollback.sh reports the reason" "$(cat "$FAKE_STATE_LOG")" '"failure_reason": "APP_BIND_HOST must be an IP address like 127.0.0.1"'

: > "$FAKE_DOCKER_LOG"; : > "$FAKE_STATE_LOG"
APP_BIND_HOST=localhost PROMOTE_IMAGE=myapp:new runit bash ./deploy.sh myapp dep-1 8080 3000 /health ""; RC=$?
[ "$RC" -ne 0 ] && ok "T5 deploy.sh exits non-zero on an invalid APP_BIND_HOST" || bad "T5 deploy.sh exits non-zero on an invalid APP_BIND_HOST" "rc=$RC"
[ ! -s "$FAKE_DOCKER_LOG" ] && ok "T5 deploy.sh touches no container" || bad "T5 deploy.sh touches no container" "$(cat "$FAKE_DOCKER_LOG")"
has "T5 deploy.sh reports state FAILED_AT_DEPLOY" "$(cat "$FAKE_STATE_LOG")" '"state": "FAILED_AT_DEPLOY"'
has "T5 deploy.sh reports the reason" "$(cat "$FAKE_STATE_LOG")" '"failure_reason": "APP_BIND_HOST must be an IP address like 127.0.0.1"'

# deploy.sh's other paths (preview, canary, Safe Rollout) must refuse at the same early point, before any container call
echo "server{} # sentinel-upstream-begin" > "$TMP/repos/myapp/nginx.conf"
echo "$TMP/repos/myapp/nginx.conf" > "$TMP/repos/myapp/nginx_conf.txt"
for path in "PREVIEW_SLUG=feat" "CANARY" "SAFE_ROLLOUT=1"; do
  : > "$FAKE_DOCKER_LOG"; : > "$FAKE_STATE_LOG"; rm -f "$TMP/repos/myapp/strategy.txt"
  case "$path" in
    CANARY) echo canary > "$TMP/repos/myapp/strategy.txt"; envs=(FAKE_LIVE=1) ;;
    SAFE_ROLLOUT=1) envs=(FAKE_LIVE=1 SAFE_ROLLOUT=1) ;;
    *) envs=("$path") ;;
  esac
  (export "${envs[@]}"; APP_BIND_HOST=127.0.0.01 PROMOTE_IMAGE=myapp:new runit bash ./deploy.sh myapp dep-2 8080 3000 /health ""); RC=$?
  [ "$RC" -ne 0 ] && [ ! -s "$FAKE_DOCKER_LOG" ] && ok "T5 $path: deploy.sh refuses before any container call" || bad "T5 $path: deploy.sh refuses before any container call" "rc=$RC docker: $(cat "$FAKE_DOCKER_LOG")"
  has "T5 $path: reports the reason" "$(cat "$FAKE_STATE_LOG")" '"failure_reason": "APP_BIND_HOST must be an IP address like 127.0.0.1"'
done
rm -f "$TMP/repos/myapp/strategy.txt" "$TMP/repos/myapp/nginx_conf.txt"

# --- 3. rollback.sh with the default: the real docker run publishes on loopback
: > "$FAKE_DOCKER_LOG"
(unset APP_BIND_HOST; runit bash ./rollback.sh myapp rb-2 http://localhost:8080/health 8080 3000)
has "T6 rollback.sh's docker run publishes on 127.0.0.1" "$(grep '^run ' "$FAKE_DOCKER_LOG" || true)" "-p 127.0.0.1:8080:3000 "

# --- 4. the Docker image keeps 0.0.0.0, and the setting is documented
grep -qE '^\s*APP_BIND_HOST=0\.0\.0\.0 ' "$ROOT/Dockerfile" && ok "T7 Dockerfile sets APP_BIND_HOST=0.0.0.0" || bad "T7 Dockerfile sets APP_BIND_HOST=0.0.0.0"
grep -q 'APP_BIND_HOST' "$ROOT/.env.example" && ok "T7 .env.example documents APP_BIND_HOST" || bad "T7 .env.example documents APP_BIND_HOST"

[ "$FAIL" = 0 ] && echo "all bind_host tests passed" || { echo "bind_host tests FAILED"; exit 1; }
