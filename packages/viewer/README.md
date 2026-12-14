# @algosoup/soupdiff-viewer

Embeddable zero-upload React redline workbench for [soupdiff](https://www.algosoup.ai/soupdiff) — 2-Up side-by-side view with Bezier connectors, Unified Single-PDF mode (`< 1280px`), Visual Diff Onion-Skin/Flicker, `.pptx` & `.docx` panes, Accept/Dispute/Note review triage, and lazy local browser WASM OCR (`0 bytes uploaded`).

Supports React `18` and `19`. Styles are self-contained under `.sd-*` classes via `@algosoup/soupdiff-viewer/tokens.css` (zero Tailwind requirement in host apps).

## Install

```bash
pnpm add @algosoup/soupdiff @algosoup/soupdiff-viewer
# or
npm install @algosoup/soupdiff @algosoup/soupdiff-viewer
```

## Quickstart

```tsx
import { SoupDiffWorkbench } from "@algosoup/soupdiff-viewer";
import "@algosoup/soupdiff-viewer/tokens.css";

export function RedlineView({ bytesV1, bytesV2 }: { bytesV1: Uint8Array; bytesV2: Uint8Array }) {
  return (
    <SoupDiffWorkbench
      pdfA={bytesV1}
      pdfB={bytesV2}
      fileNameA="MSA_v4.pdf"
      fileNameB="MSA_v5.pdf"
      theme="paper"
      ocrAssetBaseUrl="/ocr"
    />
  );
}
```

Pass `ocrAssetBaseUrl` pointing to self-hosted `tesseract.js` worker/WASM/traineddata files for 100% air-gapped client-side OCR.

### Vite + pnpm Note

If your host app uses Vite with strict pnpm hoisting, add `pdfjs-dist` (`^4.10.38`) as a direct dependency and exclude it from Vite dep pre-bundling so PDF.js resolves its Web Worker cleanly in dev mode:

```ts
// vite.config.ts
export default defineConfig({
  optimizeDeps: { exclude: ["pdfjs-dist"] },
  worker: { format: "es" },
});
```

## Links

- Live zero-upload playground & stack integration (Dynamics, SharePoint, ERP, internal platforms): https://www.algosoup.ai/soupdiff
- Source & benchmarks: https://github.com/algosoup-ltd/soupdiff
- License: Apache-2.0 (Copyright 2026 Algosoup Ltd)
