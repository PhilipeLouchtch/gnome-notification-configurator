#!/bin/bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
IMAGE="notification-configurator-screenshots"
OUTPUT="${1:-$ROOT/screenshots}"
SCENES="${SCENES:-all}"

CERTIFICATES=()
if [ -n "${NODE_EXTRA_CA_CERTS:-}" ]; then
  CERTIFICATES=(-v "$NODE_EXTRA_CA_CERTS:/certificates.crt:ro" -e NODE_EXTRA_CA_CERTS=/certificates.crt)
fi

mkdir -p "$OUTPUT"
docker build -t "$IMAGE" "$ROOT/scripts/screenshots"
docker run --rm \
  "${CERTIFICATES[@]}" \
  -e OWNER="$(id -u):$(id -g)" \
  -e SCENES="$SCENES" \
  -v "$ROOT:/src:ro" \
  -v "$OUTPUT:/out" \
  "$IMAGE" /src/scripts/screenshots/container.sh
