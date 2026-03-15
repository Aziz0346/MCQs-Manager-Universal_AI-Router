/**
 * Extract plain text from binary document formats (DOCX, PDF).
 * Returns metadata object with text, engine name, and optional warning.
 * 
 * NOTE: PDF/DOCX imports are feature-flagged OFF in Phase 1.
 * These functions are kept intact for Phase 2 re-enablement.
 */

export interface ExtractionResult {
  text: string;
  engine: string;
  warning?: string;
}

export async function extractTextFromDocx(arrayBuffer: ArrayBuffer): Promise<ExtractionResult> {
  const mammoth = await import('mammoth');
  const result = await mammoth.extractRawText({ arrayBuffer });
  return {
    text: result.value,
    engine: 'mammoth',
  };
}

function getPdfWorkerSrc(version: string): string {
  // Use local bundled worker for offline/desktop support, fall back to CDN
  try {
    return new URL(`/node_modules/pdfjs-dist/build/pdf.worker.min.mjs`, window.location.origin).href;
  } catch {
    return `https://cdnjs.cloudflare.com/ajax/libs/pdf.js/${version}/pdf.worker.min.mjs`;
  }
}

export async function extractTextFromPdf(arrayBuffer: ArrayBuffer): Promise<ExtractionResult> {
  const pdfjsLib = await import('pdfjs-dist');

  // Suppress PDF.js console noise for industrial-level cleanliness
  (pdfjsLib as any).verbosity = 0; 

  pdfjsLib.GlobalWorkerOptions.workerSrc = getPdfWorkerSrc(pdfjsLib.version);

  const loadingTask = pdfjsLib.getDocument({ 
    data: new Uint8Array(arrayBuffer),
    stopAtErrors: false,
    isEvalSupported: false,
  });
  
  const pdf = await loadingTask.promise;
  const textParts: string[] = [];

  for (let i = 1; i <= pdf.numPages; i++) {
    const page = await pdf.getPage(i);
    const content = await page.getTextContent();
    const pageText = content.items
      .map((item: any) => item.str)
      .join(' ');
    textParts.push(pageText);
  }

  return {
    text: textParts.join('\n\n'),
    engine: 'pdfjs-dist',
    warning: 'PDF extraction is probabilistic. Verify parsed results.',
  };
}

export async function extractTextFromScannedPdf(arrayBuffer: ArrayBuffer, onProgress?: (pct: number) => void): Promise<{ base64Images: string[], engine: string }> {
  const pdfjsLib = await import('pdfjs-dist');
  pdfjsLib.GlobalWorkerOptions.workerSrc = getPdfWorkerSrc(pdfjsLib.version);

  const pdf = await pdfjsLib.getDocument({ data: new Uint8Array(arrayBuffer) }).promise;
  const base64Images: string[] = [];

  for (let i = 1; i <= pdf.numPages; i++) {
    onProgress?.((i / pdf.numPages) * 100);
    const page = await pdf.getPage(i);
    
    // Render at roughly 720p-1080p eq (scale 1.5 - 2.0 based on standard 72dpi pdf pages)
    const scale = 1.5; 
    const viewport = page.getViewport({ scale });
    
    // Create an offscreen canvas
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d');
    if (!context) continue;

    canvas.height = viewport.height;
    canvas.width = viewport.width;

    await page.render({ canvasContext: context, viewport }).promise;
    
    // Extract base64 image (use jpeg to save payload size)
    const base64 = canvas.toDataURL('image/jpeg', 0.85);
    base64Images.push(base64);
  }

  return {
    base64Images,
    engine: 'pdfjs-canvas-gemini',
  };
}
