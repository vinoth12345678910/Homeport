#!/bin/bash
# monitor.sh: crashes that Docker already recovered from are read from `docker events`, one line per crash.
# An OOM kill (an "oom" event plus a "die" with 137) counts once; clean exits (0, 143), other containers and old events are ignored.
# Run: bash test/unit/monitor_events.test.sh
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"; TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT; FAIL=0
ok(){ echo "ok   $1"; }; bad(){ echo "FAIL $1"; FAIL=1; }
mkdir "$TMP/bin"; sed -n '/^recovered_crash()/,/^}/p' "$ROOT/scripts/monitor.sh" > "$TMP/rc.sh"
[ -s "$TMP/rc.sh" ] && ok "recovered_crash is defined in monitor.sh" || { bad "recovered_crash missing"; exit 1; }
cat > "$TMP/bin/docker" <<'D'
#!/bin/bash
case "$1" in
  inspect) echo cid123;;
  events) b=$(( $(date +%s) * 1000000000 + 500000000 ))
    echo "$((b+1)) die cid123 1"; echo "$((b+2)) oom cid123 "; echo "$((b+3)) die cid123 137"; echo "$((b+4)) die cid123 134"
    echo "$((b+5)) die cid123 0"; echo "$((b+6)) die othercid 1"; echo "$((b+7)) die cid123 143"; echo "1000 die cid123 9";;
esac
D
chmod +x "$TMP/bin/docker"
run() { PATH="$TMP/bin:$PATH" bash -c "ACTIVE_CONTAINER=x; LAST_EVENT_FILE='$TMP/last'; echo \$(( \$(date +%s) * 1000000000 )) > \$LAST_EVENT_FILE; . '$TMP/rc.sh'; recovered_crash; echo rc=\$?"; }
OUT="$(run)"
[ "$(echo "$OUT" | grep -c '^exit_code 1$')" = 1 ] && ok "a non-zero exit is reported" || bad "exit 1 not reported once: $OUT"
[ "$(echo "$OUT" | grep -c '^oom 137$')" = 1 ] && ok "an OOM kill is reported once (the die 137 that goes with it is dropped)" || bad "oom: $OUT"
echo "$OUT" | grep -q '^exit_code 134$' && ok "a heap-OOM exit (134) is reported" || bad "134 missing: $OUT"
[ "$(echo "$OUT" | grep -c '^exit_code')" = 2 ] && ok "clean exits (0, 143), other containers and old events are ignored" || bad "extra lines: $OUT"
echo "$OUT" | grep -q 'rc=0' && ok "returns 0 when something crashed" || bad "rc: $OUT"
cat > "$TMP/bin/docker" <<'D'
#!/bin/bash
case "$1" in inspect) echo cid123;; events) :;; esac
D
OUT2="$(run)"; echo "$OUT2" | grep -q 'rc=1' && ok "returns 1 when nothing crashed" || bad "quiet case: $OUT2"

# TEST1 (docs/bugs/BATCH5/SPEC.md): a deploy replaces the container while the monitor is reading events. The death of the old one
# is the deploy's own doing; a crash of the new one in the same look is real.
cat > "$TMP/bin/docker" <<'D'
#!/bin/bash
case "$1" in
  inspect) id=oldcid; [ -f "$SWAP" ] && id=newcid; case "$3" in *Status*) echo "$id running";; *) echo "$id";; esac;;
  events) b=$(( $(date +%s) * 1000000000 + 500000000 )); touch "$SWAP"
    echo "$((b+1)) die oldcid 137"; [ -z "${NEW_CRASH:-}" ] || echo "$((b+2)) die newcid 1";;
esac
D
export SWAP="$TMP/swap"
rm -f "$SWAP"; OUT3="$(run)"; echo "$OUT3" | grep -q '137' && bad "a replaced container is recorded as a crash: $OUT3" || ok "a container replaced during the look is not a crash"
echo "$OUT3" | grep -q 'rc=1' && ok "and the look says nothing crashed" || bad "rc: $OUT3"
rm -f "$SWAP"; OUT4="$(NEW_CRASH=1 run)"; [ "$OUT4" = "$(printf 'exit_code 1\nrc=0')" ] && ok "a crash of the new container in the same look is kept" || bad "new crash: $OUT4"
cat > "$TMP/bin/docker" <<'D'
#!/bin/bash
case "$1" in inspect) case "$3" in *Status*) echo "cid123 removing";; *) echo cid123;; esac;; events) echo "$(( $(date +%s) * 1000000000 + 500000000 )) die cid123 137";; esac
D
OUT5="$(run)"; echo "$OUT5" | grep -q '137' && bad "a container being removed is recorded as a crash: $OUT5" || ok "a container being removed is not a crash"

# The whole loop: a container seen half-way through its removal (stopped, exit 137) must not start a rollback; a stopped one must.
loop() { # <docker status> -> what the monitor wrote to its rollback log
  local d="$TMP/loop-$1"; mkdir -p "$d/scripts" "$d/repos/app"; cp "$ROOT/scripts/monitor.sh" "$ROOT/scripts/common.sh" "$d/scripts/"
  printf '#!/bin/bash\necho rolled-back >> "%s/rollbacks"\n' "$d" > "$d/scripts/rollback.sh"; chmod +x "$d/scripts/"*.sh
  echo app > "$d/repos/app/active_container.txt"; echo app:old > "$d/repos/app/previous_image.txt"
  cat > "$TMP/bin/docker" <<D
#!/bin/bash
case "\$1 \$3" in events*) ;; "inspect {{.State.Running}}"*) echo "false false 137 $1";; inspect*) echo "cid123 $1";; esac
D
  ( cd "$d/scripts" && PATH="$TMP/bin:$PATH" REPOS_DIR="$d/repos" DATA_PATH= BACKEND_URL= SENTINEL_API_KEY= MONITOR_POLL_SECONDS=1 ROLLBACK_SETTLE_SECONDS=30 \
      exec bash ./monitor.sh app http://127.0.0.1:9/health >/dev/null 2>&1 ) & local pid=$!
  sleep 4; pkill -P $pid 2>/dev/null; kill $pid 2>/dev/null; wait $pid 2>/dev/null; cat "$d/rollbacks" 2>/dev/null
}
[ -z "$(loop removing)" ] && ok "a container being removed does not start a rollback" || bad "rolled back while a container was being removed"
[ -z "$(loop created)" ] && ok "a container that is just being started does not start a rollback" || bad "rolled back while a container was being started"
[ "$(loop exited)" = "rolled-back" ] && ok "a container that stopped still does" || bad "no rollback for a stopped container"
[ $FAIL = 0 ] && echo "all monitor_events tests passed" || exit 1
