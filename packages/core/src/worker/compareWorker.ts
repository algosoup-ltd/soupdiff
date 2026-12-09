import { compareDocuments } from "../index.js";
import type { CompareStage, PdfRedlineReport } from "../types/index.js";

export interface WorkerRequest {
  requestId: number;
  pdfA: ArrayBuffer;
  pdfB: ArrayBuffer;
}

export type WorkerResponse =
  | { type: "progress"; requestId: number; stage: CompareStage; progress: number }
  | { type: "result"; requestId: number; report: PdfRedlineReport }
  | { type: "error"; requestId: number; message: string };

const ctx: DedicatedWorkerGlobalScope = self as unknown as DedicatedWorkerGlobalScope;

ctx.onmessage = async (event: MessageEvent<WorkerRequest>) => {
  const { requestId, pdfA, pdfB } = event.data;
  try {
    const report = await compareDocuments(new Uint8Array(pdfA), new Uint8Array(pdfB), {
      onProgress: (stage, progress) => {
        ctx.postMessage({
          type: "progress",
          requestId,
          stage,
          progress,
        } satisfies WorkerResponse);
      },
    });
    ctx.postMessage({ type: "result", requestId, report } satisfies WorkerResponse);
  } catch (err) {
    ctx.postMessage({
      type: "error",
      requestId,
      message: err instanceof Error ? err.message : String(err),
    } satisfies WorkerResponse);
  }
};
