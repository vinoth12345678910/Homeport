#!/bin/bash
# Pipeline control-flow test: which stages run, and is rollback triggered correctly?
# Stages are replaced by stubs that log their call; no Docker/nginx/network needed.
# Run: bash test/unit/pipeline_flow.test.sh
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
FAIL=0

mkdir -p "$TMP/bin" "$TMP/repos/app"
# fake docker + timeout (macOS has no `timeout`)
printf '#!/bin/bash\nexit 0\n' > "$TMP/bin/docker"
printf '#!/bin/bash\nshift\nexec "$@"\n' > "$TMP/bin/timeout"
chmod +x "$TMP/bin/docker" "$TMP/bin/timeout"

setup_scripts() {
  rm -rf "$TMP/scripts"; cp -R "$ROOT/scripts" "$TMP/scripts"
  for s in clone_pull build deploy verify rollback nginx-config provision-ssl deploy-sentinel preflight; do
    cat > "$TMP/scripts/$s.sh" <<EOF
#!/bin/bash
echo "$s \$*" >> "\$STUB_LOG"
# STUB_RC_<name>=<code> makes this stage exit with that code
var="STUB_RC_${s//-/_}"
exit "\${!var:-0}"
EOF
    chmod +x "$TMP/scripts/$s.sh"
  done
}

# run_pipeline <name-of-case> [VAR=value ...]  -> sets RC and CALLS (space-joined stage names)
run_pipeline() {
  setup_scripts
  export STUB_LOG="$TMP/calls.log"; : > "$STUB_LOG"
  rm -f "$TMP/repos/app/.deploy.lock"
  (cd "$TMP/scripts" && env BASE_DOMAIN=example.test "$@" PATH="$TMP/bin:$PATH" REPOS_DIR="$TMP/repos" \
     BACKEND_URL=http://127.0.0.1:9 SENTINEL_API_KEY=k \
     bash ./pipeline.sh app dep-1 https://github.com/x/app abc 8080 3000 /health "" main >/dev/null 2>&1)
  RC=$?
  CALLS="$(awk '{print $1}' "$STUB_LOG" | tr '\n' ' ')"
}
check() { if [ "$2" = "$3" ]; then echo "ok   $1"; else echo "FAIL $1"; echo "  expected: [$3]"; echo "  actual:   [$2]"; FAIL=1; fi; }
has() { case " $CALLS " in *" $1 "*) return 0;; *) return 1;; esac; }

# A. everything passes
run_pipeline X=1
check "A: success exits 0" "$RC" "0"
has rollback && { echo "FAIL A: rollback must not run on success"; FAIL=1; } || echo "ok   A: no rollback on success"

# B. verify fails -> rollback must run, pipeline fails
run_pipeline STUB_RC_verify=1
check "B: verify failure exits 1" "$RC" "1"
has rollback && echo "ok   B: rollback runs after verify failure" || { echo "FAIL B: rollback did NOT run after verify failure (calls: $CALLS)"; FAIL=1; }
has nginx-config && { echo "FAIL B: nginx must not be configured after failed verify"; FAIL=1; } || echo "ok   B: nginx not configured after failed verify"

# C. deploy fails -> rollback must run
run_pipeline STUB_RC_deploy=1
check "C: deploy failure exits 1" "$RC" "1"
has rollback && echo "ok   C: rollback runs after deploy failure" || { echo "FAIL C: rollback did NOT run after deploy failure (calls: $CALLS)"; FAIL=1; }

# D. build fails -> old container untouched, no rollback, no deploy
run_pipeline STUB_RC_build=1
check "D: build failure exits 1" "$RC" "1"
has rollback && { echo "FAIL D: rollback must not run when only the build failed"; FAIL=1; } || echo "ok   D: no rollback after build failure"
has deploy && { echo "FAIL D: deploy must not run after failed build"; FAIL=1; } || echo "ok   D: deploy skipped after build failure"

# E. rollback itself fails -> pipeline still exits 1 (no hang, no success)
run_pipeline STUB_RC_verify=1 STUB_RC_rollback=1
check "E: failed rollback still exits 1" "$RC" "1"

# F. Pre-flight Guard blocks (exit 3) -> stop before build; no rollback (nothing was deployed)
run_pipeline STUB_RC_preflight=3
check "F: guard block exits 1" "$RC" "1"
has build && { echo "FAIL F: build must not run after a guard block"; FAIL=1; } || echo "ok   F: build skipped after guard block"
has rollback && { echo "FAIL F: rollback must not run after a guard block"; FAIL=1; } || echo "ok   F: no rollback after guard block"

# G. Pre-flight Guard itself errors (exit 5 / 127) -> fail open, deploy continues
run_pipeline STUB_RC_preflight=5
check "G: guard error (5) does not fail the deploy" "$RC" "0"
has deploy && echo "ok   G: deploy ran despite guard error" || { echo "FAIL G: deploy did not run"; FAIL=1; }
run_pipeline STUB_RC_preflight=127
check "G: guard missing (127) does not fail the deploy" "$RC" "0"

# I. Safe Rollout rejects the new version (deploy exit 20): old version is still live -> no rollback, no verify, no nginx
run_pipeline STUB_RC_deploy=20
check "I: rejected candidate exits 1" "$RC" "1"
has rollback && { echo "FAIL I: rollback must not run when the live version was never replaced"; FAIL=1; } || echo "ok   I: no rollback when candidate rejected"
has verify && { echo "FAIL I: verify must not run after rejection"; FAIL=1; } || echo "ok   I: verify skipped after rejection"
has nginx-config && { echo "FAIL I: nginx must not be touched after rejection"; FAIL=1; } || echo "ok   I: nginx untouched after rejection"

# S. Sentinel itself is replaced on the server, outside Docker: only its production branch may do that
setup_scripts; export STUB_LOG="$TMP/calls.log"; : > "$STUB_LOG"; mkdir -p "$TMP/repos/Sentinel"
(cd "$TMP/scripts" && env PATH="$TMP/bin:$PATH" REPOS_DIR="$TMP/repos" BACKEND_URL=http://127.0.0.1:9 SENTINEL_API_KEY=k \
   bash ./pipeline.sh Sentinel dep-s https://github.com/x/sentinel abc 8080 3000 /health "" feature/evil >/dev/null 2>&1)
check "S: a preview branch of Sentinel is refused" "$?" "1"
check "S: and nothing of it ran" "$(cat "$STUB_LOG")" ""

# F2. The chosen folder does not exist: stop before anything is built
mkdir -p "$TMP/repos/app/source/web"
run_pipeline APP_ROOT_DIR=nothere
check "F2: a missing folder exits 1" "$RC" "1"
has build && { echo "FAIL F2: build must not run"; FAIL=1; } || echo "ok   F2: nothing is built"
run_pipeline APP_ROOT_DIR=web
check "F2: an existing folder deploys" "$RC" "0"

# K2. The server says whether this is production or a preview; the branch name does not decide it
run_pipeline DEPLOY_KIND=preview PRODUCTION_BRANCH=main ROUTING_MODE=nginx
grep -q "^nginx-config app 8080 main--app.example.test$" "$STUB_LOG" && echo "ok   K2: DEPLOY_KIND=preview wins over the branch name" || { echo "FAIL K2: $(grep nginx-config "$STUB_LOG")"; FAIL=1; }
run_pipeline DEPLOY_KIND=preview PREVIEW_DOMAIN= ROUTING_MODE=nginx
grep -q "^nginx-config" "$STUB_LOG" && { echo "FAIL K2: a preview whose name is taken must not write nginx"; FAIL=1; } || echo "ok   K2: a preview whose name is taken writes no nginx block"

# D2. A container with the app's name that Sentinel did not make is left alone
setup_scripts; cp "$ROOT/scripts/deploy.sh" "$TMP/scripts/deploy.sh"; mkdir -p "$TMP/foreign" "$TMP/repos/db/builds"; echo "db:dep-1" > "$TMP/repos/db/builds/current_build.txt"
printf '#!/bin/bash\necho "$*" >> "%s"\n[ "$1" = container ] && echo "%s"\nexit 0\n' "$TMP/foreign.log" "|postgres:16" > "$TMP/foreign/docker"; chmod +x "$TMP/foreign/docker"
(cd "$TMP/scripts" && env PATH="$TMP/foreign:$PATH" REPOS_DIR="$TMP/repos" bash ./deploy.sh db dep-1 8080 3000 /health "" >/dev/null 2>&1)
check "D2: the deploy is refused" "$?" "1"
grep -qE "^(rm|run)" "$TMP/foreign.log" && { echo "FAIL D2: the other container was touched"; FAIL=1; } || echo "ok   D2: the other container is untouched"

# D3. A failed preview does not remove somebody else's container that has its name
printf '#!/bin/bash\necho "$*" >> "%s"\n[ "$1" = container ] && echo "|mysql:8"\nexit 0\n' "$TMP/foreign2.log" > "$TMP/bin/docker"
run_pipeline DEPLOY_KIND=preview STUB_RC_deploy=1
grep -q "^rm" "$TMP/foreign2.log" && { echo "FAIL D3: the other container was removed"; FAIL=1; } || echo "ok   D3: the other container stays after a failed preview"
printf '#!/bin/bash\nexit 0\n' > "$TMP/bin/docker"

# J. Canary started (deploy exit 21): the new version runs NEXT TO the stable one. The pipeline ends successfully and must
#    not verify, roll back, or touch nginx/SSL (that would reset the traffic split and the stable version's domain).
run_pipeline STUB_RC_deploy=21
check "J: canary start exits 0 (the deployment is in progress, not failed)" "$RC" "0"
has rollback && { echo "FAIL J: rollback must not run when a canary started"; FAIL=1; } || echo "ok   J: no rollback when a canary started"
has verify && { echo "FAIL J: verify of the stable port must not run"; FAIL=1; } || echo "ok   J: verify skipped when a canary started"
has nginx-config && { echo "FAIL J: nginx must not be regenerated while a canary is running"; FAIL=1; } || echo "ok   J: nginx untouched when a canary started"

# H. Guard runs after clone and before build
run_pipeline X=1
check "H: stage order" "$CALLS" "clone_pull preflight build deploy verify nginx-config "

# K. Routing modes (Admin, Domain). nginx mode is every case above.
#    tunnel: Cloudflare serves HTTPS and Sentinel pushes the routes, so neither nginx nor certbot is touched.
run_pipeline ROUTING_MODE=tunnel
check "K: tunnel mode succeeds" "$RC" "0"
check "K: tunnel mode runs no nginx and no certificate step" "$CALLS" "clone_pull preflight build deploy verify "
#    none: no base domain, so there is nothing to route; the deploy still succeeds and the app stays on its port.
run_pipeline BASE_DOMAIN=
check "K: no base domain succeeds" "$RC" "0"
check "K: no base domain runs no nginx and no certificate step" "$CALLS" "clone_pull preflight build deploy verify "

# L. The address comes from Sentinel (APP_DOMAIN): an owner may have changed the app's name (docs/bugs/TM/SPEC.md, O6, O10)
nginx_args() { sed -n 's/^nginx-config //p' "$STUB_LOG"; }
run_pipeline APP_DOMAIN=shop.example.test
check "L: nginx gets the chosen address, as the app's main config" "$(nginx_args)" "app 8080 shop.example.test main"
run_pipeline ROUTING_MODE=tunnel INTERNAL_NGINX=1 APP_DOMAIN=shop.example.test
check "L: Docker install too" "$(nginx_args)" "app 8080 shop.example.test main"
run_pipeline APP_DOMAIN=
check "L: an empty address (name taken) still deploys" "$RC" "0"
check "L: and touches no nginx" "$CALLS" "clone_pull preflight build deploy verify "

#    a hostile folder name never becomes a path
run_pipeline SOURCE_SUBDIR=../../etc
check "K: a path-like SOURCE_SUBDIR is refused before any stage" "$CALLS" ""

[ "$FAIL" = 0 ] && echo "all pipeline_flow tests passed" || { echo "pipeline_flow tests FAILED"; exit 1; }
