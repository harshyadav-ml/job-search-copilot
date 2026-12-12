#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"

cd "${REPO_ROOT}"

echo "Checking contract drift..."
npm run contracts:build
npm run contracts:jsonschema
bash "${REPO_ROOT}/scripts/generate-pydantic.sh"

if ! git diff --exit-code packages/contracts; then
    echo "ERROR: Contract drift detected! packages/contracts has uncommitted changes." >&2
    echo "Run 'npm run contracts:build' and commit the result." >&2
    exit 1
fi

echo "Contract check passed! No drift detected."
