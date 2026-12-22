#!/bin/bash
set -euo pipefail

if [ "$(id -u)" != "0" ]; then exec "$@"; fi

mkdir -p /data/repos /data/data /data/logs
chown -R homeport:homeport /data 2>/dev/null || true

if [ -S /var/run/docker.sock ]; then
  gid="$(stat -c '%g' /var/run/docker.sock)"
  grp="$(getent group "$gid" | cut -d: -f1 || true)"
  if [ -z "$grp" ]; then grp="dockersock"; groupadd -g "$gid" "$grp" 2>/dev/null || true; fi
  usermod -aG "$grp" homeport 2>/dev/null || true
else
  echo "[homeport] WARNING: /var/run/docker.sock is not mounted: Homeport starts, but it cannot build or run apps." >&2
  echo "[homeport]          Start it with:  -v /var/run/docker.sock:/var/run/docker.sock" >&2
fi

exec gosu homeport "$@"
