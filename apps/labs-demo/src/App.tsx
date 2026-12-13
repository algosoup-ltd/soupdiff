import { useCallback, useEffect, useState } from "react";
import { ArrowUpRight, ChevronLeft, ChevronRight, ShieldAlert } from "lucide-react";
import { SoupDiffWorkbench } from "@algosoup/soupdiff-viewer";
import { LabsChrome, type LabsTab } from "./LabsChrome.js";
import { ConnectivityDrawer } from "./ConnectivityDrawer.js";
import { PptxDedupTab } from "./PptxDedupTab.js";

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

const QUICK_PICKS = [
  "msa-contract",
  "board-deck",
  "lecture-buildup",
  "docx-execution",
  "sec-filing",
  "split-schedule",
  "borderless-gaap",
  "signed-deed",
];

const BASE = import.meta.env.BASE_URL.endsWith("/")
  ? import.meta.env.BASE_URL
  : `${import.meta.env.BASE_URL}/`;

export function App() {
  const [theme, setTheme] = useState<"paper" | "ink">("paper");
  const [activeTab, setActiveTab] = useState<LabsTab>("compare");
  const [connectOpen, setConnectOpen] = useState(false);

  const [samples, setSamples] = useState<SampleManifestEntry[]>([]);
  const [activeSampleId, setActiveSampleId] = useState<string>("msa-contract");
  const [customNotice, setCustomNotice] = useState<string | null>(null);

  const [pdfA, setPdfA] = useState<Uint8Array | null>(null);
  const [pdfB, setPdfB] = useState<Uint8Array | null>(null);
  const [fileNameA, setFileNameA] = useState<string>("msa-contract-v1.pdf");
  const [fileNameB, setFileNameB] = useState<string>("msa-contract-v2.pdf");

  useEffect(() => {
    fetch(`${BASE}samples/manifest.json`)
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
      fetch(`${BASE}samples/${entry.fileNameA}`),
      fetch(`${BASE}samples/${entry.fileNameB}`),
    ]);
    const [bufA, bufB] = await Promise.all([resA.arrayBuffer(), resB.arrayBuffer()]);
    setPdfA(new Uint8Array(bufA));
    setPdfB(new Uint8Array(bufB));
  }, []);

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

  const activeIdx = samples.findIndex((s) => s.id === activeSampleId);
  const stepSample = (delta: number) => {
    if (samples.length === 0) return;
    const nextIdx = activeIdx === -1 ? 0 : (activeIdx + delta + samples.length) % samples.length;
    const target = samples[nextIdx];
    if (target) loadSamplePair(target);
  };

  const quickEntries = QUICK_PICKS.map((id) => samples.find((s) => s.id === id)).filter(
    (x): x is SampleManifestEntry => x !== undefined,
  );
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
        activeTab={activeTab}
        onChangeTab={setActiveTab}
        onToggleTheme={() => setTheme((t) => (t === "paper" ? "ink" : "paper"))}
        onOpenConnect={() => setConnectOpen(true)}
      />

      {activeTab === "dedup" && <PptxDedupTab />}

      {/* Astra #7: Keep SoupDiffWorkbench mounted across tab switches so review decisions & scroll state persist */}
      <div
        style={{
          display: activeTab === "compare" ? "flex" : "none",
          flexDirection: "column",
          flex: 1,
          minHeight: 0,
        }}
      >
        {/* Compact Multi-Format Archetype Switcher Strip */}
      <div
        style={{
          display: "flex",
          flexDirection: "column",
          gap: "7px",
          padding: "9px 18px",
          borderBottom: "1px solid var(--sd-hairline)",
          background: "var(--sd-paper-mute)",
        }}
      >
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "6px" }}>
          {/* Prev / Dropdown (all 11 pairs) / Next */}
          <div style={{ display: "inline-flex", alignItems: "center", gap: "4px" }}>
            <button
              type="button"
              className="sd-btn"
              style={{ padding: "4px 6px" }}
              onClick={() => stepSample(-1)}
              aria-label="Previous PDF archetype"
              title="Previous PDF archetype"
            >
              <ChevronLeft size={13} />
            </button>

            <select
              aria-label="Select PDF archetype"
              value={activeSample ? activeSample.id : ""}
              onChange={(e) => {
                const match = samples.find((s) => s.id === e.target.value);
                if (match) loadSamplePair(match);
              }}
              className="sd-mono"
              style={{
                fontSize: "12px",
                fontWeight: 600,
                padding: "4px 10px",
                borderRadius: "9999px",
                border: "1px solid var(--sd-ink)",
                background: "var(--sd-ink)",
                color: "var(--sd-paper)",
                cursor: "pointer",
                outline: "none",
              }}
            >
              {activeSampleId === "custom" && <option value="">Custom local PDFs</option>}
              {samples.map((s, idx) => (
                <option key={s.id} value={s.id}>
                  {String(idx + 1).padStart(2, "0")} / {samples.length} · {s.shortLabel}
                </option>
              ))}
            </select>

            <button
              type="button"
              className="sd-btn"
              style={{ padding: "4px 6px" }}
              onClick={() => stepSample(1)}
              aria-label="Next PDF archetype"
              title="Next PDF archetype"
            >
              <ChevronRight size={13} />
            </button>
          </div>

          <span style={{ width: "1px", height: "18px", background: "var(--sd-hairline-strong)", margin: "0 2px" }} />

          {/* Quick torture chips */}
          {quickEntries.map((entry) => {
            const num = samples.findIndex((s) => s.id === entry.id) + 1;
            return (
              <button
                key={entry.id}
                type="button"
                onClick={() => loadSamplePair(entry)}
                className={`sd-btn ${activeSampleId === entry.id ? "sd-btn-active" : ""}`}
                style={{ fontSize: "11.5px", padding: "3px 9px" }}
              >
                <span className="sd-mono" style={{ opacity: 0.65 }}>
                  {String(num).padStart(2, "0")}
                </span>
                {entry.shortLabel}
              </button>
            );
          })}

          {guardSample && (
            <button
              type="button"
              onClick={() => loadSamplePair(guardSample)}
              className={`sd-btn ${activeSampleId === guardSample.id ? "sd-btn-active" : ""}`}
              style={{ fontSize: "11.5px", padding: "3px 9px" }}
            >
              <ShieldAlert size={12} />
              V2 Scan Guard
            </button>
          )}
        </div>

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

      <SoupDiffWorkbench
        pdfA={pdfA}
        pdfB={pdfB}
        fileNameA={fileNameA}
        fileNameB={fileNameB}
        theme={theme}
        ocrAssetBaseUrl={`${BASE}ocr`}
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
      </div>

      <ConnectivityDrawer open={connectOpen} onClose={() => setConnectOpen(false)} />
    </div>
  );
}
