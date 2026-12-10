// pdfjs-dist ships the worker as an untyped .mjs bundle. We import it on the
// main thread and expose it via `globalThis.pdfjsWorker` so pdf.js runs its
// message handler in-page (no separate Worker, fully offline in WKWebView).
declare module 'pdfjs-dist/build/pdf.worker.mjs' {
  export const WorkerMessageHandler: unknown;
}
