#!/usr/bin/env bash
set -euo pipefail
WORKSPACE_DIR="${1:-$(pwd)}"
MERGE_SHA="cd7a837aa7ca08091c8c352fe7bcf09bbfae3537"
cd "$WORKSPACE_DIR"

git checkout "$MERGE_SHA" -- \
  "ui/packages/components/src/components/badge/__tests__/Badge.spec.ts" \
  "ui/packages/components/src/components/filter/__tests__/FilterBarItem.spec.ts" \
  "ui/packages/components/src/components/tabs/__tests__/Tabbar.spec.ts"

pnpm -C ui test:unit --run \
  packages/components/src/components/badge/__tests__/Badge.spec.ts \
  packages/components/src/components/filter/__tests__/FilterBarItem.spec.ts \
  packages/components/src/components/tabs/__tests__/Tabbar.spec.ts
pnpm -C ui typecheck
echo "[VERIFY] D4-2 PASS"
