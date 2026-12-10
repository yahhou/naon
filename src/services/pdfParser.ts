import * as pdfjsLib from 'pdfjs-dist';
import * as pdfWorkerModule from 'pdfjs-dist/build/pdf.worker.mjs';

// Run pdf.js's worker code on the main thread via its officially supported
// `pdfjsWorker` global. This keeps PDF import fully offline (no CDN worker),
// applies the same web-API polyfills as the page, and avoids a separate module
// Worker — which is the most reliable option across WebKit versions.
if (typeof window !== 'undefined') {
  (globalThis as unknown as Record<string, unknown>).pdfjsWorker = pdfWorkerModule;
}

/**
 * Extracts plain text from a PDF file using pdfjs-dist.
 * Joins pages, merges hyphenated linebreaks, and formats text cleanly.
 */
export async function extractTextFromPdf(file: File): Promise<string> {
  const arrayBuffer = await file.arrayBuffer();
  const loadingTask = pdfjsLib.getDocument({
    data: arrayBuffer,
    useSystemFonts: true,
  });

  const pdfDoc = await loadingTask.promise;
  const numPages = pdfDoc.numPages;
  const pageTexts: string[] = [];

  for (let pageNum = 1; pageNum <= numPages; pageNum++) {
    const page = await pdfDoc.getPage(pageNum);
    const textContent = await page.getTextContent();
    
    // Group items into lines based on transform Y position
    const items = textContent.items as Array<{ str: string; transform?: number[] }>;
    let lastY: number | null = null;
    let pageString = '';

    for (const item of items) {
      if (!('str' in item)) continue;
      const currentY = item.transform ? item.transform[5] : null;

      if (lastY !== null && currentY !== null && Math.abs(currentY - lastY) > 8) {
        pageString += '\n';
      } else if (pageString.length > 0 && !pageString.endsWith(' ') && !pageString.endsWith('\n')) {
        pageString += ' ';
      }

      pageString += item.str;
      if (currentY !== null) {
        lastY = currentY;
      }
    }

    if (pageString.trim()) {
      pageTexts.push(pageString.trim());
    }
  }

  // Join pages with double newlines
  let fullText = pageTexts.join('\n\n');

  // De-hyphenate words broken across lines: e.g. "com-\n plete" -> "complete"
  fullText = fullText.replace(/(\b[a-zA-Z]+)-\s*\n\s*([a-zA-Z]+\b)/g, '$1$2');

  return fullText;
}

// Desktop smoke-test hook (scripts/smoke-test-macos-app.mjs). The native shell
// loads the app with ?lumina_smoke=1, which lets the test run a real PDF
// extraction through pdf.js inside the exact WebKit build that ships the app.
if (typeof window !== 'undefined' && new URLSearchParams(window.location.search).has('lumina_smoke')) {
  (window as unknown as Record<string, unknown>).__luminaExtractPdf = extractTextFromPdf;
}
