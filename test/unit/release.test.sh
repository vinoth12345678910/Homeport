#!/bin/bash
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
TMP="$(mktemp -d)"

PASS=0; FAIL=0
ok()   { echo "ok   $1"; PASS=$((PASS+1)); }
fail() { echo "FAIL $1"; FAIL=$((FAIL+1)); }
check() { if eval "$2"; then ok "$1"; else fail "$1"; fi; }

OUT_FE="$TMP/out"; mkdir -p "$OUT_FE/_next/static"
echo '<html>sentinel</html>' > "$OUT_FE/index.html"
echo 'x' > "$OUT_FE/_next/static/app.js"

CREATED_ENV=0
if [ ! -f "$ROOT/.env" ]; then echo "SECRET=do-not-ship" > "$ROOT/.env"; CREATED_ENV=1; fi
BAK="$ROOT/scripts/zz-release-test.sh.bak"; echo old > "$BAK"
cleanup_extra() { rm -f "$BAK"; [ "$CREATED_ENV" = 1 ] && rm -f "$ROOT/.env"; }
trap 'cleanup_extra; rm -rf "$TMP"' EXIT

OUT="$TMP/dist"
RELEASE_VERSION=test-1 OUT_DIR="$OUT" SKIP_FRONTEND_BUILD=1 FRONTEND_OUT="$OUT_FE" bash "$ROOT/scripts/release.sh" >"$TMP/log" 2>&1
RC=$?
check "release exits 0" "[ $RC -eq 0 ]"
ARCHIVE="$OUT/sentinel-test-1.tar.gz"
check "archive written" "[ -s '$ARCHIVE' ]"
check "checksum file written and valid" "(cd '$OUT' && (sha256sum -c sentinel-test-1.tar.gz.sha256 >/dev/null 2>&1 || shasum -a 256 -c sentinel-test-1.tar.gz.sha256 >/dev/null 2>&1))"

LIST="$TMP/list"; tar -tzf "$ARCHIVE" > "$LIST"
for f in sentinel/server.js sentinel/package.json sentinel/package-lock.json sentinel/ecosystem.config.js \
         sentinel/.env.example sentinel/src/app.js sentinel/scripts/pipeline.sh sentinel/scripts/release.sh \
         sentinel/frontend/out/index.html sentinel/frontend/out/_next/static/app.js; do
  check "contains $f" "grep -qx '$f' '$LIST'"
done
check "has empty repos/ data/ logs/ folders" "grep -qx 'sentinel/repos/' '$LIST' && grep -qx 'sentinel/data/' '$LIST' && grep -qx 'sentinel/logs/' '$LIST'"

check "no .env (secrets)" "! grep -qx 'sentinel/.env' '$LIST'"
check "no node_modules" "! grep -q 'node_modules' '$LIST'"
check "no .git" "! grep -q 'sentinel/\\.git' '$LIST'"
check "no tests" "! grep -q 'sentinel/test/' '$LIST'"
check "no frontend source" "! grep -q 'sentinel/frontend/pages\\|sentinel/frontend/components' '$LIST'"
check "no .bak files" "! grep -q '\\.bak\$' '$LIST'"
check "repos/ and data/ are empty (no user data)" "! grep -E '^sentinel/(repos|data)/.+' '$LIST' | grep -q ."
check "no database files" "! grep -q '\\.db\$\\|\\.db-wal\$' '$LIST'"

EXTRACT="$TMP/x"; mkdir "$EXTRACT"; tar -xzf "$ARCHIVE" -C "$EXTRACT"
check "pipeline.sh is executable after extraction" "[ -x '$EXTRACT/sentinel/scripts/pipeline.sh' ]"

RELEASE_VERSION='bad/../version' OUT_DIR="$TMP/dist2" SKIP_FRONTEND_BUILD=1 FRONTEND_OUT="$OUT_FE" bash "$ROOT/scripts/release.sh" >"$TMP/log2" 2>&1
RC=$?
check "unsafe version string is refused (non-zero)" "[ $RC -ne 0 ]"
check "no archive written for it" "[ ! -e '$TMP/dist2' ]"
RELEASE_VERSION=test-2 OUT_DIR="$TMP/dist3" SKIP_FRONTEND_BUILD=1 FRONTEND_OUT="$TMP/missing" bash "$ROOT/scripts/release.sh" >"$TMP/log3" 2>&1
RC=$?
check "missing dashboard build is refused (non-zero)" "[ $RC -ne 0 ]"
check "says why" "grep -q 'no dashboard build' '$TMP/log3'"

echo
if [ "$FAIL" -eq 0 ]; then echo "all release tests passed ($PASS checks)"; exit 0; fi
echo "$FAIL check(s) failed"; exit 1
