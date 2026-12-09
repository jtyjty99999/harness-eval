#!/usr/bin/env bash
set -euo pipefail
# Harbor-compatible readonly verifier for D1-1
WORKSPACE_DIR="${1:-$(pwd)}"
cd "$WORKSPACE_DIR"
if [[ -n "$(git status --porcelain)" ]]; then
  echo "[FAIL] Readonly task D1-1 modified workspace files"
  exit 1
fi
echo "[VERIFY] Workspace clean; rubric & file:symbol verification delegated to platform evaluator."
