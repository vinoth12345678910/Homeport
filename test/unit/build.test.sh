#!/bin/bash
# build.sh: limits, archive contents, retention. Uses real Docker with `FROM scratch` (no pulls).
# Run: bash test/unit/build.test.sh      (skips with exit 0 if no Docker daemon is reachable)
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
if ! docker info >/dev/null 2>&1; then echo "SKIP: no Docker daemon reachable"; exit 0; fi

TMP="$(mktemp -d)"
APP="sntltest$$"
cleanup() { docker images --format '{{.Repository}}:{{.Tag}}' "$APP" 2>/dev/null | xargs -n1 docker rmi -f >/dev/null 2>&1; rm -rf "$TMP"; }
trap cleanup EXIT
FAIL=0
ok()   { echo "ok   $1"; }
bad()  { echo "FAIL $1"; FAIL=1; }
check(){ if [ "$2" = "$3" ]; then ok "$1"; else bad "$1 (expected [$3], got [$2])"; fi; }

REPOS="$TMP/repos"; SRC="$REPOS/$APP/source"; mkdir -p "$SRC/.git" "$SRC/node_modules/x"
echo "gitdata" > "$SRC/.git/config"; echo "dep" > "$SRC/node_modules/x/i.js"
write_source() { printf 'FROM scratch\nCOPY hello /hello\n' > "$SRC/Dockerfile"; echo "v-$1-$RANDOM" > "$SRC/hello"; }
run_build() { # $1 = deployment id, rest = env assignments
  local id="$1"; shift
  ( cd "$ROOT/scripts" && env "$@" REPOS_DIR="$REPOS" bash ./build.sh "$APP" "$id" >/dev/null 2>&1 )
  local rc=$?
  sleep 1   # docker orders images by creation time (1s resolution); avoid ties
  return $rc
}

# 1. happy path
write_source 1
run_build dep-1 X=1; check "happy path exits 0" "$?" "0"
check "image tagged" "$(docker images -q "$APP:dep-1" | wc -l | tr -d ' ')" "1"
check "current_build.txt" "$(cat "$REPOS/$APP/builds/current_build.txt")" "$APP:dep-1"
LIST="$(tar -tzf "$REPOS/$APP/builds/dep-1.tar.gz")"
case "$LIST" in *hello*) ok "archive contains source";; *) bad "archive missing source";; esac
case "$LIST" in *.git*|*node_modules*) bad "archive must exclude .git and node_modules";; *) ok "archive excludes .git and node_modules";; esac

# 2. disk guard
write_source 2
run_build dep-disk BUILD_MIN_FREE_MB=999999999; check "disk guard refuses to build" "$?" "1"
check "no image built when disk guard trips" "$(docker images -q "$APP:dep-disk" | wc -l | tr -d ' ')" "0"

# 3. broken Dockerfile
printf 'FROM scratch\nCOPY missing-file /x\n' > "$SRC/Dockerfile"
run_build dep-bad X=1; check "failing docker build exits 1" "$?" "1"
check "current_build.txt not advanced after failed build" "$(cat "$REPOS/$APP/builds/current_build.txt")" "$APP:dep-1"

# 4. timeout (fake `timeout` that reports a timeout)
mkdir -p "$TMP/bin"; printf '#!/bin/bash\nexit 124\n' > "$TMP/bin/timeout"; chmod +x "$TMP/bin/timeout"
write_source 4
run_build dep-timeout PATH="$TMP/bin:$PATH"; check "timeout exits 1" "$?" "1"

# 5. archive retention (keep 3 of 7 fake + new)
for i in 1 2 3 4 5 6 7; do touch -t "20200101000$i" "$REPOS/$APP/builds/old-$i.tar.gz"; done
write_source 5
run_build dep-5 BUILD_KEEP_ARCHIVES=3; check "archive retention build exits 0" "$?" "0"
check "archives trimmed to 3" "$(ls "$REPOS/$APP/builds"/*.tar.gz | wc -l | tr -d ' ')" "3"
[ -f "$REPOS/$APP/builds/dep-5.tar.gz" ] && ok "newest archive kept" || bad "newest archive was deleted"

# 6. image retention: keep newest 2, but never the active or previous image
write_source 6; run_build dep-6 X=1
write_source 7; run_build dep-7 X=1
echo "$APP:dep-1" > "$REPOS/$APP/active_image.txt"      # oldest image is live
echo "$APP:dep-5" > "$REPOS/$APP/previous_image.txt"
write_source 8; run_build dep-8 BUILD_KEEP_IMAGES=2; check "image retention build exits 0" "$?" "0"
have() { [ "$(docker images -q "$APP:$1" | wc -l | tr -d ' ')" = "1" ]; }
have dep-1 && ok "active image protected" || bad "active image was removed"
have dep-5 && ok "previous image protected" || bad "previous image was removed"
have dep-8 && ok "new image kept" || bad "new image was removed"
have dep-6 && bad "old unprotected image dep-6 should be pruned" || ok "old unprotected image pruned"

# 7. T4: an app built from a folder of the repository
mkdir -p "$SRC/apps/web"; printf 'FROM scratch\nCOPY only-web /x\n' > "$SRC/apps/web/Dockerfile"; echo web > "$SRC/apps/web/only-web"
rm -f "$SRC/Dockerfile"
run_build dep-sub APP_ROOT_DIR=apps/web; check "builds from the chosen folder" "$?" "0"
run_build dep-nosub APP_ROOT_DIR=apps/nothing; check "a missing folder fails the build" "$?" "1"
ln -s /tmp "$SRC/escape"
run_build dep-esc APP_ROOT_DIR=escape; check "a link out of the repository is refused" "$?" "1"

# 8. T5: public frontend variables reach the build, secrets do not (a fake docker records what it is given)
mkdir -p "$TMP/fake"; cat > "$TMP/fake/docker" <<EOF
#!/bin/bash
echo "ARGS \$*" >> "$TMP/docker-args.log"; echo "ENV \${VITE_API:-}|\${DB_PASSWORD:-}" >> "$TMP/docker-args.log"
EOF
chmod +x "$TMP/fake/docker"
printf 'VITE_API=https://a b"c$d\nNEXT_PUBLIC_X=1\nDB_PASSWORD=hunter2\n# VITE_OLD=<decryption error>\n' > "$TMP/env"
printf 'FROM scratch\nARG VITE_API\n' > "$SRC/Dockerfile"
( cd "$ROOT/scripts" && env PATH="$TMP/fake:$PATH" BUILD_ENV_FILE="$TMP/env" REPOS_DIR="$REPOS" bash ./build.sh "$APP" dep-args >"$TMP/build.out" 2>&1 )
check "build with variables exits 0" "$?" "0"
BUILD_LINE="$(grep '^ARGS build' "$TMP/docker-args.log")"
case "$BUILD_LINE" in *"--build-arg VITE_API "*"--build-arg NEXT_PUBLIC_X "*) ok "public variables are passed by name";; *) bad "build args missing: $BUILD_LINE";; esac
case "$(cat "$TMP/docker-args.log")" in *hunter2*|*DB_PASSWORD*|*VITE_OLD*) bad "a secret reached the build";; *) ok "secrets do not reach the build";; esac
grep -qF 'ENV https://a b"c$d|' "$TMP/docker-args.log" && ok "the value arrives unchanged, and not on the command line" || bad "value changed: $(grep ENV "$TMP/docker-args.log" | head -1)"
grep -q 'ARG NEXT_PUBLIC_X' "$TMP/build.out" && ok "says which ARG line the Dockerfile is missing" || bad "no hint about the missing ARG"
grep -q 'ARG VITE_API' "$TMP/build.out" && bad "hint for a variable that is declared" || ok "no hint for a declared one"

[ "$FAIL" = 0 ] && echo "all build tests passed" || { echo "build tests FAILED"; exit 1; }
