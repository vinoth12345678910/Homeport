#!/bin/bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$SCRIPT_DIR"
. "$SCRIPT_DIR/common.sh"

# A process number can be reused by another program, so look at what is running under it.
is_monitor_of() {
    local cmd
    cmd=$({ tr '\0' ' ' < "/proc/$1/cmdline"; } 2>/dev/null || ps -p "$1" -o command= 2>/dev/null || true)
    [[ "$cmd" == *"monitor.sh $2 "* ]]
}

log_info "Monitor supervisor started"

while true; do
    SCRIPT_VERSION=$({ cat monitor.sh common.sh; echo "${HOMEPORT_API_KEY:-}"; } | cksum)   # a monitor also needs the current server key
    for app_dir in "$REPOS_DIR"/*/; do
        [ -d "$app_dir" ] || continue
        APP_NAME=$(basename "$app_dir")
        MONITOR_PID_FILE="$app_dir/.monitor.pid"
        HOST_PORT_FILE="$app_dir/host_port.txt"

        [ -f "$HOST_PORT_FILE" ] || continue
        [ ! -f "$app_dir/quarantined.txt" ] || continue

        if [ -f "$MONITOR_PID_FILE" ]; then
            OLD_PID=$(cat "$MONITOR_PID_FILE")
            if [ -n "$OLD_PID" ] && kill -0 "$OLD_PID" 2>/dev/null && is_monitor_of "$OLD_PID" "$APP_NAME"; then
                [ "$(cat "$app_dir/.monitor.version" 2>/dev/null)" != "$SCRIPT_VERSION" ] || continue
                log_info "The monitor script or the server key changed: restarting the monitor for $APP_NAME"
                kill "$OLD_PID" 2>/dev/null || true
            fi
        fi

        HOST_PORT=$(cat "$HOST_PORT_FILE")
        HEALTH_PATH_FILE="$app_dir/health_path.txt"
        HEALTH_PATH=$(cat "$HEALTH_PATH_FILE" 2>/dev/null || echo "/health")
        HEALTH_URL="http://${HEALTH_HOST:-localhost}:$HOST_PORT$HEALTH_PATH"

        mkdir -p "$app_dir/logs"
        rm -f "$MONITOR_PID_FILE"   # a monitor stops when it reads another one's number here
        nohup "$SCRIPT_DIR/monitor.sh" "$APP_NAME" "$HEALTH_URL" >> "$app_dir/logs/monitor.log" 2>&1 &
        PID=$!
        echo "$SCRIPT_VERSION" > "$app_dir/.monitor.version"
        echo "$PID" > "$MONITOR_PID_FILE"
        log_info "Started monitor for $APP_NAME (PID $PID)"
    done

    sleep "${MONITOR_SCAN_SECONDS:-60}"
done
