import { useEffect, useRef, useState } from "react";
import { compareDocuments, type CompareStage, type PdfRedlineReport } from "@algosoup/soupdiff";

export interface DiffWorkerState {
  status: "idle" | "running" | "ready" | "error";
  stage: CompareStage;
  progress: number;
  report: PdfRedlineReport | null;
  error: string | null;
}

/**
 * Runs soupdiff comparison locally (0 bytes uploaded) with cancellation safety on rapid sample switching.
 * Supports an optional Web Worker factory (supplied by Vite app) with automatic local async fallback.
 */
export function useDiffWorker(
  pdfA: Uint8Array | null,
  pdfB: Uint8Array | null,
  createWorker?: () => Worker,
): DiffWorkerState {
  const [state, setState] = useState<DiffWorkerState>({
    status: "idle",
    stage: "extracting",
    progress: 0,
    report: null,
    error: null,
  });

  const seqRef = useRef(0);

  useEffect(() => {
    if (!pdfA || !pdfB) {
      setState({ status: "idle", stage: "extracting", progress: 0, report: null, error: null });
      return;
    }

    const requestId = ++seqRef.current;
    setState({
      status: "running",
      stage: "extracting",
      progress: 0.08,
      report: null,
      error: null,
    });

    if (createWorker) {
      let worker: Worker | null = null;
      try {
        worker = createWorker();
      } catch {
        worker = null;
      }

      if (worker) {
        worker.onmessage = (ev: MessageEvent) => {
          const msg = ev.data;
          if (!msg || msg.requestId !== requestId || seqRef.current !== requestId) return;
          if (msg.type === "progress") {
            setState((prev) => ({ ...prev, stage: msg.stage, progress: msg.progress }));
          } else if (msg.type === "result") {
            setState({
              status: "ready",
              stage: "done",
              progress: 1,
              report: msg.report,
              error: null,
            });
            worker?.terminate();
          } else if (msg.type === "error") {
            setState({
              status: "error",
              stage: "done",
              progress: 1,
              report: null,
              error: msg.message,
            });
            worker?.terminate();
          }
        };

        worker.onerror = () => {
          // Graceful fallback to direct local execution if bundler worker fails to boot.
          worker?.terminate();
          if (seqRef.current !== requestId) return;
          runDirect(pdfA, pdfB, requestId);
        };

        const copyA = new Uint8Array(pdfA.byteLength);
        copyA.set(pdfA);
        const copyB = new Uint8Array(pdfB.byteLength);
        copyB.set(pdfB);
        worker.postMessage(
          { requestId, pdfA: copyA.buffer, pdfB: copyB.buffer },
          [copyA.buffer, copyB.buffer],
        );

        return () => {
          worker?.terminate();
        };
      }
    }

    runDirect(pdfA, pdfB, requestId);
    return undefined;

    function runDirect(a: Uint8Array, b: Uint8Array, id: number): void {
      const ac = new AbortController();
      compareDocuments(a, b, {
        signal: ac.signal,
        onProgress: (stage, progress) => {
          if (seqRef.current !== id) {
            ac.abort();
            return;
          }
          setState((prev) => ({ ...prev, stage, progress }));
        },
      })
        .then((report) => {
          if (seqRef.current !== id) return;
          setState({ status: "ready", stage: "done", progress: 1, report, error: null });
        })
        .catch((err) => {
          if (seqRef.current !== id) return;
          setState({
            status: "error",
            stage: "done",
            progress: 1,
            report: null,
            error: err instanceof Error ? err.message : String(err),
          });
        });
    }
  }, [pdfA, pdfB, createWorker]);

  return state;
}
