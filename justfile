set shell := ["bash", "-euo", "pipefail", "-c"]

# Build all packages and the local labs demo
build:
  pnpm build

# Run core + CLI + MCP Vitest suites (incl. Astra regressions & strict scorer self-tests)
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

# Run v1.0 strict occurrence-level benchmark (LibreOffice baked PDFs, real public identities, safety, PPTX)
bench-v1: build
  pnpm exec tsx benchmarks/bench-v1/runBenchV1.ts

# Out-of-monorepo pnpm pack tarball installation smoke test
smoke-pack: build
  node scripts/smokePackTest.mjs

# Headless Chromium E2E & zero-egress verification (incl. real local WASM OCR)
e2e-browser: build
  node scripts/e2eZeroEgress.mjs

# Start the self-contained local soupdiff preview server (www.algosoup.ai/soupdiff)
dev port="4173":
  pnpm --filter @algosoup/soupdiff-labs-demo dev -- --port {{port}} --strictPort

# Run the CLI against two documents (PDF, DOCX, PPTX, or DOCX<->PDF)
cli fileA fileB *args:
  node packages/cli/dist/bin.js "{{fileA}}" "{{fileB}}" {{args}}

# Run reproducible 11-pair dev demo regression check (fails closed on missing fixtures or FN > 0)
bench: build
  pnpm exec tsx benchmarks/demo/runBench.ts

eval: bench
