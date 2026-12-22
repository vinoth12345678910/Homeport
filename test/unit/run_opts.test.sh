#!/bin/bash
# Verifies build_run_opts (scripts/common.sh) and that rollback.sh uses it with the app's env file.
# Run: bash test/unit/run_opts.test.sh   (needs no Docker daemon: uses a fake `docker` on PATH)
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
FAIL=0
check() { if [ "$2" = "$3" ]; then echo "ok   $1"; else echo "FAIL $1"; echo "  expected: $3"; echo "  actual:   $2"; FAIL=1; fi; }

# --- 1. the hardened option list (published on the default bind address, 127.0.0.1)
unset APP_BIND_HOST
cd "$ROOT/scripts" && . ./common.sh
EXPECTED='-d --restart unless-stopped -p 127.0.0.1:8080:3000 --name myapp --memory=512m --cpus=1.0 --security-opt=no-new-privileges:true --cap-drop=ALL --cap-add=NET_BIND_SERVICE --user=1000:1000 --tmpfs /var/cache/nginx:uid=1000,gid=1000,size=32M --tmpfs /var/run:uid=1000,gid=1000,size=16M --tmpfs /tmp:uid=1000,gid=1000,size=64M'
build_run_opts myapp 8080 3000 ""
check "options without env file" "${RUN_OPTS[*]}" "$EXPECTED"

echo "K=V" > "$TMP/env"
build_run_opts myapp 8080 3000 "$TMP/env"
check "options with env file" "${RUN_OPTS[*]}" "$EXPECTED --env-file $TMP/env"

build_run_opts myapp 8080 3000 "$TMP/missing"
check "missing env file is ignored" "${RUN_OPTS[*]}" "$EXPECTED"

# --- 2. rollback.sh passes the env file + hardening to docker run (fake docker)
mkdir -p "$TMP/bin" "$TMP/repos/myapp"
cat > "$TMP/bin/docker" <<'EOF'
#!/bin/bash
echo "$*" >> "$FAKE_DOCKER_LOG"
case "$1" in inspect) exit 1;; esac   # container not found
exit 0
EOF
chmod +x "$TMP/bin/docker"
echo "myapp:good" > "$TMP/repos/myapp/previous_image.txt"
echo "myapp" > "$TMP/repos/myapp/active_container.txt"
echo "SECRET=1" > "$TMP/repos/myapp/.env.deployment"
# stub verify.sh so rollback.sh does not curl; run from a copy of scripts/
cp -R "$ROOT/scripts" "$TMP/scripts"
printf '#!/bin/bash\nexit 0\n' > "$TMP/scripts/verify.sh"
export FAKE_DOCKER_LOG="$TMP/docker.log"; : > "$FAKE_DOCKER_LOG"
(cd "$TMP/scripts" && PATH="$TMP/bin:$PATH" REPOS_DIR="$TMP/repos" bash ./rollback.sh myapp rb-1 http://localhost:8080/health 8080 3000 >/dev/null 2>&1)
RC=$?
check "rollback.sh exits 0" "$RC" "0"
RUN_LINE="$(grep '^run ' "$FAKE_DOCKER_LOG" || true)"
case "$RUN_LINE" in *"--env-file $TMP/repos/myapp/.env.deployment"*) echo "ok   rollback passes env file";; *) echo "FAIL rollback missing env file: $RUN_LINE"; FAIL=1;; esac
case "$RUN_LINE" in *"--memory=512m"*"--cap-drop=ALL"*"--user=1000:1000"*"myapp:good") echo "ok   rollback keeps limits and hardening, uses previous image";; *) echo "FAIL rollback options: $RUN_LINE"; FAIL=1;; esac

[ "$FAIL" = 0 ] && echo "all run_opts tests passed" || { echo "run_opts tests FAILED"; exit 1; }
