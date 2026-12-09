#!/usr/bin/env bash
set -euo pipefail
WORKSPACE_DIR="${1:-$(pwd)}"
MERGE_SHA="5e7855aac11eca2ee040ceb40ac238cb2f75d91f"
cd "$WORKSPACE_DIR"

TEST_FILES=(
  "application/src/test/java/run/halo/app/content/impl/PostServiceImplTest.java"
  "application/src/test/java/run/halo/app/content/impl/SinglePageServiceImplTest.java"
  "application/src/test/java/run/halo/app/core/endpoint/console/PostEndpointTest.java"
  "application/src/test/java/run/halo/app/core/endpoint/console/SinglePageEndpointTest.java"
)
for tf in "${TEST_FILES[@]}"; do
  git checkout "$MERGE_SHA" -- "$tf"
done

echo "[STAGE 1] Service tests"
./gradlew :application:test -x generateGitProperties \
  --tests 'run.halo.app.content.impl.PostServiceImplTest' \
  --tests 'run.halo.app.content.impl.SinglePageServiceImplTest'

echo "[STAGE 2] Console Endpoint tests"
./gradlew :application:test -x generateGitProperties \
  --tests 'run.halo.app.core.endpoint.console.PostEndpointTest' \
  --tests 'run.halo.app.core.endpoint.console.SinglePageEndpointTest'

echo "[STAGE 3] Frontend typecheck"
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
pnpm --pm-on-fail=ignore -C ui typecheck
echo "[VERIFY] D4-1 PASS"
