#!/usr/bin/env bash
set -euo pipefail
# Reproducibly fetches the 3 CC-BY-4.0 Crosby–micro1 RedlineBench commercial contract
# scenarios (Turn 1 baseline vs Turn 2 attorney redline) from Hugging Face.
OUT="$(cd "$(dirname "$0")" && pwd)/corpus/redlinebench"
mkdir -p "$OUT"
for spec in \
  "s1-t1:redline-s1-t1-g01a" \
  "s1-t2:redline-s1-t2-g01a" \
  "s1-t3:redline-s1-t3-g01a" \
  "s2-t1:redline-s2-t1-g01a" \
  "s2-t2:redline-s2-t2-g01a" \
  "s3-t1:redline-s3-t1-g01a" \
  "s3-t2:redline-s3-t2-g01a"; do
  name="${spec%%:*}"
  task="${spec##*:}"
  curl -fsSL --max-time 30 \
    "https://huggingface.co/datasets/crosbylegal/RedlineBench/resolve/main/tasks/${task}/environment/app/contract.docx" \
    -o "$OUT/${name}.docx"
  echo "Fetched ${name}.docx ($(wc -c < "$OUT/${name}.docx" | tr -d ' ') bytes)"
done
