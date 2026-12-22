#!/bin/bash
set -euo pipefail
. ./common.sh

REPO_NAME="${1:-}"
DEPLOYMENT_ID="${2:-}"

validate_args "REPO_NAME" "$REPO_NAME" "DEPLOYMENT_ID" "$DEPLOYMENT_ID"

GUARD_MODE="${GUARD_MODE:-warn}"
case "$GUARD_MODE" in
    off)
        log_info "Pre-flight Guard is off (GUARD_MODE=off)"
        exit 0
        ;;
    warn|block) ;;
    *)
        log_warn "Unknown GUARD_MODE '$GUARD_MODE' — using warn"
        GUARD_MODE="warn"
        ;;
esac

if [[ "$(echo "$REPO_NAME" | tr '[:upper:]' '[:lower:]')" =~ ^(homeport|sentinel)$ ]]; then
    export GUARD_REQUIRE_DOCKERFILE=0
    if [ "$GUARD_MODE" = "block" ]; then
        log_info "Homeport self-deploy: Pre-flight Guard runs in warn mode"
        GUARD_MODE="warn"
    fi
fi

NODE_BIN="${NODE_BIN:-$(command -v node || true)}"
if [ -z "$NODE_BIN" ]; then
    log_warn "node not found — skipping Pre-flight Guard"
    exit 0
fi

SOURCE_DIR=$(app_source_dir "$REPO_NAME") || SOURCE_DIR="$REPOS_DIR/$REPO_NAME/${SOURCE_SUBDIR:-source}"
REPORT_DIR="$REPOS_DIR/$REPO_NAME/preflight"   # NOT deployments/: listAll() parses every .json there
REPORT_FILE="$REPORT_DIR/$DEPLOYMENT_ID.json"
REASON_FILE="$(preflight_reason_file "$REPO_NAME" "$DEPLOYMENT_ID")"   # written only when this run blocks
mkdir -p "$REPORT_DIR"
rm -f "$REASON_FILE"

export GUARD_ENV_FILE="${GUARD_ENV_FILE:-$REPOS_DIR/$REPO_NAME/.env.deployment}"
export GUARD_APP_DIR="$REPOS_DIR/$REPO_NAME"
export GUARD_DEPLOYMENT_ID="$DEPLOYMENT_ID"

log_info "Pre-flight Guard ($GUARD_MODE): scanning $SOURCE_DIR"

OUT_FILE=$(mktemp)
trap 'rm -f "$OUT_FILE"' EXIT

GUARD_RC=0
"$NODE_BIN" ./preflight-cli.js "$SOURCE_DIR" "$REPORT_FILE" "$GUARD_MODE" "$REASON_FILE" > "$OUT_FILE" 2>&1 || GUARD_RC=$?

while IFS= read -r line; do
    log_info "$line"
done < "$OUT_FILE"

exit "$GUARD_RC"
