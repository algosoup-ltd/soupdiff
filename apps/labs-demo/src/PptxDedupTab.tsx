import { useCallback, useEffect, useState } from "react";
import { CheckCircle2, Download, Layers, Sparkles, Upload } from "lucide-react";
import {
  deduplicatePptx,
  extractPptxDeck,
  type PptxDeduplicationResult,
  type SlideDeckModel,
} from "@algosoup/soupdiff";

const BASE = import.meta.env.BASE_URL.endsWith("/")
  ? import.meta.env.BASE_URL
  : `${import.meta.env.BASE_URL}/`;

export function PptxDedupTab() {
  const [fileName, setFileName] = useState<string>("lecture-buildup-v2.pptx");
  const [deck, setDeck] = useState<SlideDeckModel | null>(null);
  const [result, setResult] = useState<PptxDeduplicationResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);

  const processPptxBytes = useCallback((name: string, bytes: Uint8Array) => {
    setError(null);
    setFileName(name);
    try {
      const parsed = extractPptxDeck(bytes);
      const dedup = deduplicatePptx(bytes);
      setDeck(parsed);
      setResult(dedup);
    } catch (err) {
      setDeck(null);
      setResult(null);
      setError(
        err instanceof Error
          ? err.message
          : "Could not parse .pptx archive. Drop a valid PowerPoint (.pptx) deck.",
      );
    }
  }, []);

  const loadSampleDeck = useCallback(async () => {
    try {
      const res = await fetch(`${BASE}samples/lecture-buildup-v2.pptx`);
      const buf = new Uint8Array(await res.arrayBuffer());
      processPptxBytes("lecture-buildup-v2.pptx", buf);
    } catch {
      setError("Could not load built-in sample lecture deck.");
    }
  }, [processPptxBytes]);

  useEffect(() => {
    void loadSampleDeck();
  }, [loadSampleDeck]);

  const handleFile = useCallback(
    async (file: File) => {
      const bytes = new Uint8Array(await file.arrayBuffer());
      processPptxBytes(file.name, bytes);
    },
    [processPptxBytes],
  );

  const handleDownload = () => {
    if (!result) return;
    const copy = new Uint8Array(result.deduplicatedBytes.byteLength);
    copy.set(result.deduplicatedBytes);
    const blob = new Blob([copy], {
      type: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = fileName.replace(/\.pptx$/i, "") + ".deduped.pptx";
    a.click();
    URL.revokeObjectURL(url);
  };

  const removedSet = new Set(result?.removedSlideNumbers ?? []);

  return (
    <div
      className="sd-dot-grid"
      style={{
        flex: 1,
        overflowY: "auto",
        padding: "24px 20px 48px",
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
      }}
    >
      <div style={{ width: "min(1080px, 100%)", display: "flex", flexDirection: "column", gap: "18px" }}>
        {/* Hero / Dropzone card */}
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            const file = e.dataTransfer.files?.[0];
            if (file) void handleFile(file);
          }}
          style={{
            background: "var(--sd-surface)",
            border: dragging ? "2px dashed var(--sd-ink)" : "1px solid var(--sd-hairline-strong)",
            borderRadius: "10px",
            padding: "22px 24px",
            boxShadow: "var(--sd-shadow)",
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "16px",
          }}
        >
          <div style={{ maxWidth: "620px" }}>
            <div style={{ display: "flex", alignItems: "center", gap: "8px", marginBottom: "6px" }}>
              <span className="sd-badge sd-badge-move">
                <Layers size={11} />
                ZERO-UPLOAD PPTX DEDUPLICATOR
              </span>
              <span className="sd-mono" style={{ fontSize: "11px", color: "var(--sd-quiet)" }}>
                0 bytes leave your browser
              </span>
            </div>
            <h1 style={{ margin: 0, fontSize: "19px", fontWeight: 600, letterSpacing: "-0.02em", color: "var(--sd-ink)" }}>
              Strip incremental build-up slides from lecture &amp; pitch decks
            </h1>
            <p style={{ margin: "6px 0 0", fontSize: "13px", lineHeight: 1.5, color: "var(--sd-quiet)" }}>
              Drop any <code className="sd-mono">.pptx</code> where speakers duplicate a slide 4 times to reveal bullets one-by-one.
              soupdiff verifies 100% line, table, chart, and speaker-note preservation before keeping only the final frame of each chain.
            </p>
          </div>

          <div style={{ display: "flex", flexWrap: "wrap", gap: "8px", alignItems: "center" }}>
            <label className="sd-btn sd-btn-active" style={{ padding: "8px 14px", fontSize: "12.5px" }}>
              <Upload size={14} />
              Drop or Choose .pptx
              <input
                type="file"
                accept=".pptx,application/vnd.openxmlformats-officedocument.presentationml.presentation"
                style={{ display: "none" }}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) void handleFile(file);
                  e.target.value = "";
                }}
              />
            </label>
            <button
              type="button"
              className="sd-btn"
              style={{ padding: "8px 12px", fontSize: "12.5px" }}
              onClick={() => void loadSampleDeck()}
            >
              <Sparkles size={13} />
              Load Sample Deck
            </button>
          </div>
        </div>

        {error && (
          <div
            className="sd-mono"
            style={{
              padding: "12px 16px",
              borderRadius: "8px",
              background: "var(--sd-del-bg)",
              border: "1px solid var(--sd-del-border)",
              color: "var(--sd-del)",
              fontSize: "12px",
            }}
          >
            {error}
          </div>
        )}

        {result && deck && (
          <>
            {/* Summary Metric Strip + Download Action */}
            <div
              style={{
                background: "var(--sd-surface)",
                border: "1px solid var(--sd-hairline)",
                borderRadius: "10px",
                padding: "16px 20px",
                display: "flex",
                flexWrap: "wrap",
                alignItems: "center",
                justifyContent: "space-between",
                gap: "16px",
              }}
            >
              <div style={{ display: "flex", flexWrap: "wrap", gap: "24px", alignItems: "center" }}>
                <div>
                  <div className="sd-mono" style={{ fontSize: "10.5px", color: "var(--sd-quiet)", textTransform: "uppercase" }}>
                    Deck
                  </div>
                  <div className="sd-mono" style={{ fontSize: "13px", fontWeight: 600, color: "var(--sd-ink)", marginTop: "2px" }}>
                    {fileName}
                  </div>
                </div>
                <div>
                  <div className="sd-mono" style={{ fontSize: "10.5px", color: "var(--sd-quiet)", textTransform: "uppercase" }}>
                    Slides Reduced
                  </div>
                  <div className="sd-mono" style={{ fontSize: "18px", fontWeight: 600, color: "var(--sd-ink)", marginTop: "1px" }}>
                    {result.originalSlideCount} → {result.finalSlideCount}
                  </div>
                </div>
                <div>
                  <div className="sd-mono" style={{ fontSize: "10.5px", color: "var(--sd-quiet)", textTransform: "uppercase" }}>
                    Build-Up Frames Removed
                  </div>
                  <div
                    className="sd-mono"
                    style={{
                      fontSize: "18px",
                      fontWeight: 600,
                      color: result.removedSlideNumbers.length > 0 ? "var(--sd-add)" : "var(--sd-quiet)",
                      marginTop: "1px",
                    }}
                  >
                    {result.removedSlideNumbers.length} ({result.chains.length} chain{result.chains.length === 1 ? "" : "s"})
                  </div>
                </div>
              </div>

              <button
                type="button"
                className="sd-btn sd-btn-active"
                style={{ padding: "8px 15px", fontSize: "12.5px" }}
                onClick={handleDownload}
              >
                <Download size={14} />
                Download Clean .pptx ({result.finalSlideCount} slides)
              </button>
            </div>

            {/* Slide-by-slide Keep vs Remove Preview Grid */}
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fill, minmax(290px, 1fr))",
                gap: "12px",
              }}
            >
              {deck.slides.map((s) => {
                const isRemoved = removedSet.has(s.slideNumber);
                const chain = result.chains.find((c) => c.slideNumbers.includes(s.slideNumber));
                return (
                  <div
                    key={s.slideNumber}
                    style={{
                      background: "var(--sd-surface)",
                      border: `1px solid ${isRemoved ? "var(--sd-del-border)" : "var(--sd-add-border)"}`,
                      borderRadius: "8px",
                      padding: "12px 14px",
                      opacity: isRemoved ? 0.68 : 1,
                      display: "flex",
                      flexDirection: "column",
                      gap: "8px",
                    }}
                  >
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "6px" }}>
                      <span className="sd-mono" style={{ fontSize: "11.5px", fontWeight: 600, color: "var(--sd-ink)" }}>
                        Slide {s.slideNumber}
                      </span>
                      <span className={`sd-badge ${isRemoved ? "sd-badge-del" : "sd-badge-add"}`}>
                        {isRemoved ? `DROPPED → KEPT IN S.${chain?.finalSlideNumber}` : (
                          <>
                            <CheckCircle2 size={10} />
                            KEEP
                          </>
                        )}
                      </span>
                    </div>

                    <div
                      style={{
                        fontSize: "13px",
                        fontWeight: 600,
                        color: "var(--sd-ink)",
                        textDecoration: isRemoved ? "line-through" : "none",
                      }}
                    >
                      {s.title || "(untitled slide)"}
                    </div>

                    <div style={{ display: "flex", flexDirection: "column", gap: "3px", fontSize: "11.5px", color: "var(--sd-quiet)" }}>
                      {s.shapes
                        .flatMap((sh) => sh.lines)
                        .filter((l) => l.text !== s.title)
                        .slice(0, 5)
                        .map((l, idx) => (
                          <div key={idx} style={{ paddingLeft: `${l.level * 8}px`, lineHeight: 1.35 }}>
                            • {l.text}
                          </div>
                        ))}
                    </div>

                    {s.notes && (
                      <div
                        className="sd-mono"
                        style={{
                          fontSize: "10.5px",
                          padding: "4px 6px",
                          borderRadius: "4px",
                          background: "var(--sd-paper-mute)",
                          color: "var(--sd-quiet)",
                        }}
                      >
                        Notes: {s.notes.slice(0, 100)}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
