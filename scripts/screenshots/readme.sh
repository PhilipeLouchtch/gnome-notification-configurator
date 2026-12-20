#!/bin/bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
OUTPUT="$(mktemp -d)"
trap 'rm -rf "$OUTPUT"' EXIT

SCENES=grouped "$ROOT/scripts/screenshots/run.sh" "$OUTPUT"
cp "$OUTPUT/grouped.png" "$ROOT/assets/grouped-banners.png"
echo "Updated assets/grouped-banners.png"
