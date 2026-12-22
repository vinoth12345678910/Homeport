#!/bin/bash
set -euo pipefail
. ./common.sh

REPO_NAME="${1:-}"
DEPLOYMENT_ID="${2:-}"
HEALTH_URL="${3:-}"
HOST_PORT="${4:-}"
CONTAINER_PORT="${5:-}"
ENV_FILE="${6:-}"

validate_args "REPO_NAME" "$REPO_NAME" "DEPLOYMENT_ID" "$DEPLOYMENT_ID" "HEALTH_URL" "$HEALTH_URL" "HOST_PORT" "$HOST_PORT" "CONTAINER_PORT" "$CONTAINER_PORT"

log_info "Starting rollback for $REPO_NAME"

if [ -f "$REPOS_DIR/$REPO_NAME/quarantined.txt" ]; then
    log_error "App is quarantined — release it before rolling back"
    update_state "FAILED" "App is quarantined; release it before rolling back"
    exit 1
fi
# Before the broken container is removed: a bad bind address must not leave the app with no container at all.
app_bind_host >/dev/null || { update_state "FAILED" "APP_BIND_HOST must be an IP address like 127.0.0.1"; exit 1; }

update_state "ROLLBACK_STARTED"

REPO_DIR="$REPOS_DIR/$REPO_NAME"
ACTIVE_CONTAINER_FILE="$REPO_DIR/active_container.txt"
ACTIVE_IMAGE_FILE="$REPO_DIR/active_image.txt"
PREVIOUS_IMAGE_FILE="$REPO_DIR/previous_image.txt"

TARGET_IMAGE="${ROLLBACK_TARGET_IMAGE:-}"
if [ -n "$TARGET_IMAGE" ]; then
    # A specific version was requested (per-deployment rollback or a signed rollback link).
    # Never silently fall back to a different version.
    if ! echo "$TARGET_IMAGE" | grep -qE '^[a-z0-9][a-z0-9._/-]*:[A-Za-z0-9_.-]+$'; then
        log_error "Invalid rollback target image"
        update_state "FAILED" "Invalid rollback target image"
        exit 1
    fi
    if ! docker image inspect "$TARGET_IMAGE" > /dev/null 2>&1; then
        log_error "Requested version's image '$TARGET_IMAGE' is no longer available"
        update_state "FAILED" "The requested version's image is no longer available on this server"
        exit 1
    fi
    GOOD_IMG="$TARGET_IMAGE"
else
    if [ ! -f "$PREVIOUS_IMAGE_FILE" ]; then
        log_error "No previous image found — cannot rollback"
        update_state "FAILED" "No previous image for rollback"
        exit 1
    fi
    GOOD_IMG=$(cat "$PREVIOUS_IMAGE_FILE")
fi

if [ ! -f "$ACTIVE_CONTAINER_FILE" ]; then
    log_error "No active container file — cannot determine container to stop"
    update_state "FAILED" "No active container file"
    exit 1
fi
BROKEN_CONTAINER=$(cat "$ACTIVE_CONTAINER_FILE")
if ! container_is_ours "$BROKEN_CONTAINER" "$REPO_NAME"; then
    log_error "The container $BROKEN_CONTAINER is not Sentinel's: it is left alone"
    update_state "FAILED" "This server runs another container called $BROKEN_CONTAINER"
    exit 1
fi

log_info "Rolling back from $BROKEN_CONTAINER to image $GOOD_IMG"

if docker inspect "$BROKEN_CONTAINER" > /dev/null 2>&1; then
    docker rm -f "$BROKEN_CONTAINER" || { update_state "FAILED" "Rollback failed at docker rm"; exit 1; }
else
    log_warn "Container '$BROKEN_CONTAINER' not found — skipping stop/rm"
fi

# Same env file, limits and hardening as a normal deploy (the app needs its secrets to start)
if [ -z "$ENV_FILE" ] && [ -f "$REPO_DIR/.env.deployment" ]; then
    ENV_FILE="$REPO_DIR/.env.deployment"
fi
build_run_opts "$REPO_NAME" "$HOST_PORT" "$CONTAINER_PORT" "$ENV_FILE"
docker run "${RUN_OPTS[@]}" "$GOOD_IMG" || { update_state "FAILED" "Rollback failed at docker run"; exit 1; }
echo "$REPO_NAME" > "$ACTIVE_CONTAINER_FILE" || { update_state "FAILED" "Cannot write active_container_file"; exit 1; }
echo "$GOOD_IMG" > "$ACTIVE_IMAGE_FILE" || { update_state "FAILED" "Cannot write active_image_file"; exit 1; }

./verify.sh "$REPO_NAME" "$DEPLOYMENT_ID" "$HEALTH_URL" || { update_state "FAILED" "Rollback verify failed"; exit 1; }

update_state "ROLLED_BACK"
log_info "Rollback completed"
exit 0