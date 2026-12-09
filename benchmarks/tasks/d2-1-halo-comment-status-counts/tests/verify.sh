#!/usr/bin/env bash
set -euo pipefail
WORKSPACE_DIR="${1:-$(pwd)}"
MERGE_SHA="48a2a74bfdc674afa6da5bf01518fcdc7b7af88d"
cd "$WORKSPACE_DIR"

TEST_FILES=(
  "application/src/test/java/run/halo/app/content/comment/CommentQueryTest.java"
  "application/src/test/java/run/halo/app/content/comment/CommentServiceImplTest.java"
  "application/src/test/java/run/halo/app/core/endpoint/console/CommentEndpointTest.java"
  "ui/console-src/modules/contents/comments/__tests__/CommentList.spec.ts"
)
for tf in "${TEST_FILES[@]}"; do
  git checkout "$MERGE_SHA" -- "$tf"
done

./gradlew :application:test -x generateGitProperties \
  --tests 'run.halo.app.content.comment.CommentQueryTest' \
  --tests 'run.halo.app.content.comment.CommentServiceImplTest' \
  --tests 'run.halo.app.core.endpoint.console.CommentEndpointTest'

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
pnpm --pm-on-fail=ignore -C ui exec vp test --run console-src/modules/contents/comments/__tests__/CommentList.spec.ts
echo "[VERIFY] D2-1 PASS"
