#!/usr/bin/env bash
set -euo pipefail
WORKSPACE_DIR="${1:-$(pwd)}"
MERGE_SHA="d147c88153"
cd "$WORKSPACE_DIR"

git checkout "$MERGE_SHA" -- \
  "ui/console-src/modules/interface/themes/components/preview/__tests__/ThemePreviewModal.spec.ts" \
  "ui/console-src/modules/interface/themes/layouts/__tests__/ThemeLayout.spec.ts"

export npm_config_manage_package_manager_versions=false
export pnpm_config_manage_package_manager_versions=false
export npm_config_verify_deps_before_run=false
export pnpm_config_verify_deps_before_run=false
export npm_config_pm_on_fail=ignore
export pnpm_config_pm_on_fail=ignore
export COREPACK_ENABLE_STRICT=0
if [ ! -d ui/node_modules ]; then
  pnpm --pm-on-fail=ignore -C ui install --prefer-offline --ignore-scripts
fi
pnpm --pm-on-fail=ignore -C ui build:packages
pnpm --pm-on-fail=ignore -C ui test:unit --run \
  console-src/modules/interface/themes/components/preview/__tests__/ThemePreviewModal.spec.ts \
  console-src/modules/interface/themes/layouts/__tests__/ThemeLayout.spec.ts
pnpm --pm-on-fail=ignore -C ui typecheck
echo "[VERIFY] D3-2 PASS"
