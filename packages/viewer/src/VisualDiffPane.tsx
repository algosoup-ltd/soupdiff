import { useEffect, useRef, useState } from "react";
import * as pdfjsLib from "pdfjs-dist/legacy/build/pdf.mjs";
import { ChevronLeft, ChevronRight, Layers, Pause, Play, SlidersHorizontal } from "lucide-react";

export type VisualSubMode = "xor" | "onion" | "flicker";

export interface VisualDiffPaneProps {
  pdfA: Uint8Array | null;
  pdfB: Uint8Array | null;
  fileNameA: string;
  fileNameB: string;
  subMode: Exclude<VisualSubMode, "xor">;
  zoom: number;
}

let workerConfigured = false;
function ensurePdfWorker(): void {
  if (workerConfigured) return;
  try {
    pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(
      "pdfjs-dist/legacy/build/pdf.worker.min.mjs",
      import.meta.url,
    ).toString();
    workerConfigured = true;
  } catch {
    // Inline fallback
  }
}

/**
 * Interactive single-canvas visual comparator for drawings, print proofs, and layout checks:
 * - Onion-Skin: smooth opacity blend + vertical split-curtain wipe between v1 and v2.
 * - Flicker: blink comparator toggling v1 <-> v2 at 2 Hz (or manual step) on the exact pixel grid.
 */
export function VisualDiffPane({
  pdfA,
  pdfB,
  fileNameA,
  fileNameB,
  subMode,
  zoom,
}: VisualDiffPaneProps) {
  const [pageNum, setPageNum] = useState(1);
  const [totalPagesA, setTotalPagesA] = useState(0);
  const [totalPagesB, setTotalPagesB] = useState(0);
  const [opacityB, setOpacityB] = useState(0.5);
  const [splitPct, setSplitPct] = useState(100);
  const [flickerPlaying, setFlickerPlaying] = useState(true);
  const [flickerSide, setFlickerSide] = useState<"A" | "B">("B");
  const [canvasCssSize, setCanvasCssSize] = useState<{ w: number; h: number }>({ w: 595, h: 842 });
  const [error, setError] = useState<string | null>(null);

  const canvasARef = useRef<HTMLCanvasElement | null>(null);
  const canvasBRef = useRef<HTMLCanvasElement | null>(null);
  const docARef = useRef<pdfjsLib.PDFDocumentProxy | null>(null);
  const docBRef = useRef<pdfjsLib.PDFDocumentProxy | null>(null);
  const [docsReadyTick, setDocsReadyTick] = useState(0);

  const maxPages = Math.max(1, totalPagesA, totalPagesB);

  useEffect(() => {
    ensurePdfWorker();
    let cancelled = false;

    async function load() {
      setError(null);
      if (docARef.current) {
        await docARef.current.destroy().catch(() => undefined);
        docARef.current = null;
      }
      if (docBRef.current) {
        await docBRef.current.destroy().catch(() => undefined);
        docBRef.current = null;
      }
      if (!pdfA || !pdfB) return;

      try {
        const [dA, dB] = await Promise.all([
          pdfjsLib.getDocument({
            data: pdfA.slice(),
            useWorkerFetch: false,
            isEvalSupported: false,
            verbosity: pdfjsLib.VerbosityLevel.ERRORS,
          }).promise,
          pdfjsLib.getDocument({
            data: pdfB.slice(),
            useWorkerFetch: false,
            isEvalSupported: false,
            verbosity: pdfjsLib.VerbosityLevel.ERRORS,
          }).promise,
        ]);
        if (cancelled) {
          await Promise.allSettled([dA.destroy(), dB.destroy()]);
          return;
        }
        docARef.current = dA;
        docBRef.current = dB;
        setTotalPagesA(dA.numPages);
        setTotalPagesB(dB.numPages);
        setPageNum(1);
        setDocsReadyTick((t) => t + 1);
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : "Failed to load PDFs for visual comparison.");
        }
      }
    }

    void load();
    return () => {
      cancelled = true;
    };
  }, [pdfA, pdfB]);

  useEffect(() => {
    if (subMode !== "flicker" || !flickerPlaying) return;
    const id = window.setInterval(() => {
      setFlickerSide((s) => (s === "A" ? "B" : "A"));
    }, 520);
    return () => window.clearInterval(id);
  }, [subMode, flickerPlaying]);

  useEffect(() => {
    const dA = docARef.current;
    const dB = docBRef.current;
    const cA = canvasARef.current;
    const cB = canvasBRef.current;
    if (!dA || !dB || !cA || !cB) return;

    let cancelled = false;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const activeTasks: Array<{ cancel: () => void }> = [];

    async function paint() {
      const pA = pageNum <= dA!.numPages ? await dA!.getPage(pageNum) : null;
      const pB = pageNum <= dB!.numPages ? await dB!.getPage(pageNum) : null;
      if (cancelled) return;
      if (!pA && !pB) return;

      // Astra #12: Size shared visual stage to the UNION of both page viewports so a landscape
      // baseline paired with a narrower portrait revision never clips baseline-only content!
      const cssVpA = pA ? pA.getViewport({ scale: zoom }) : null;
      const cssVpB = pB ? pB.getViewport({ scale: zoom }) : null;
      const unionCssW = Math.round(Math.max(cssVpA?.width ?? 0, cssVpB?.width ?? 0));
      const unionCssH = Math.round(Math.max(cssVpA?.height ?? 0, cssVpB?.height ?? 0));
      const unionRenderW = Math.round(unionCssW * dpr);
      const unionRenderH = Math.round(unionCssH * dpr);
      setCanvasCssSize({ w: unionCssW, h: unionCssH });

      const drawOne = async (
        page: pdfjsLib.PDFPageProxy | null,
        canvas: HTMLCanvasElement,
        missingLabel: string,
      ) => {
        canvas.width = unionRenderW;
        canvas.height = unionRenderH;
        canvas.style.width = `${unionCssW}px`;
        canvas.style.height = `${unionCssH}px`;
        const ctx = canvas.getContext("2d");
        if (!ctx) return;
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        if (!page) {
          ctx.fillStyle = "rgba(185, 28, 28, 0.08)";
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.fillStyle = "#b91c1c";
          ctx.font = `${Math.round(14 * dpr)}px ui-monospace, monospace`;
          ctx.fillText(missingLabel, Math.round(24 * dpr), Math.round(48 * dpr));
          return;
        }
        const vp = page.getViewport({ scale: zoom * dpr });
        const task = page.render({ canvasContext: ctx, viewport: vp });
        activeTasks.push(task);
        try {
          await task.promise;
        } catch (err) {
          if (err && typeof err === "object" && (err as { name?: string }).name === "RenderingCancelledException") {
            return;
          }
          throw err;
        }
      };

      await Promise.all([
        drawOne(pA, cA!, `Page ${pageNum} not present in ${fileNameA}`),
        drawOne(pB, cB!, `Page ${pageNum} not present in ${fileNameB}`),
      ]);
    }

    void paint();
    return () => {
      cancelled = true;
      for (const t of activeTasks) t.cancel();
    };
  }, [pageNum, zoom, docsReadyTick, fileNameA, fileNameB]);

  const effectiveOpacityB =
    subMode === "onion" ? opacityB : flickerSide === "B" ? 1 : 0;

  return (
    <div className="sd-pane" style={{ borderRight: "none" }}>
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "10px",
          padding: "8px 16px",
          borderBottom: "1px solid var(--sd-hairline)",
          background: "var(--sd-surface)",
          minHeight: "42px",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap" }}>
          <span className="sd-badge sd-badge-neutral">
            {subMode === "onion" ? <Layers size={11} /> : <SlidersHorizontal size={11} />}
            {subMode === "onion" ? "ONION-SKIN OVERLAY" : "BLINK / FLICKER"}
          </span>

          <div style={{ display: "inline-flex", alignItems: "center", gap: "4px" }}>
            <button
              type="button"
              className="sd-btn"
              style={{ padding: "3px 6px" }}
              disabled={pageNum <= 1}
              onClick={() => setPageNum((p) => Math.max(1, p - 1))}
              aria-label="Previous page"
            >
              <ChevronLeft size={13} />
            </button>
            <span className="sd-mono" style={{ fontSize: "11.5px", padding: "0 6px" }}>
              Page {pageNum} / {maxPages}
            </span>
            <button
              type="button"
              className="sd-btn"
              style={{ padding: "3px 6px" }}
              disabled={pageNum >= maxPages}
              onClick={() => setPageNum((p) => Math.min(maxPages, p + 1))}
              aria-label="Next page"
            >
              <ChevronRight size={13} />
            </button>
          </div>
        </div>

        {subMode === "onion" ? (
          <div style={{ display: "flex", alignItems: "center", gap: "14px", flexWrap: "wrap" }}>
            <label className="sd-mono" style={{ display: "inline-flex", alignItems: "center", gap: "6px", fontSize: "11.5px" }}>
              <span>v2 Opacity {Math.round(opacityB * 100)}%</span>
              <input
                type="range"
                min={0}
                max={100}
                value={Math.round(opacityB * 100)}
                onChange={(e) => setOpacityB(Number(e.target.value) / 100)}
                style={{ width: "110px", accentColor: "var(--sd-ink)" }}
              />
            </label>
            <label className="sd-mono" style={{ display: "inline-flex", alignItems: "center", gap: "6px", fontSize: "11.5px" }}>
              <span>Wipe {splitPct}%</span>
              <input
                type="range"
                min={0}
                max={100}
                value={splitPct}
                onChange={(e) => setSplitPct(Number(e.target.value))}
                style={{ width: "110px", accentColor: "var(--sd-ink)" }}
              />
            </label>
          </div>
        ) : (
          <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
            <span
              className={`sd-badge ${flickerSide === "A" ? "sd-badge-del" : "sd-badge-add"}`}
              style={{ minWidth: "96px", justifyContent: "center" }}
            >
              Showing {flickerSide === "A" ? "v1 (Base)" : "v2 (Rev)"}
            </span>
            <button
              type="button"
              className={`sd-btn ${flickerPlaying ? "sd-btn-active" : ""}`}
              style={{ padding: "4px 10px", fontSize: "11.5px" }}
              onClick={() => setFlickerPlaying((p) => !p)}
            >
              {flickerPlaying ? <Pause size={12} /> : <Play size={12} />}
              {flickerPlaying ? "Pause Blink" : "Auto Blink"}
            </button>
            <button
              type="button"
              className="sd-btn"
              style={{ padding: "4px 10px", fontSize: "11.5px" }}
              onClick={() => {
                setFlickerPlaying(false);
                setFlickerSide((s) => (s === "A" ? "B" : "A"));
              }}
            >
              Step A ↔ B
            </button>
          </div>
        )}
      </div>

      <div className="sd-pane-scroll sd-dot-grid">
        {error ? (
          <div style={{ color: "var(--sd-del)", fontSize: "13px" }}>{error}</div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: "8px" }}>
            <div
              className="sd-page-card"
              style={{
                width: `${canvasCssSize.w}px`,
                height: `${canvasCssSize.h}px`,
                overflow: "hidden",
              }}
            >
              <canvas ref={canvasARef} style={{ display: "block" }} />
              <canvas
                ref={canvasBRef}
                style={{
                  position: "absolute",
                  inset: 0,
                  opacity: effectiveOpacityB,
                  clipPath:
                    subMode === "onion" && splitPct < 100
                      ? `inset(0 ${100 - splitPct}% 0 0)`
                      : undefined,
                  transition: subMode === "flicker" ? "opacity 60ms linear" : undefined,
                  pointerEvents: "none",
                }}
              />
              {subMode === "onion" && splitPct > 0 && splitPct < 100 && (
                <div
                  style={{
                    position: "absolute",
                    top: 0,
                    bottom: 0,
                    left: `${splitPct}%`,
                    width: "2px",
                    background: "var(--sd-ink)",
                    boxShadow: "0 0 0 1px rgba(255,255,255,0.7)",
                    pointerEvents: "none",
                  }}
                />
              )}
            </div>
            <div className="sd-mono" style={{ fontSize: "11px", color: "var(--sd-quiet)" }}>
              v1: {fileNameA} ({totalPagesA}p) · v2: {fileNameB} ({totalPagesB}p)
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
