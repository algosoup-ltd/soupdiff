set shell := ["bash", "-euo", "pipefail", "-c"]

# Build all packages and the labs demo
build:
  pnpm build

# Run core + CLI + MCP test suites
test:
  pnpm test

# Regenerate the 5 deterministic real-PDF demo pairs into apps/labs-demo/public/samples
samples:
  pnpm generate:samples

# Typecheck every workspace package
typecheck:
  pnpm typecheck

# Full verification gate: generate samples, build all packages, typecheck, test
verify: samples build typecheck test

# Start the self-contained labs.algosoup.ai/soupdiff preview server
dev port="4173":
  pnpm --filter @algosoup/soupdiff-labs-demo dev -- --port {{port}} --strictPort

# Run the CLI against two PDF files
cli fileA fileB *args:
  node packages/cli/dist/bin.js "{{fileA}}" "{{fileB}}" {{args}}

# Run reproducible ground-truth Precision / Recall / F1 evaluation vs naive baseline
bench: build
  pnpm exec tsx benchmarks/runBench.ts

eval: bench

# Score soupdiff head-to-head against OSS rivals JSON output (kdyy88/diff, JoshData/pdf-diff, vslavik/diff-pdf)
bench-oss rivals_json: build
  pnpm exec tsx benchmarks/compareOss.ts "{{rivals_json}}"

# Generate & run the 24-archetype, 321-edit, 4-producer whitepaper benchmark corpus
bench-whitepaper: build
  pnpm exec tsx benchmarks/whitepaper/generateCorpus.ts
  pnpm exec tsx benchmarks/whitepaper/runWhitepaperBench.ts
