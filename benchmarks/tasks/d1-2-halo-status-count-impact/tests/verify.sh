#!/usr/bin/env bash
set -euo pipefail
# Harbor-compatible readonly verifier for D1-2 (Ground Truth: PR #10783)
WORKSPACE_DIR="${1:-$(pwd)}"
cd "$WORKSPACE_DIR"
if [[ -n "$(git status --porcelain)" ]]; then
  echo "[FAIL] Readonly task D1-2 modified workspace files"
  exit 1
fi
echo "[VERIFY] Workspace clean; impact Recall/Precision scored against PR #10783 manifest."
