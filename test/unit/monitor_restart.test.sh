#!/bin/bash
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"; TMP="$(mktemp -d)"; FAIL=0; SUP=""; OTHER=""
ok() { echo "ok   $1"; }; bad() { echo "FAIL $1"; FAIL=1; }
cleanup() { [ -n "$SUP" ] && kill "$SUP" 2>/dev/null; [ -n "$OTHER" ] && kill "$OTHER" 2>/dev/null; kill "$(cat "$TMP/repos/app/.monitor.pid" 2>/dev/null)" 2>/dev/null; rm -r "$TMP"; }
trap cleanup EXIT
mkdir -p "$TMP/scripts" "$TMP/repos/app" "$TMP/data"; echo 4001 > "$TMP/repos/app/host_port.txt"
cp "$ROOT/scripts/start-monitors.sh" "$ROOT/scripts/common.sh" "$TMP/scripts/"
printf '#!/bin/bash\nwhile true; do /bin/sleep 0.2; done\n' > "$TMP/scripts/monitor.sh"; chmod +x "$TMP/scripts/"*.sh
KEY=one
start() { ( cd "$TMP/scripts" && exec env HOMEPORT_API_KEY="$KEY" REPOS_DIR="$TMP/repos" DATA_PATH="$TMP/data" MONITOR_SCAN_SECONDS=1 bash ./start-monitors.sh >/dev/null 2>>"$TMP/err" ) & SUP=$!; }
pid() { cat "$TMP/repos/app/.monitor.pid" 2>/dev/null; }
wait_change() { for _ in $(seq 1 40); do [ -n "$(pid)" ] && [ "$(pid)" != "$1" ] && return 0; /bin/sleep 0.2; done; return 1; }

start; wait_change "" && ok "a monitor starts" || bad "no monitor"
first=$(pid); /bin/sleep 2.5
[ "$(pid)" = "$first" ] && ok "an unchanged script keeps its monitor" || bad "restarted without a change"
echo "# new version" >> "$TMP/scripts/monitor.sh"
wait_change "$first" && ok "a changed script gets a new monitor" || bad "the old script keeps running"
/bin/sleep 0.5; kill -0 "$first" 2>/dev/null && bad "the old monitor still runs" || ok "the old monitor is gone"

kill "$SUP"; wait "$SUP" 2>/dev/null; second=$(pid); KEY=two; start
wait_change "$second" && ok "a new server key reaches the monitors" || bad "the monitor keeps the old key"

kill "$SUP" "$(pid)"; wait "$SUP" 2>/dev/null
/bin/sleep 60 & OTHER=$!; echo "$OTHER" > "$TMP/repos/app/.monitor.pid"
start; wait_change "$OTHER" && ok "a reused process number does not count as the monitor" || bad "another program was taken for the monitor"
kill -0 "$OTHER" 2>/dev/null && ok "and that program is left alone" || bad "killed another program"
grep -q "/proc" "$TMP/err" && bad "noise about /proc" || ok "no noise about /proc"
[ $FAIL = 0 ] && echo "all monitor_restart tests passed" || exit 1
