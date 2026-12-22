#!/bin/bash
# Bug #3: a deploy blocked by the Pre-flight Guard reports the real blocking cause as its failure reason.
# Runs the real pipeline.sh, preflight.sh and preflight-cli.js; every other stage is a stub, and a fake curl records
# the state updates sent to the backend. No Docker, nginx or network needed.
# Run: bash test/unit/preflight_reason.test.sh
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
FAIL=0
ok() { echo "ok   $1"; }
bad() { echo "FAIL $1"; FAIL=1; }

FALLBACK='Pre-flight Guard blocked this deployment; see the [GUARD] lines in the deploy log'
# fake key assembled at runtime so this file holds no secret-shaped literal
LEAK_PREFIX="AKIA"; LEAK="${LEAK_PREFIX}ABCDEFGHIJKLMNOP"

mkdir -p "$TMP/bin"
printf '#!/bin/bash\nshift\nexec "$@"\n' > "$TMP/bin/timeout"
cat > "$TMP/bin/curl" <<'EOF'
#!/bin/bash
# records the -d body of each call, one per line, and answers 200
while [ $# -gt 0 ]; do
  if [ "$1" = "-d" ]; then printf '%s' "$2" | tr -d '\n' >> "$CURL_LOG"; echo >> "$CURL_LOG"; shift; fi
  shift
done
printf '200'
EOF
chmod +x "$TMP/bin/timeout" "$TMP/bin/curl"
ln -s "$ROOT/src" "$TMP/src"

setup_scripts() { # $1 = "stub-preflight" to replace the guard stage too
  rm -rf "$TMP/scripts"; cp -R "$ROOT/scripts" "$TMP/scripts"
  local stages="clone_pull build deploy verify rollback nginx-config provision-ssl deploy-sentinel"
  [ "${1:-}" = "stub-preflight" ] && stages="$stages preflight"
  for s in $stages; do
    cat > "$TMP/scripts/$s.sh" <<EOF
#!/bin/bash
echo "$s \$*" >> "\$STUB_LOG"
var="STUB_RC_${s//-/_}"
exit "\${!var:-0}"
EOF
    chmod +x "$TMP/scripts/$s.sh"
  done
  [ "${STALE_CLI:-0}" = "1" ] && echo 'process.exit(3);' > "$TMP/scripts/preflight-cli.js"
  # CLI_REASON_FILE: a CLI stub that blocks and writes that file's bytes as the reason
  [ -n "${CLI_REASON_FILE:-}" ] && printf '%s\n' \
    "require('fs').copyFileSync(process.env.CLI_REASON_FILE, process.argv[5]); process.exit(3);" > "$TMP/scripts/preflight-cli.js"
  return 0
}

make_source() { # $1 = dockerfile|nodockerfile, $2 = secret|clean
  rm -rf "$TMP/repos/app/source"; mkdir -p "$TMP/repos/app/source"
  [ "$1" = "dockerfile" ] && printf 'FROM node:20-alpine\nUSER node\n' > "$TMP/repos/app/source/Dockerfile"
  [ "$2" = "secret" ] && echo "const k = \"$LEAK\";" > "$TMP/repos/app/source/leak.js"
  echo 'console.log(1)' > "$TMP/repos/app/source/index.js"
}

# run_pipeline [stub-preflight] [VAR=value ...] -> RC, OUT, CALLS, REASON (failure_reason sent with FAILED_AT_PREFLIGHT)
run_pipeline() {
  local mode=""; [ "${1:-}" = "stub-preflight" ] && { mode="stub-preflight"; shift; }
  setup_scripts "$mode"
  export STUB_LOG="$TMP/calls.log" CURL_LOG="$TMP/curl.log"; : > "$STUB_LOG"; : > "$CURL_LOG"
  rm -f "$TMP/repos/app/.deploy.lock"
  OUT="$(cd "$TMP/scripts" && env GUARD_MODE=block "$@" BASE_DOMAIN=example.test PATH="$TMP/bin:$PATH" REPOS_DIR="$TMP/repos" \
     BACKEND_URL=http://127.0.0.1:9 SENTINEL_API_KEY=k \
     bash ./pipeline.sh app dep-1 https://github.com/x/app abc 8080 3000 /health "" main 2>&1)"
  RC=$?
  CALLS="$(awk '{print $1}' "$STUB_LOG" | tr '\n' ' ')"
  REASON="$(node -e '
    const lines = require("fs").readFileSync(process.argv[1], "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
    const hit = lines.find((d) => d.state === "FAILED_AT_PREFLIGHT");
    process.stdout.write(hit ? String(hit.failure_reason) : "<no FAILED_AT_PREFLIGHT update>");
  ' "$CURL_LOG")"
}
has() { case " $CALLS " in *" $1 "*) return 0;; *) return 1;; esac; }

# T7: the reported bug - no Dockerfile and no secret must not be reported as committed secrets
make_source nodockerfile clean
run_pipeline
[ "$RC" = "1" ] && ok "T7 blocked deploy exits 1" || bad "T7 exit code [$RC]"
has build && bad "T7 build ran after a guard block" || ok "T7 build skipped"
case "$REASON" in *"no Dockerfile at the repository root"*) ok "T7 reason names the missing Dockerfile";; *) bad "T7 reason: [$REASON]";; esac
case "$REASON" in *[Ss]ecret*) bad "T7 reason mentions secrets: [$REASON]";; *) ok "T7 reason does not mention secrets";; esac

# T8: a committed key is named by rule, file and line; its value is nowhere outside the source
make_source dockerfile secret
run_pipeline
case "$REASON" in *"committed secret: aws-access-key in leak.js:1"*) ok "T8 reason names the secret rule, file and line";; *) bad "T8 reason: [$REASON]";; esac
case "$REASON$OUT$(cat "$TMP/curl.log")" in *"$LEAK"*) bad "T8 key value leaked into the reason, logs or state updates";; *) ok "T8 key value not in reason, logs or state updates";; esac
if grep -rl --exclude-dir=source "$LEAK" "$TMP/repos" >/dev/null 2>&1; then bad "T8 key value written to a file under repos/"; else ok "T8 key value in no file outside the source"; fi

# T9: both categories, secret first
make_source nodockerfile secret
run_pipeline
case "$REASON" in "Pre-flight Guard blocked this deployment: committed secret: aws-access-key in leak.js:1; no Dockerfile at the repository root") ok "T9 both categories, secret first";; *) bad "T9 reason: [$REASON]";; esac

# T10: the guard blocks but leaves no reason file -> neutral fallback
make_source dockerfile clean
run_pipeline stub-preflight STUB_RC_preflight=3
[ "$REASON" = "$FALLBACK" ] && ok "T10 fallback text when no reason was written" || bad "T10 reason: [$REASON]"
[ "$RC" = "1" ] && ok "T10 still exits 1" || bad "T10 exit code [$RC]"

# T11: a stale reason file from an earlier run is not reused
make_source nodockerfile clean
mkdir -p "$TMP/repos/app/preflight"
echo "Pre-flight Guard blocked this deployment: vulnerable dependency: stale@1.0.0" > "$TMP/repos/app/preflight/dep-1.reason.txt"
run_pipeline
case "$REASON" in *"vulnerable dependency"*) bad "T11 stale reason reused: [$REASON]";; *"no Dockerfile"*) ok "T11 stale reason file not reused";; *) bad "T11 reason: [$REASON]";; esac

# T11b: the guard blocks without writing a new reason (CLI stub exits 3) -> the stale file is not used
STALE_CLI=1
make_source nodockerfile clean
mkdir -p "$TMP/repos/app/preflight"
echo "Pre-flight Guard blocked this deployment: vulnerable dependency: stale@1.0.0" > "$TMP/repos/app/preflight/dep-1.reason.txt"
run_pipeline
[ "$REASON" = "$FALLBACK" ] && ok "T11b stale reason removed before the scan" || bad "T11b reason: [$REASON]"
STALE_CLI=0

# T14: the largest reason describeBlocking can write (500 code points, the 42-character prefix then 4-byte
# characters, ~1873 bytes) reaches the backend unchanged
node -e 'process.stdout.write("Pre-flight Guard blocked this deployment: " + "\u{1F600}".repeat(457) + "…")' > "$TMP/long-reason.txt"
export CLI_REASON_FILE="$TMP/long-reason.txt"
make_source nodockerfile clean
run_pipeline
[ "$REASON" = "$(cat "$TMP/long-reason.txt")" ] && ok "T14 long multi-byte reason passed through whole" || bad "T14 reason cut or changed (${#REASON} chars)"

# T15: control characters in the reason file never reach the backend
printf 'Pre-flight Guard blocked this deployment: a\nb\033[31mc\td' > "$TMP/ctl-reason.txt"
export CLI_REASON_FILE="$TMP/ctl-reason.txt"
run_pipeline
case "$REASON" in *[[:cntrl:]]*) bad "T15 control character reached the backend: [$REASON]";; *"a b [31mc d"*) ok "T15 control characters replaced by spaces";; *) bad "T15 reason: [$REASON]";; esac
unset CLI_REASON_FILE

# T12: no reason file is left behind; the report is still there and parses
make_source nodockerfile clean
rm -rf "$TMP/repos/app/preflight"
run_pipeline
ls "$TMP/repos/app/preflight/"*.reason.txt >/dev/null 2>&1 && bad "T12 reason file left in preflight/" || ok "T12 no reason file left in preflight/"
node -e 'JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"))' "$TMP/repos/app/preflight/dep-1.json" 2>/dev/null \
  && ok "T12 report dep-1.json still written and valid" || bad "T12 report missing or invalid"

# T13: warn mode does not block and writes no reason file
make_source nodockerfile clean
rm -rf "$TMP/repos/app/preflight"
run_pipeline GUARD_MODE=warn
has build && ok "T13 warn mode: deploy continues" || bad "T13 warn mode blocked the deploy (calls: $CALLS)"
ls "$TMP/repos/app/preflight/"*.reason.txt >/dev/null 2>&1 && bad "T13 warn mode wrote a reason file" || ok "T13 warn mode wrote no reason file"

exit $FAIL
