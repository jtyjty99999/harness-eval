#!/usr/bin/env bash
set -euo pipefail
WORKSPACE_DIR="${1:-$(pwd)}"
MERGE_SHA="df39d621ab72383e474bcb0b1f9720e0e85edbc0"
cd "$WORKSPACE_DIR"

git checkout "$MERGE_SHA" -- \
  "application/src/test/java/run/halo/app/security/authentication/rememberme/PersistentTokenBasedRememberMeServicesTest.java"

./gradlew :application:test -x generateGitProperties \
  --tests 'run.halo.app.security.authentication.rememberme.PersistentTokenBasedRememberMeServicesTest'
echo "[VERIFY] D3-1 PASS"
