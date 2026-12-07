import { useCallback, useEffect, useState } from "react";
import { ArrowUpRight, ShieldAlert } from "lucide-react";
import { SoupDiffWorkbench } from "@algosoup/soupdiff-viewer";
import { LabsChrome } from "./LabsChrome.js";
import { ConnectivityDrawer } from "./ConnectivityDrawer.js";

interface SampleManifestEntry {
  id: string;
  title: string;
  shortLabel: string;
  genre: string;
  subtitle: string;
  fileNameA: string;
  fileNameB: string;
  highlights: string[];
}

export function App() {
  const [theme, setTheme] = useState<"paper" | "ink">("paper");
  const [connectOpen, setConnectOpen] = useState(false);

  const [samples, setSamples] = useState<SampleManifestEntry[]>([]);
  const [activeSampleId, setActiveSampleId] = useState<string>("msa-contract");
  const [customNotice, setCustomNotice] = useState<string | null>(null);

  const [pdfA, setPdfA] = useState<Uint8Array | null>(null);
  const [pdfB, setPdfB] = useState<Uint8Array | null>(null);
  const [fileNameA, setFileNameA] = useState<string>("msa-contract-v1.pdf");
  const [fileNameB, setFileNameB] = useState<string>("msa-contract-v2.pdf");

  // Load sample catalog from local static assets.
  useEffect(() => {
    fetch("/samples/manifest.json")
      .then((r) => r.json())
      .then((list: SampleManifestEntry[]) => {
        setSamples(list);
      })
      .catch(() => {
        setSamples([]);
      });
  }, []);

  const loadSamplePair = useCallback(async (entry: SampleManifestEntry) => {
    setActiveSampleId(entry.id);
    setCustomNotice(null);
    setFileNameA(entry.fileNameA);
    setFileNameB(entry.fileNameB);
    const [resA, resB] = await Promise.all([
      fetch(`/samples/${entry.fileNameA}`),
      fetch(`/samples/${entry.fileNameB}`),
    ]);
    const [bufA, bufB] = await Promise.all([resA.arrayBuffer(), resB.arrayBuffer()]);
    setPdfA(new Uint8Array(bufA));
    setPdfB(new Uint8Array(bufB));
  }, []);

  // Auto-load the first sample (Legal MSA reflow) for instant 5-second demo impact.
  useEffect(() => {
    if (samples.length === 0 || pdfA !== null) return;
    const initial = samples.find((s) => s.id === "msa-contract") ?? samples[0]!;
    loadSamplePair(initial);
  }, [samples, pdfA, loadSamplePair]);

  const handleReplaceFile = useCallback(async (side: "A" | "B", file: File) => {
    const bytes = new Uint8Array(await file.arrayBuffer());
    setActiveSampleId("custom");
    setCustomNotice(`Comparing local file "${file.name}" — 0 bytes sent over network.`);
    if (side === "A") {
      setFileNameA(file.name);
      setPdfA(bytes);
    } else {
      setFileNameB(file.name);
      setPdfB(bytes);
    }
  }, []);

  const digitalSamples = samples.filter((s) => s.id !== "scanned-exhibit");
  const guardSample = samples.find((s) => s.id === "scanned-exhibit");
  const activeSample = samples.find((s) => s.id === activeSampleId);

  return (
    <div
      className="sd-root"
      data-theme={theme}
      style={{
        display: "flex",
        flexDirection: "column",
        width: "100%",
        height: "100%",
        minHeight: "100vh",
      }}
    >
      <LabsChrome
        theme={theme}
        onToggleTheme={() => setTheme((t) => (t === "paper" ? "ink" : "paper"))}
        onOpenConnect={() => setConnectOpen(true)}
      />

      {/* 5-Archetype Live Sample Selector Strip */}
      <div
        style={{
          display: "flex",
          flexDirection: "column",
          gap: "8px",
          padding: "10px 18px",
          borderBottom: "1px solid var(--sd-hairline)",
          background: "var(--sd-paper-mute)",
        }}
      >
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "6px" }}>
          <span
            className="sd-mono"
            style={{
              fontSize: "11px",
              fontWeight: 600,
              textTransform: "uppercase",
              letterSpacing: "0.06em",
              color: "var(--sd-quiet)",
              marginRight: "4px",
            }}
          >
            5 PDF Archetypes:
          </span>
          {digitalSamples.map((entry, idx) => (
            <button
              key={entry.id}
              type="button"
              onClick={() => loadSamplePair(entry)}
              className={`sd-btn ${activeSampleId === entry.id ? "sd-btn-active" : ""}`}
              style={{ fontSize: "12px", padding: "4px 11px" }}
            >
              <span className="sd-mono" style={{ opacity: 0.65 }}>
                0{idx + 1}
              </span>
              {entry.shortLabel}
            </button>
          ))}

          {guardSample && (
            <>
              <span style={{ width: "1px", height: "18px", background: "var(--sd-hairline-strong)", margin: "0 4px" }} />
              <button
                type="button"
                onClick={() => loadSamplePair(guardSample)}
                className={`sd-btn ${activeSampleId === guardSample.id ? "sd-btn-active" : ""}`}
                style={{ fontSize: "12px", padding: "4px 11px" }}
              >
                <ShieldAlert size={13} />
                {guardSample.shortLabel}
              </button>
            </>
          )}
        </div>

        {/* Crisp 1-line story explaining what changed in the active PDF pair */}
        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            alignItems: "baseline",
            justifyContent: "space-between",
            gap: "8px",
            fontSize: "12.5px",
            color: "var(--sd-quiet)",
          }}
        >
          <span>
            <strong style={{ color: "var(--sd-ink)", fontWeight: 600 }}>
              {activeSample ? `${activeSample.genre} — ${activeSample.title}: ` : "Custom local pair: "}
            </strong>
            {activeSample ? activeSample.subtitle : customNotice}
          </span>
        </div>
      </div>

      {/* Main Embeddable Workbench (identical component labs.algosoup.ai/soupdiff mounts) */}
      <SoupDiffWorkbench
        pdfA={pdfA}
        pdfB={pdfB}
        fileNameA={fileNameA}
        fileNameB={fileNameB}
        theme={theme}
        onReplaceFile={handleReplaceFile}
        sidebarFooterSlot={
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px" }}>
            <div style={{ fontSize: "11.5px", color: "var(--sd-quiet)", lineHeight: 1.35 }}>
              Built by <strong style={{ color: "var(--sd-ink)" }}>Algosoup</strong> London FDEs. Need SharePoint, VPC, or M&amp;A data-room redlining?
            </div>
            <a
              href="https://www.algosoup.ai"
              target="_blank"
              rel="noreferrer"
              className="sd-btn"
              style={{ fontSize: "11.5px", padding: "4px 9px", textDecoration: "none", flexShrink: 0 }}
            >
              Talk to us
              <ArrowUpRight size={12} />
            </a>
          </div>
        }
      />

      <ConnectivityDrawer open={connectOpen} onClose={() => setConnectOpen(false)} />
    </div>
  );
}
