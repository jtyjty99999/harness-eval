#!/usr/bin/env bash
set -euo pipefail
WORKSPACE_DIR="${1:-$(pwd)}"
MERGE_SHA="cd7a837aa7ca08091c8c352fe7bcf09bbfae3537"
cd "$WORKSPACE_DIR"

git checkout "$MERGE_SHA" -- \
  "ui/packages/components/src/components/badge/__tests__/Badge.spec.ts" \
  "ui/packages/components/src/components/filter/__tests__/FilterBarItem.spec.ts" \
  "ui/packages/components/src/components/tabs/__tests__/Tabbar.spec.ts"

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
  packages/components/src/components/badge/__tests__/Badge.spec.ts \
  packages/components/src/components/filter/__tests__/FilterBarItem.spec.ts \
  packages/components/src/components/tabs/__tests__/Tabbar.spec.ts
pnpm --pm-on-fail=ignore -C ui typecheck
echo "[VERIFY] D4-2 PASS"
