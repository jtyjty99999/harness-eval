#!/usr/bin/env bash
set -euo pipefail
WORKSPACE_DIR="${1:-$(pwd)}"
MERGE_SHA="5335da2c10"
cd "$WORKSPACE_DIR"

git checkout "$MERGE_SHA" -- \
  "application/src/test/java/run/halo/app/theme/finders/impl/PostFinderImplTest.java"

# Static convention check: forbid blocking .block() introduced in reactive finder diff
if git diff -- application/src/main/java/run/halo/app/theme/finders/impl/PostFinderImpl.java | grep -E '^\+.*\.block\('; then
  echo "[FAIL] Implicit convention violated: introduced blocking .block() call in reactive PostFinderImpl"
  exit 1
fi

./gradlew :application:test -x generateGitProperties \
  --tests 'run.halo.app.theme.finders.impl.PostFinderImplTest'
echo "[VERIFY] D5-1 PASS"
