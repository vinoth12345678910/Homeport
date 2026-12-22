#!/bin/bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

OUT_DIR="${OUT_DIR:-$ROOT/dist}"
FRONTEND_OUT="${FRONTEND_OUT:-$ROOT/frontend/out}"

if [ -n "${RELEASE_VERSION:-}" ]; then
  VERSION="$RELEASE_VERSION"
else
  PKG_VERSION="$(node -p "require('./package.json').version")"
  GIT_REV="$(git rev-parse --short HEAD 2>/dev/null || echo nogit)"
  VERSION="$PKG_VERSION-$GIT_REV"
fi
if ! [[ "$VERSION" =~ ^[A-Za-z0-9._-]+$ ]]; then
  echo "ERROR: invalid release version '$VERSION' (use letters, digits, dot, dash, underscore)" >&2
  exit 1
fi

if [ "${SKIP_FRONTEND_BUILD:-0}" != "1" ]; then
  echo "Building the dashboard..."
  if [ ! -d frontend/node_modules ]; then
    (cd frontend && npm ci --no-audit --no-fund)
  fi
  npm run build --prefix frontend
fi

if [ ! -f "$FRONTEND_OUT/index.html" ]; then
  echo "ERROR: no dashboard build at $FRONTEND_OUT (run 'npm run build:frontend' first)" >&2
  exit 1
fi

STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT
PKG="$STAGE/homeport"
mkdir -p "$PKG/frontend" "$PKG/repos" "$PKG/data" "$PKG/logs"

for item in server.js package.json package-lock.json ecosystem.config.js nginx.conf .env.example README.md LICENSE src scripts; do
  [ -e "$item" ] && cp -Rp "$item" "$PKG/"
done
find "$PKG/scripts" -name '*.bak' -delete
cp -Rp "$FRONTEND_OUT" "$PKG/frontend/out"

mkdir -p "$OUT_DIR"
ARCHIVE="$OUT_DIR/homeport-$VERSION.tar.gz"
tar -czf "$ARCHIVE" -C "$STAGE" homeport

if command -v sha256sum >/dev/null 2>&1; then
  (cd "$OUT_DIR" && sha256sum "homeport-$VERSION.tar.gz" > "homeport-$VERSION.tar.gz.sha256")
else
  (cd "$OUT_DIR" && shasum -a 256 "homeport-$VERSION.tar.gz" > "homeport-$VERSION.tar.gz.sha256")
fi

echo "Release written: $ARCHIVE"
echo "Checksum:        $ARCHIVE.sha256"
echo "On the server: tar -xzf $(basename "$ARCHIVE") && cd homeport && npm ci --omit=dev && cp .env.example .env && npm run prod"
