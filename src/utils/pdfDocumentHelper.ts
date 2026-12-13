import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

export interface RenderedPdfPageImage {
  pageNumber: number;
  base64Data: string;
  mimeType: 'image/jpeg';
  width: number;
  height: number;
}

export interface PdfExtractionResult {
  pageCount: number;
  pageTexts: string[];
  extractedText: string;
  isScannedImagePdf: boolean;
  pageImages: RenderedPdfPageImage[];
  truncatedPages: boolean;
}

export interface PdfExtractionOptions {
  /** Max pages to inspect for digital text extraction (default 25). */
  maxTextPages?: number;
  /** Max pages to render as images for Gemini Vision (default 10). */
  maxImagePages?: number;
  /** Target max pixel width when rendering PDF pages to JPEG (default 1500). */
  maxRenderWidth?: number;
  /** JPEG compression quality 0..1 (default 0.84). */
  jpegQuality?: number;
  /** Render page images even if embedded digital text is present (useful for layout-heavy receipts). */
  forceRenderImages?: boolean;
}

/**
 * Pure heuristic to detect whether a PDF's extracted text layer is empty/sparse
 * (meaning it is a scanned image PDF that requires Gemini Vision OCR).
 */
export function isLikelyScannedPdfText(pageTexts: string[]): boolean {
  if (!Array.isArray(pageTexts) || pageTexts.length === 0) return true;
  const nonWsTotal = pageTexts.reduce(
    (sum, page) => sum + String(page || '').replace(/\s+/g, '').length,
    0
  );
  if (nonWsTotal < 40) return true;
  const avgPerPage = nonWsTotal / pageTexts.length;
  return avgPerPage < 20;
}

/**
 * Extracts selectable text from a PDF and, when the PDF is scanned/image-based
 * (or when `forceRenderImages` is requested), renders pages to crisp JPEG images
 * suitable for client-side Gemini Vision multimodal calls.
 */
export async function extractPdfTextAndPages(
  source: File | ArrayBuffer | Uint8Array,
  options?: PdfExtractionOptions
): Promise<PdfExtractionResult> {
  const maxTextPages = Math.max(1, options?.maxTextPages ?? 25);
  const maxImagePages = Math.max(1, options?.maxImagePages ?? 10);
  const maxRenderWidth = Math.max(600, options?.maxRenderWidth ?? 1500);
  const jpegQuality = Math.min(0.95, Math.max(0.5, options?.jpegQuality ?? 0.84));

  const pdfjs = await import('pdfjs-dist');
  pdfjs.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

  const bytes =
    source instanceof Uint8Array
      ? source
      : source instanceof ArrayBuffer
        ? new Uint8Array(source)
        : new Uint8Array(await source.arrayBuffer());

  const pdf = await pdfjs.getDocument({ data: bytes }).promise;
  const totalPages = pdf.numPages;
  const textLimit = Math.min(totalPages, maxTextPages);
  const pageTexts: string[] = [];

  for (let p = 1; p <= textLimit; p++) {
    const page = await pdf.getPage(p);
    const content = await page.getTextContent();
    const lineText = content.items
      .map((item) => ('str' in item ? item.str : ''))
      .join(' ')
      .replace(/[ \t]{2,}/g, ' ')
      .trim();
    pageTexts.push(lineText);
  }

  const extractedText = pageTexts.filter(Boolean).join('\n\n');
  const isScannedImagePdf = isLikelyScannedPdfText(pageTexts);
  const pageImages: RenderedPdfPageImage[] = [];

  const shouldRenderImages =
    (isScannedImagePdf || options?.forceRenderImages === true) &&
    typeof document !== 'undefined';

  if (shouldRenderImages) {
    const imageLimit = Math.min(totalPages, maxImagePages);
    for (let p = 1; p <= imageLimit; p++) {
      const page = await pdf.getPage(p);
      const baseViewport = page.getViewport({ scale: 1 });
      const scale = Math.min(2.2, Math.max(1.2, maxRenderWidth / Math.max(1, baseViewport.width)));
      const viewport = page.getViewport({ scale });

      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(viewport.width));
      canvas.height = Math.max(1, Math.round(viewport.height));
      const ctx = canvas.getContext('2d');
      if (!ctx) continue;

      // Paint white background so scanned/transparent PDF pages export cleanly to JPEG
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      await page.render({
        canvasContext: ctx,
        viewport,
        canvas,
      } as unknown as Parameters<typeof page.render>[0]).promise;

      const dataUrl = canvas.toDataURL('image/jpeg', jpegQuality);
      const commaIdx = dataUrl.indexOf(',');
      const base64Data = commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl;

      if (base64Data) {
        pageImages.push({
          pageNumber: p,
          base64Data,
          mimeType: 'image/jpeg',
          width: canvas.width,
          height: canvas.height,
        });
      }
    }
  }

  return {
    pageCount: totalPages,
    pageTexts,
    extractedText,
    isScannedImagePdf,
    pageImages,
    truncatedPages: shouldRenderImages && totalPages > maxImagePages,
  };
}
