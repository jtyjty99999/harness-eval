#!/usr/bin/env bash
set -euo pipefail
WORKSPACE_DIR="${1:-$(pwd)}"
MERGE_SHA="d147c88153"
cd "$WORKSPACE_DIR"

git checkout "$MERGE_SHA" -- \
  "ui/console-src/modules/interface/themes/components/preview/__tests__/ThemePreviewModal.spec.ts" \
  "ui/console-src/modules/interface/themes/layouts/__tests__/ThemeLayout.spec.ts"

pnpm -C ui test:unit --run \
  console-src/modules/interface/themes/components/preview/__tests__/ThemePreviewModal.spec.ts \
  console-src/modules/interface/themes/layouts/__tests__/ThemeLayout.spec.ts
pnpm -C ui typecheck
echo "[VERIFY] D3-2 PASS"
