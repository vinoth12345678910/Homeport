#!/bin/bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
OUT_DIR="${OUT_DIR:-$ROOT/dist}"
FRONTEND_OUT="${FRONTEND_OUT:-$ROOT/frontend/out}"
VERSION="$(node -p "require('./package.json').version")"
if ! [[ "$VERSION" =~ ^[0-9A-Za-z._-]+$ ]]; then echo "ERROR: invalid version '$VERSION'" >&2; exit 1; fi

if [ "${SKIP_FRONTEND_BUILD:-0}" != "1" ]; then
  echo "Building the dashboard..."
  [ -d frontend/node_modules ] || (cd frontend && npm ci --no-audit --no-fund)
  npm run build --prefix frontend
fi
if [ ! -f "$FRONTEND_OUT/index.html" ]; then
  echo "ERROR: no dashboard build at $FRONTEND_OUT (run 'npm run build:frontend' first)" >&2
  exit 1
fi

STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT
PKG="$STAGE/package"
mkdir -p "$PKG/bin" "$PKG/app/frontend" "$OUT_DIR"

cp -p cli/bin/homeport.js "$PKG/bin/homeport.js"
chmod +x "$PKG/bin/homeport.js"
cp cli/README.md "$PKG/README.md"
[ -f LICENSE ] && cp LICENSE "$PKG/LICENSE"

node -e "
const p = require('./cli/package.json');
p.version = process.argv[1];
p.files = ['bin/', 'app/', 'desktop/', 'README.md', 'LICENSE'];
p.engines = { node: '>=18.0.0' };
require('fs').writeFileSync(process.argv[2], JSON.stringify(p, null, 2) + '\n');
" "$VERSION" "$PKG/package.json"

for item in server.js package.json package-lock.json src scripts control-plane Dockerfile .dockerignore docker; do
  cp -Rp "$item" "$PKG/app/"
done
rm -rf "$PKG/app/control-plane/data"
mkdir -p "$PKG/desktop"
cp -Rp desktop/package.json desktop/main.js desktop/preload.js desktop/lib desktop/renderer "$PKG/desktop/"
cp -Rp "$FRONTEND_OUT" "$PKG/app/frontend/out"
echo "Built by scripts/pack-npm.sh: the dashboard in frontend/out is already built." > "$PKG/app/.homeport-package"
find "$PKG" \( -name '*.bak' -o -name '.DS_Store' -o -name 'node_modules' \) -prune -exec rm -rf {} +

( cd "$PKG" && npm pack --silent --pack-destination "$OUT_DIR" >/dev/null )
echo "Package written: $OUT_DIR/homeport-cloud-$VERSION.tgz"
echo "Install it:      npm install -g $OUT_DIR/homeport-cloud-$VERSION.tgz   then   homeport up"
