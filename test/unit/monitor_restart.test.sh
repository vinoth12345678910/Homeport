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
kill "$SUP" "$(pid)" 2>/dev/null; wait "$SUP" 2>/dev/null

# The real monitor: it stops by itself when another one took over, or when its app was deleted
cp "$ROOT/scripts/monitor.sh" "$TMP/scripts/monitor.sh"; chmod +x "$TMP/scripts/monitor.sh"
real() { ( cd "$TMP/scripts" && exec env REPOS_DIR="$TMP/repos" DATA_PATH="$TMP/data" MONITOR_POLL_SECONDS=1 bash ./monitor.sh "$1" http://127.0.0.1:9/health >/dev/null 2>&1 ) & REAL=$!; }
gone() { for _ in $(seq 1 25); do kill -0 "$1" 2>/dev/null || return 0; /bin/sleep 0.2; done; kill "$1"; return 1; }
mkdir -p "$TMP/repos/two"; real two; echo "$REAL" > "$TMP/repos/two/.monitor.pid"; /bin/sleep 2.5
kill -0 "$REAL" 2>/dev/null && ok "the registered monitor keeps running" || bad "the registered monitor stopped"
echo 999999 > "$TMP/repos/two/.monitor.pid"; gone "$REAL" && ok "a monitor that was replaced stops" || bad "two monitors watch one app"
mkdir -p "$TMP/repos/three"; real three; /bin/sleep 1.5; rm -r "$TMP/repos/three"; gone "$REAL" && ok "the monitor of a deleted app stops" || bad "the monitor of a deleted app keeps running"
[ ! -d "$TMP/repos/three" ] && ok "and does not bring its folder back" || bad "a deleted app's folder came back"
grep -q "/proc" "$TMP/err" && bad "noise about /proc" || ok "no noise about /proc"
[ $FAIL = 0 ] && echo "all monitor_restart tests passed" || exit 1
