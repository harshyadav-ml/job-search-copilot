#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"

if [ -x "${REPO_ROOT}/.venv/bin/datamodel-codegen" ]; then
    CODEGEN="${REPO_ROOT}/.venv/bin/datamodel-codegen"
elif command -v datamodel-codegen >/dev/null 2>&1; then
    CODEGEN="datamodel-codegen"
else
    echo "Error: datamodel-codegen not found. Install it with 'pip install datamodel-code-generator' or create .venv" >&2
    exit 1
fi

"${CODEGEN}" \
    --input "${REPO_ROOT}/packages/contracts/jsonschema/all.json" \
    --input-file-type jsonschema \
    --output "${REPO_ROOT}/packages/contracts/pydantic/models.py" \
    --output-model-type pydantic_v2.BaseModel \
    --disable-timestamp

echo "Pydantic models generated successfully at packages/contracts/pydantic/models.py"
