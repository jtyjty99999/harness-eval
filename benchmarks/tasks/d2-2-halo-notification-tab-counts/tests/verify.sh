#!/usr/bin/env bash
set -euo pipefail
WORKSPACE_DIR="${1:-$(pwd)}"
MERGE_SHA="3af789b211"
cd "$WORKSPACE_DIR"

TEST_FILES=(
  "application/src/test/java/run/halo/app/notification/DefaultNotificationServiceTest.java"
  "application/src/test/java/run/halo/app/notification/endpoint/UserNotificationEndpointTest.java"
)
for tf in "${TEST_FILES[@]}"; do
  git checkout "$MERGE_SHA" -- "$tf"
done

./gradlew :application:test -x generateGitProperties \
  --tests 'run.halo.app.notification.DefaultNotificationServiceTest' \
  --tests 'run.halo.app.notification.endpoint.UserNotificationEndpointTest'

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
echo "[VERIFY] D2-2 PASS"
