/**
 * Bulletproof Persistent Off-Screen Isolated Iframe Print Engine (Chrome, Edge & Tauri WebView2).
 *
 * Root-cause protections:
 * - Never sets `opacity: 0`, `visibility: hidden`, or `display: none` on the print <iframe>
 *   (Chromium's print compositor inherits `opacity: 0` and prints a blank white page).
 * - Uses a persistent same-origin `<iframe id="mas-print-iframe">` with `doc.open()/write()/close()`
 *   instead of Blob URLs (which can be blocked under Tauri / WebView2 origins or CSP rules).
 * - Waits for fonts, images, 2x rAF, plus a 150ms paint settle delay before calling `win.print()`.
 * - Defers cleanup until `afterprint` (+ 1s) or a 120s (2-minute) fallback timeout.
 */

export type PrintPageSize = 'MEMO_105x188' | 'MEMO_100x148' | 'A4' | 'A5' | '80mm' | '58mm';

const PRINT_IFRAME_ID = 'mas-print-iframe';
const IMAGE_SETTLE_TIMEOUT_MS = 2500;
const FONT_SETTLE_TIMEOUT_MS = 1500;
const PRINT_PAINT_DELAY_MS = 150;
const AFTERPRINT_CLEANUP_DELAY_MS = 1000;
const FALLBACK_CLEANUP_TIMEOUT_MS = 120_000;

interface PageDimensionSpec {
  width: string;
  height: string;
  pageCss: string;
}

const PAGE_DIMENSION_SPECS: Record<PrintPageSize, PageDimensionSpec> = {
  MEMO_105x188: {
    width: '104.9mm',
    height: '188mm',
    pageCss: 'size: 104.9mm 188mm; margin: 0 !important;',
  },
  MEMO_100x148: {
    width: '104.9mm',
    height: '188mm',
    pageCss: 'size: 104.9mm 188mm; margin: 0 !important;',
  },
  A4: {
    width: '210mm',
    height: '297mm',
    pageCss: 'size: A4 portrait; margin: 10mm;',
  },
  A5: {
    width: '148mm',
    height: '210mm',
    pageCss: 'size: A5 portrait; margin: 6mm;',
  },
  '80mm': {
    width: '80mm',
    height: '200mm',
    pageCss: 'size: 80mm auto; margin: 2mm;',
  },
  '58mm': {
    width: '58mm',
    height: '200mm',
    pageCss: 'size: 58mm auto; margin: 1.5mm;',
  },
};

/** Escapes HTML special characters strictly so user/company/item names never corrupt print markup. */
export function escapeHtml(value: unknown): string {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Normalizes any workstation or legacy format enum to a concrete PrintPageSize. */
export function normalizePrintPageSize(format?: string | null): PrintPageSize {
  if (format === 'MEMO_105x188') {
    return 'MEMO_105x188';
  }
  if (format === 'MEMO_100x148' || format === '100x148' || format === '100.6mm') {
    return 'MEMO_100x148';
  }
  if (format === 'A5') return 'A5';
  if (format === 'THERMAL_58MM' || format === '58mm' || format === '58') return '58mm';
  if (format === 'THERMAL_80MM' || format === '80mm' || format === '80') return '80mm';
  return 'A4';
}

/** Produces a filesystem-safe <title> used by Chromium/Edge "Save as PDF" default filenames. */
export function sanitizeDocumentTitle(title?: string | null): string {
  const cleaned = String(title ?? '')
    .replace(/[\x00-\x1f\x7f]+/g, ' ')
    .replace(/[\\/:*?"<>|]+/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return 'MAS-Invoice';
  return cleaned.slice(0, 120);
}

/** Builds forced light-mode reset CSS appended/prepended into standalone print documents. */
export function buildStandaloneResetCss(pageSize: PrintPageSize): string {
  const spec = PAGE_DIMENSION_SPECS[pageSize] || PAGE_DIMENSION_SPECS.A4;
  const isCustomMemo = pageSize === 'MEMO_100x148' || pageSize === 'MEMO_105x188';
  return [
    ':root { color-scheme: light only; }',
    '* { box-sizing: border-box; }',
    'html, body {',
    '  background: #FFFFFF !important;',
    '  color: #000000 !important;',
    '  opacity: 1 !important;',
    '  visibility: visible !important;',
    '  margin: 0;',
    ...(isCustomMemo
      ? ['  padding: 0 !important;', '  width: 104.9mm;', '  overflow-x: hidden;']
      : ['  padding: 0;']),
    '  -webkit-print-color-adjust: exact !important;',
    '  print-color-adjust: exact !important;',
    '}',
    `@page { ${spec.pageCss} }`,
    'thead { display: table-header-group; }',
    'tr, .totals-block, .signature-block { break-inside: avoid; page-break-inside: avoid; }',
    '.num { text-align: right; font-variant-numeric: tabular-nums; }',
  ].join('\n');
}

/**
 * Wraps an HTML fragment—or enforces light-mode print reset rules + sanitized <title> on
 * an already complete HTML5 document—so iframe prints render consistently across engines.
 */
export function buildStandalonePrintDocument(
  htmlContent: string,
  pageSize: PrintPageSize,
  documentTitle?: string
): string {
  const docTitle = sanitizeDocumentTitle(documentTitle);
  const safeTitle = escapeHtml(docTitle);
  const resetStyle = `<style id="mas-print-reset">\n${buildStandaloneResetCss(pageSize)}\n</style>`;
  const raw = String(htmlContent ?? '');

  if (/<head[\s>]/i.test(raw) && /<\/head>/i.test(raw)) {
    let next = raw;
    if (/<title[\s>][\s\S]*?<\/title>/i.test(next)) {
      if (documentTitle && documentTitle.trim()) {
        next = next.replace(/<title[\s>][\s\S]*?<\/title>/i, `<title>${safeTitle}</title>`);
      }
    } else {
      next = next.replace(/<head([^>]*)>/i, `<head$1>\n<title>${safeTitle}</title>`);
    }
    if (!next.includes('id="mas-print-reset"')) {
      next = next.replace(/<head([^>]*)>/i, `<head$1>\n${resetStyle}`);
    }
    return next;
  }

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>${safeTitle}</title>
${resetStyle}
</head>
<body>
${raw}
</body>
</html>`;
}

function waitForAnimationFrames(win: Window): Promise<void> {
  const raf =
    typeof win.requestAnimationFrame === 'function'
      ? win.requestAnimationFrame.bind(win)
      : typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function'
        ? window.requestAnimationFrame.bind(window)
        : (cb: FrameRequestCallback) => setTimeout(() => cb(Date.now()), 16);

  return new Promise((resolve) => {
    raf(() => {
      raf(() => resolve());
    });
  });
}

async function waitForDocumentAssets(doc: Document, win: Window): Promise<void> {
  const fontsPromise = (doc as Document & { fonts?: { ready?: Promise<unknown> } }).fonts?.ready;
  if (fontsPromise && typeof fontsPromise.then === 'function') {
    await Promise.race([
      fontsPromise.catch(() => undefined),
      new Promise<void>((r) => setTimeout(r, FONT_SETTLE_TIMEOUT_MS)),
    ]);
  }

  const images = Array.from(doc.querySelectorAll('img')).filter((img) => !img.complete);
  if (images.length > 0) {
    const imgWaiters = images.map(
      (img) =>
        new Promise<void>((resolve) => {
          const done = () => resolve();
          img.addEventListener('load', done, { once: true });
          img.addEventListener('error', done, { once: true });
        })
    );
    await Promise.race([
      Promise.all(imgWaiters),
      new Promise<void>((r) => setTimeout(r, IMAGE_SETTLE_TIMEOUT_MS)),
    ]);
  }

  await waitForAnimationFrames(win);
}

/**
 * Renders HTML into a persistent, fully visible (`opacity: 1`, `visibility: visible`), layout-sized
 * off-screen `<iframe>` (#mas-print-iframe) using `doc.open()/doc.write()/doc.close()`, waits for
 * fonts + images + 2x rAF + 150ms paint settle delay, invokes `contentWindow.print()`, and resets
 * after `afterprint` (+ 1s delay) or a 120s (2-minute) fallback timeout.
 */
export async function printHtmlDocument(
  htmlContent: string,
  pageSize: PrintPageSize,
  documentTitle?: string
): Promise<void> {
  if (!htmlContent || htmlContent.trim().length <= 50) {
    throw new Error('Cannot print an empty or incomplete document.');
  }

  if (
    typeof document === 'undefined' ||
    typeof window === 'undefined' ||
    !document.body
  ) {
    throw new Error('Print engine is unavailable outside a browser DOM.');
  }

  type PersistentPrintIframe = HTMLIFrameElement & {
    __masClearTimers?: () => void;
    __masCleanup?: () => void;
  };

  const docTitle = sanitizeDocumentTitle(documentTitle || 'MAS-Invoice');
  const fullHtml = buildStandalonePrintDocument(htmlContent, pageSize, docTitle);
  const dims = PAGE_DIMENSION_SPECS[pageSize] || PAGE_DIMENSION_SPECS.A4;

  let iframe = document.getElementById(PRINT_IFRAME_ID) as PersistentPrintIframe | null;
  if (iframe && typeof iframe.__masClearTimers === 'function') {
    iframe.__masClearTimers();
  }

  if (!iframe) {
    iframe = document.createElement('iframe') as PersistentPrintIframe;
    iframe.id = PRINT_IFRAME_ID;
    iframe.setAttribute('aria-hidden', 'true');
    document.body.appendChild(iframe);
  }

  iframe.style.position = 'fixed';
  iframe.style.left = '-9999px';
  iframe.style.top = '0';
  iframe.style.width = dims.width;
  iframe.style.height = dims.height;
  iframe.style.border = '0';
  iframe.style.opacity = '1';
  iframe.style.visibility = 'visible';
  iframe.style.pointerEvents = 'none';
  iframe.style.zIndex = '-1';

  let afterPrintTimer: ReturnType<typeof setTimeout> | null = null;
  let fallbackTimer: ReturnType<typeof setTimeout> | null = null;
  let cleaned = false;

  const clearTimers = () => {
    if (afterPrintTimer) {
      clearTimeout(afterPrintTimer);
      afterPrintTimer = null;
    }
    if (fallbackTimer) {
      clearTimeout(fallbackTimer);
      fallbackTimer = null;
    }
  };

  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    clearTimers();
    if (iframe && iframe.parentNode) {
      iframe.parentNode.removeChild(iframe);
    }
  };

  iframe.__masClearTimers = clearTimers;
  iframe.__masCleanup = cleanup;

  try {
    const win = iframe.contentWindow;
    const doc = iframe.contentDocument || win?.document;
    if (!win || !doc) {
      throw new Error('Isolated print iframe contentWindow unavailable.');
    }

    doc.open();
    doc.write(fullHtml);
    doc.close();

    await waitForDocumentAssets(doc, win);
    await new Promise<void>((resolve) => setTimeout(resolve, PRINT_PAINT_DELAY_MS));

    const scheduleAfterPrintCleanup = () => {
      if (cleaned || afterPrintTimer) return;
      afterPrintTimer = setTimeout(cleanup, AFTERPRINT_CLEANUP_DELAY_MS);
    };

    win.addEventListener('afterprint', scheduleAfterPrintCleanup, { once: true });
    fallbackTimer = setTimeout(cleanup, FALLBACK_CLEANUP_TIMEOUT_MS);

    console.info('[MAS Print]', {
      pageSize,
      title: docTitle,
      htmlBytes: fullHtml.length,
    });

    win.focus();
    win.print();
  } catch (err) {
    cleanup();
    throw err instanceof Error ? err : new Error(String(err));
  }
}

/** Non-throwing wrapper returning `{ ok, error }` for PrintDispatchResult callers. */
export async function printHtmlDocumentSafely(
  htmlContent: string,
  pageSize: PrintPageSize,
  documentTitle?: string
): Promise<{ ok: boolean; error?: string }> {
  try {
    await printHtmlDocument(htmlContent, pageSize, documentTitle);
    return { ok: true };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    return { ok: false, error: message };
  }
}
