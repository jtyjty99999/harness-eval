#!/usr/bin/env bash
set -euo pipefail
WORKSPACE_DIR="${1:-$(pwd)}"
MERGE_SHA="916639173f3bc179c01b8fec37e5d05c6ca1ed45"
cd "$WORKSPACE_DIR"

git checkout "$MERGE_SHA" -- \
  "ui/src/formkit/inputs/iconify/__tests__/sanitize-icon-svg.spec.ts" \
  "ui/src/formkit/inputs/iconify/__tests__/iconify-rendering.spec.ts"

export npm_config_manage_package_manager_versions=false
export pnpm_config_manage_package_manager_versions=false
export npm_config_verify_deps_before_run=false
export pnpm_config_verify_deps_before_run=false
export npm_config_pm_on_fail=ignore
export pnpm_config_pm_on_fail=ignore
if [ ! -d ui/node_modules ]; then
  pnpm --pm-on-fail=ignore -C ui install --prefer-offline --ignore-scripts
fi
pnpm --pm-on-fail=ignore -C ui build:packages
pnpm --pm-on-fail=ignore -C ui exec vp test --run \
  src/formkit/inputs/iconify/__tests__/sanitize-icon-svg.spec.ts \
  src/formkit/inputs/iconify/__tests__/iconify-rendering.spec.ts
pnpm --pm-on-fail=ignore -C ui typecheck
echo "[VERIFY] D5-2 PASS"
