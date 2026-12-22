
REPOS_DIR="${REPOS_DIR:-${REPOS_BASE_PATH:-/repos}}"
: "${DEPLOYMENT_ID:=-}"

load_api_key() {
  : "${HOMEPORT_API_KEY:=${SENTINEL_API_KEY:-}}"   # the name before the rename
  export HOMEPORT_API_KEY
  [ -n "${HOMEPORT_API_KEY:-}" ] && return 0
  local f="${DATA_PATH:-}/secrets.json" key=""
  [ -n "${DATA_PATH:-}" ] && [ -r "$f" ] || return 1
  key=$(python3 -c "import json,sys;print((lambda s:s.get('HOMEPORT_API_KEY') or s.get('SENTINEL_API_KEY',''))(json.load(open(sys.argv[1]))))" "$f" 2>/dev/null || true)
  [ -n "$key" ] || return 1
  export HOMEPORT_API_KEY="$key"
}
load_api_key || true

log_info()  { echo "[$(date '+%Y-%m-%d %H:%M:%S')] [INFO]  [$DEPLOYMENT_ID] $1" >&2; }
log_warn()  { echo "[$(date '+%Y-%m-%d %H:%M:%S')] [WARN]  [$DEPLOYMENT_ID] $1" >&2; }
log_error() { echo "[$(date '+%Y-%m-%d %H:%M:%S')] [ERROR] [$DEPLOYMENT_ID] $1" >&2; }

validate_args() {
  while [ "$#" -gt 0 ]; do
    name="$1"
    value="$2"
    shift 2
    if [ -z "$value" ]; then
      log_error "Missing required argument: $name"
      exit 1
    fi
  done
}

# The address app ports are published on: APP_BIND_HOST, default 127.0.0.1 (only this machine can reach the apps;
# their domains, nginx and the tunnel all connect locally). Printed ready for `docker run -p` (IPv6 in brackets).
# Returns 1 unless it is an IP address Docker accepts (no leading zeros, well-formed IPv6), so a typo is caught here,
# before deploy.sh or rollback.sh touch a container, instead of failing at `docker run` after the old one is gone.
app_bind_host() {
  local h="${APP_BIND_HOST:-127.0.0.1}" octet='(25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])'
  if [[ "$h" =~ ^$octet\.$octet\.$octet\.$octet$ ]]; then
    echo "$h"; return 0
  elif is_ipv6 "$h"; then
    echo "[$h]"; return 0
  fi
  log_error "APP_BIND_HOST must be an IP address like 127.0.0.1 (got: $h)"
  return 1
}

# Plain IPv6 (no zone, no embedded IPv4): groups of 1-4 hex digits, 8 of them, or fewer with exactly one "::".
is_ipv6() {
  local h="$1" group groups=() count=0
  [[ "$h" =~ ^[0-9a-fA-F:]+$ && "$h" == *:* && "$h" != *:::* ]] || return 1
  [[ "${h/::/}" != *::* ]] || return 1                                  # at most one "::"
  [[ "$h" != :* || "$h" == ::* ]] && [[ "$h" != *: || "$h" == *:: ]] || return 1   # a lone ":" only inside "::"
  IFS=: read -r -a groups <<< "$h"
  for group in "${groups[@]}"; do
    [ -z "$group" ] && continue
    [ "${#group}" -le 4 ] || return 1
    count=$((count + 1))
  done
  if [[ "$h" == *::* ]]; then [ "$count" -le 7 ]; else [ "$count" -eq 8 ]; fi
}

# Hardened `docker run` options shared by deploy.sh and rollback.sh, so a rolled-back
# container gets the same env file, limits and security settings as a normal deploy.
# Usage: build_run_opts NAME HOST_PORT CONTAINER_PORT [ENV_FILE]
#        docker run "${RUN_OPTS[@]}" IMAGE
build_run_opts() {
  local name="$1" host_port="$2" container_port="$3" env_file="${4:-}" bind
  bind="$(app_bind_host)" || return 1
  RUN_OPTS=(-d --restart unless-stopped -p "$bind:$host_port:$container_port" --name "$name"
    --memory="512m" --cpus="1.0"
    --security-opt=no-new-privileges:true
    --cap-drop=ALL --cap-add=NET_BIND_SERVICE
    --user=1000:1000
    --tmpfs /var/cache/nginx:uid=1000,gid=1000,size=32M
    --tmpfs /var/run:uid=1000,gid=1000,size=16M
    --tmpfs /tmp:uid=1000,gid=1000,size=64M)
  if [ "${APP_READ_ONLY:-0}" = "1" ]; then
    RUN_OPTS+=(--read-only)
  fi
  if [ -n "${APP_SECCOMP_PROFILE:-}" ] && [ -f "$APP_SECCOMP_PROFILE" ]; then
    RUN_OPTS+=(--security-opt="seccomp=$APP_SECCOMP_PROFILE")
  fi
  if [ -n "$env_file" ] && [ -f "$env_file" ] && [ -r "$env_file" ]; then
    RUN_OPTS+=(--env-file "$env_file")
  fi
}

# Succeeds unless a container of this name exists that Homeport did not make (same rule as src/services/containerGuard.js):
# an app must never replace or remove another program's container that happens to have its name.
# A helper container (canary, preview) runs the image of its app: name the app as the second argument.
container_is_ours() {
  local info app="${2:-$1}"
  info=$(docker container inspect --format '{{index .Config.Labels "sentinel.managed"}}|{{.Config.Image}}' "$1" 2>/dev/null) || return 0
  [ -n "$info" ] || return 0
  case "$info" in "true|"*) return 0 ;; esac
  # What the last deploys of this app started (only deploy.sh and rollback.sh write these files)
  { cat "$REPOS_DIR/$app/active_image.txt" "$REPOS_DIR/$app"/previews/*/image.txt 2>/dev/null || true; } | grep -qxF -- "${info#*|}" && return 0
  case "${info#*|}" in "$(echo "$app" | tr '[:upper:]' '[:lower:]'):deploy-$app-"*) return 0 ;; esac
  return 1
}

# The folder an app is built from: its checkout, or the folder of it named by APP_ROOT_DIR (one repository, several apps).
# Fails when that folder does not exist or leads out of the checkout (a link).
# Usage: DIR=$(app_source_dir REPO_NAME)
app_source_dir() {
  local root dir
  root=$(cd "$REPOS_DIR/$1/${SOURCE_SUBDIR:-source}" 2>/dev/null && pwd -P) || return 1
  [ -n "${APP_ROOT_DIR:-}" ] || { echo "$root"; return 0; }
  dir=$(cd "$root/$APP_ROOT_DIR" 2>/dev/null && pwd -P) || return 1
  case "$dir/" in "$root/"*) echo "$dir" ;; *) return 1 ;; esac
}

# Remove a leftover helper container of an app, but never somebody else's that has the same name.
remove_helper() {
  container_is_ours "$1" "$REPO_NAME" || { log_warn "The container $1 is not Homeport's: it is left alone"; return 1; }
  docker rm -f "$1" >/dev/null 2>&1 || true
}

# Prints a free TCP port on localhost (20000-29999), or nothing if none is found in 50 tries.
# Used by Safe Rollout for the candidate container.
find_free_port() {
  local i p
  for i in $(seq 1 50); do
    p=$((20000 + RANDOM % 10000))
    if ! (exec 3<>"/dev/tcp/127.0.0.1/$p") 2>/dev/null; then
      echo "$p"
      return 0
    fi
  done
  return 1
}

_build_json() {
  local s="$1" r="${2:-}" c="${3:-}"
  if command -v jq >/dev/null 2>&1; then
    jq -n --arg s "$s" --arg r "$r" --arg c "$c" \
      '{state: $s} + (if $r != "" then {failure_reason: $r} else {} end) + (if $c != "" then {commit_hash: $c} else {} end)' 2>/dev/null
  elif command -v python3 >/dev/null 2>&1; then
    STATE="$s" REASON="$r" COMMIT="$c" python3 -c "import os,json,sys; d={'state':os.environ['STATE']}; (os.environ['REASON'] and d.update(failure_reason=os.environ['REASON'])); (os.environ['COMMIT'] and d.update(commit_hash=os.environ['COMMIT'])); sys.stdout.write(json.dumps(d))" 2>/dev/null
  fi
}

# Where the Pre-flight Guard leaves the failure reason of a blocked deploy for pipeline.sh (bug #3).
# Usage: preflight_reason_file REPO_NAME DEPLOYMENT_ID
preflight_reason_file() {
  echo "$REPOS_DIR/$1/preflight/$2.reason.txt"
}

update_state() {
  state="$1"
  failure_reason="${2:-}"
  commit_hash="${3:-}"
  if [ -n "${BACKEND_URL:-}" ] && [ -n "${HOMEPORT_API_KEY:-}" ] && [ -n "${DEPLOYMENT_ID:-}" ]; then
    json_data=$(_build_json "$state" "$failure_reason" "$commit_hash")
    if [ -z "$json_data" ]; then
      log_error "Failed to build JSON payload for update_state"
      return
    fi
    http_code=$(curl -s -o /dev/null -w "%{http_code}" -X PATCH "$BACKEND_URL/deployments/$DEPLOYMENT_ID/state" \
      -H "Content-Type: application/json" \
      -H "x-api-key: $HOMEPORT_API_KEY" \
      -d "$json_data" || true)
    if [ "$http_code" != "200" ]; then
      log_warn "update_state ($state) returned HTTP $http_code"
    fi
  fi
}
