set shell := ["bash", "-euo", "pipefail", "-c"]

# Build all packages and the local labs demo
build:
  pnpm build

# Run core + CLI + MCP Vitest suites
test:
  pnpm test

# Regenerate the 11 deterministic real-PDF demo pairs into apps/labs-demo/public/samples
samples:
  pnpm generate:samples

# Typecheck every workspace package
typecheck:
  pnpm typecheck

# Full verification gate: generate samples, build all packages, typecheck, test
verify: samples build typecheck test

# Start the self-contained local labs.algosoup.ai/soupdiff preview server
dev port="4173":
  pnpm --filter @algosoup/soupdiff-labs-demo dev -- --port {{port}} --strictPort

# Run the CLI against two PDF files
cli fileA fileB *args:
  node packages/cli/dist/bin.js "{{fileA}}" "{{fileB}}" {{args}}

# Run reproducible 11-pair demo ground-truth Precision / Recall / F1 evaluation
bench: build
  pnpm exec tsx benchmarks/demo/runBench.ts

eval: bench

# Score soupdiff head-to-head against OSS rivals JSON output on the 11 demo pairs
bench-oss rivals_json: build
  pnpm exec tsx benchmarks/demo/compareOss.ts "{{rivals_json}}"

# Generate & run the 24-archetype, 321-edit, 4-producer whitepaper benchmark corpus
bench-whitepaper: build
  pnpm exec tsx benchmarks/whitepaper/generateCorpus.ts
  pnpm exec tsx benchmarks/whitepaper/runWhitepaperBench.ts
