#!/bin/bash
# Run: bash test/unit/canary_scripts.test.sh
# The shell side of canary: scripts/nginx-config.sh writes the upstream block Sentinel rewrites later, and
# scripts/deploy.sh starts the canary instead of replacing the stable version. Docker, curl, nginx and verify.sh are
# replaced by fakes that log their calls, so this needs no Docker and no nginx.
set -uo pipefail
unset APP_BIND_HOST   # the canary is published on the default bind address, 127.0.0.1 (#5)
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
FAIL=0
ok()   { echo "ok   $1"; }
bad()  { echo "FAIL $1"; FAIL=1; }
check() { if [ "$2" = "$3" ]; then ok "$1"; else bad "$1 (expected [$3], got [$2])"; fi; }
contains() { if grep -q -- "$2" "$3" 2>/dev/null; then ok "$1"; else bad "$1 (no '$2' in $3)"; fi; }
lacks() { if grep -q -- "$2" "$3" 2>/dev/null; then bad "$1 (found '$2' in $3)"; else ok "$1"; fi; }

mkdir -p "$TMP/bin" "$TMP/repos/app" "$TMP/nginx/available" "$TMP/nginx/enabled"

# ---- fakes -----------------------------------------------------------------------------------------------------
cat > "$TMP/bin/docker" <<'EOF'
#!/bin/bash
echo "$*" >> "$STUB_DOCKER_LOG"
if [ "$1" = "inspect" ] && [ "${2:-}" = "-f" ]; then echo "${STUB_INSPECT:-true}"; fi
exit 0
EOF
cat > "$TMP/bin/curl" <<'EOF'
#!/bin/bash
echo "$*" >> "$STUB_CURL_LOG"
case "$*" in *'%{http_code}'*) echo "${STUB_BEGIN_HTTP:-201}";; esac
exit 0
EOF
printf '#!/bin/bash\nexit 0\n' > "$TMP/bin/nginx"
printf '#!/bin/bash\nexit 0\n' > "$TMP/bin/systemctl"
chmod +x "$TMP/bin/"*

# a private copy of the scripts: nginx paths point into $TMP, verify.sh is a stub
rm -rf "$TMP/scripts"; cp -R "$ROOT/scripts" "$TMP/scripts"
sed -i.bak -e "s#/etc/nginx/sites-available#$TMP/nginx/available#g" -e "s#/etc/nginx/sites-enabled#$TMP/nginx/enabled#g" "$TMP/scripts/nginx-config.sh"
printf '#!/bin/bash\nexit "${STUB_VERIFY_RC:-0}"\n' > "$TMP/scripts/verify.sh"; chmod +x "$TMP/scripts/verify.sh"

env_run() { # env_run <script> args... (extra env via EXTRA_ENV)
  ( cd "$TMP/scripts" && env PATH="$TMP/bin:$PATH" REPOS_DIR="$TMP/repos" BACKEND_URL=http://127.0.0.1:9 SENTINEL_API_KEY=k \
      DEPLOYMENT_ID=dep-1 STUB_DOCKER_LOG="$TMP/docker.log" STUB_CURL_LOG="$TMP/curl.log" $EXTRA_ENV bash "$@" >"$TMP/out.log" 2>&1 )
  RC=$?
}

# ============================== nginx-config.sh ==============================================================
EXTRA_ENV="BASE_DOMAIN=example.com"
env_run ./nginx-config.sh app 8080 ""
check "nginx-config: exits 0" "$RC" "0"
CONF="$TMP/nginx/available/sentinel-app-example-com.conf"
contains "nginx-config: upstream begin marker" "# sentinel-upstream-begin" "$CONF"
contains "nginx-config: upstream end marker" "# sentinel-upstream-end" "$CONF"
contains "nginx-config: upstream points at the app port" "server 127.0.0.1:8080;" "$CONF"
contains "nginx-config: proxy_pass uses the upstream" "proxy_pass http://sentinel_app_example_com;" "$CONF"
lacks "nginx-config: no direct proxy_pass to the port any more" "proxy_pass http://localhost" "$CONF"
check "nginx-config: remembers the config path for canary" "$(cat "$TMP/repos/app/nginx_conf.txt" 2>/dev/null)" "$CONF"

# a preview (explicit domain) must NOT overwrite the main app's remembered config
env_run ./nginx-config.sh app 8081 "feat--app.example.com"
check "nginx-config: preview exits 0" "$RC" "0"
check "nginx-config: a preview leaves nginx_conf.txt alone" "$(cat "$TMP/repos/app/nginx_conf.txt")" "$CONF"
contains "nginx-config: the preview has its own upstream name" "upstream sentinel_feat__app_example_com" "$TMP/nginx/available/sentinel-feat--app-example-com.conf"

# the real script output works with the real Node traffic switch (nginx faked)
cp "$CONF" "$TMP/before.conf"
node -e "
const t=require('$ROOT/src/services/trafficService');
t.setRunner(async()=>({ok:true,code:0,output:''}));
t.applySplit({confPath:'$CONF',stablePort:8080,canaryPort:20111,canaryPercent:10}).then(r=>{console.log('changed',r.changed)}).catch(e=>{console.error(e.message);process.exit(1)});
" > "$TMP/node.log" 2>&1
check "nginx-config + traffic switch: compatible" "$(cat "$TMP/node.log")" "changed true"
contains "split applied: stable weight" "server 127.0.0.1:8080 weight=90;" "$CONF"
contains "split applied: canary weight" "server 127.0.0.1:20111 weight=10;" "$CONF"
contains "the rest of the server block is untouched" "server_name app.example.com;" "$CONF"
contains "the rest of the server block is untouched (proxy_pass)" "proxy_pass http://sentinel_app_example_com;" "$CONF"

# ============================== deploy.sh ===================================================================
setup_app() { # setup_app <strategy|-> <conf: marker|plain|none>
  rm -rf "$TMP/repos/app"; mkdir -p "$TMP/repos/app/builds"
  echo "app:dep-1" > "$TMP/repos/app/builds/current_build.txt"
  echo "app" > "$TMP/repos/app/active_container.txt"
  echo "app:dep-0" > "$TMP/repos/app/active_image.txt"
  [ "$1" != "-" ] && echo "$1" > "$TMP/repos/app/strategy.txt"
  case "$2" in
    marker) printf '# sentinel-upstream-begin\nupstream sentinel_app {\n server 127.0.0.1:8080;\n}\n# sentinel-upstream-end\n' > "$TMP/conf.txt"; echo "$TMP/conf.txt" > "$TMP/repos/app/nginx_conf.txt";;
    plain)  printf 'server { proxy_pass http://localhost:8080; }\n' > "$TMP/conf.txt"; echo "$TMP/conf.txt" > "$TMP/repos/app/nginx_conf.txt";;
    none)   :;;
  esac
  : > "$TMP/docker.log"; : > "$TMP/curl.log"
}
run_deploy() { env_run ./deploy.sh app dep-1 8080 3000 /health ""; }

# A. canary strategy, healthy canary, backend accepts -> exit 21, stable untouched
setup_app canary marker; EXTRA_ENV=""
run_deploy
check "A: canary started exits 21" "$RC" "21"
contains "A: canary container started" "run .*--name app-canary" "$TMP/docker.log"
contains "A: the canary runs the NEW image" "app:dep-1" "$TMP/docker.log"
grep -q '^rm -f app$' "$TMP/docker.log" && bad "A: the stable container must NOT be removed" || ok "A: the stable container is not removed"
grep -E 'run .*--name app ' "$TMP/docker.log" >/dev/null && bad "A: a stable container must not be started" || ok "A: no replacement stable container started"
contains "A: Sentinel is told about the canary" "canary/begin" "$TMP/curl.log"
contains "A: the announcement names the container" '"canary_container": "app-canary"' "$TMP/curl.log"
contains "A: the announcement carries the image" '"image": "app:dep-1"' "$TMP/curl.log"
contains "A: the announcement carries the stable port" '"stable_port": 8080' "$TMP/curl.log"
contains "A: the deployment state becomes CANARY" '"CANARY"' "$TMP/curl.log"
PORT=$(grep -o -- '-p 127\.0\.0\.1:[0-9]*:3000.*--name app-canary' "$TMP/docker.log" | head -1 | sed 's/-p 127\.0\.0\.1:\([0-9]*\):.*/\1/')   # published on loopback (#5)
case "$PORT" in 2[0-9][0-9][0-9][0-9]) ok "A: the canary uses a spare port ($PORT)";; *) bad "A: canary port not in the spare range ($PORT)";; esac

# B. Sentinel refuses the canary (HTTP 500) -> remove it and deploy normally
setup_app canary marker; EXTRA_ENV="STUB_BEGIN_HTTP=500"
run_deploy
check "B: fails open: deploy continues normally" "$RC" "0"
contains "B: the unused canary is removed" "rm -f app-canary" "$TMP/docker.log"
contains "B: the stable container is replaced as usual" "run .*--name app " "$TMP/docker.log"

# C. the canary is not healthy -> exit 20, canary removed, stable untouched, Sentinel not told
setup_app canary marker; EXTRA_ENV="STUB_VERIFY_RC=1"
run_deploy
check "C: unhealthy canary exits 20" "$RC" "20"
contains "C: canary removed" "rm -f app-canary" "$TMP/docker.log"
grep -E 'run .*--name app ' "$TMP/docker.log" >/dev/null && bad "C: stable must not be replaced" || ok "C: stable not replaced"
lacks "C: Sentinel is not told about a canary that never ran" "canary/begin" "$TMP/curl.log"

# D. standard strategy / no strategy file -> exactly the old behaviour
for S in standard -; do
  setup_app "$S" marker; EXTRA_ENV=""
  run_deploy
  check "D($S): normal deploy exits 0" "$RC" "0"
  grep -q 'app-canary' "$TMP/docker.log" && bad "D($S): no canary may be started" || ok "D($S): no canary started"
  contains "D($S): the stable container is replaced" "run .*--name app " "$TMP/docker.log"
done

# E. canary strategy but nginx cannot split (no config / old config) -> deploy normally
for C in none plain; do
  setup_app canary "$C"; EXTRA_ENV=""
  run_deploy
  check "E($C): falls back to a normal deploy" "$RC" "0"
  grep -q 'app-canary' "$TMP/docker.log" && bad "E($C): no canary without a traffic split" || ok "E($C): no canary without a traffic split"
done

# F. first deployment (no stable yet) with canary strategy -> nothing to compare with, deploy normally
setup_app canary marker; rm -f "$TMP/repos/app/active_container.txt"; EXTRA_ENV=""
run_deploy
check "F: first deploy exits 0" "$RC" "0"
grep -q 'app-canary' "$TMP/docker.log" && bad "F: no canary on a first deploy" || ok "F: no canary on a first deploy"

# G. the stable container is not running -> deploy normally
setup_app canary marker; EXTRA_ENV="STUB_INSPECT=false"
run_deploy
check "G: stable not running: normal deploy" "$RC" "0"
grep -q 'app-canary' "$TMP/docker.log" && bad "G: no canary when stable is down" || ok "G: no canary when stable is down"

# H. promotion: CANARY_PROMOTE=1 + PROMOTE_IMAGE replaces the stable container with exactly that image, no new canary
setup_app canary marker; rm -f "$TMP/repos/app/builds/current_build.txt"; EXTRA_ENV="CANARY_PROMOTE=1 PROMOTE_IMAGE=app:dep-9"
run_deploy
check "H: promotion deploy exits 0 (no build file needed)" "$RC" "0"
contains "H: the stable container runs the image the canary proved" "run .*app:dep-9" "$TMP/docker.log"
grep -q 'app-canary' "$TMP/docker.log" && bad "H: promotion must not start another canary" || ok "H: no new canary during promotion"
lacks "H: promotion never aborts the canary it is promoting" "canary/abort" "$TMP/curl.log"

# I. a standard deploy ends an unfinished canary first
setup_app standard marker; mkdir -p "$TMP/repos/app/canary"; printf '{\n  "status": "running"\n}\n' > "$TMP/repos/app/canary/state.json"; EXTRA_ENV=""
run_deploy
check "I: standard deploy exits 0" "$RC" "0"
contains "I: the unfinished canary is aborted first" "canary/abort" "$TMP/curl.log"

echo
[ "$FAIL" = 0 ] && echo "all canary_scripts tests passed" || { echo "canary_scripts tests FAILED"; exit 1; }
