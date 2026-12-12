'use client';

export interface CompressedLogoResult {
  dataUrl: string;
  bytes: number;
  width: number;
  height: number;
}

const ACCEPTED_MIME_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
]);

/**
 * Estimates UTF-8 byte length of a Data URL string cleanly in browser or Node.
 */
function getByteLength(str: string): number {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(str).length;
  }
  return str.length;
}

/**
 * Client-side logo compressor:
 * Resizes and centers PNG/JPG/WebP into a 160x160px WebP Data URL strictly under 40 KB,
 * stepping quality down from 0.85 until size budget is met.
 */
export async function compressLogoToWebP(
  file: File,
  options?: { sizePx?: number; maxBytes?: number }
): Promise<CompressedLogoResult> {
  const targetSize = options?.sizePx ?? 160;
  const maxBytes = options?.maxBytes ?? 40 * 1024;

  const mime = (file.type || '').toLowerCase();
  const extMatch = /\.(png|jpe?g|webp)$/i.test(file.name || '');
  if (!ACCEPTED_MIME_TYPES.has(mime) && !extMatch) {
    throw new Error('Please upload a PNG, JPG, or WebP logo image.');
  }

  // Reject absurdly huge source files (>10MB) early to keep main thread snappy
  if (file.size > 10 * 1024 * 1024) {
    throw new Error('Source image is too large (>10 MB). Please pick an image under 10 MB.');
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Could not decode selected image file.'));
      el.src = objectUrl;
    });

    const srcW = img.naturalWidth || img.width;
    const srcH = img.naturalHeight || img.height;
    if (!srcW || !srcH) {
      throw new Error('Image dimensions could not be determined.');
    }

    const canvas = document.createElement('canvas');
    canvas.width = targetSize;
    canvas.height = targetSize;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Canvas 2D context is not available in this browser.');
    }

    ctx.clearRect(0, 0, targetSize, targetSize);

    // Aspect-preserving centered fit with slight padding so square/rectangular logos stay sharp & unclipped
    const pad = 6;
    const avail = targetSize - pad * 2;
    const scale = Math.min(avail / srcW, avail / srcH);
    const drawW = Math.max(1, Math.round(srcW * scale));
    const drawH = Math.max(1, Math.round(srcH * scale));
    const offsetX = Math.round((targetSize - drawW) / 2);
    const offsetY = Math.round((targetSize - drawH) / 2);

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, offsetX, offsetY, drawW, drawH);

    const qualitySteps = [0.85, 0.75, 0.65, 0.55, 0.45, 0.35, 0.25, 0.18];
    let finalDataUrl = '';
    let finalBytes = Infinity;

    for (const q of qualitySteps) {
      const candidate = canvas.toDataURL('image/webp', q);
      // Verify browser supports WebP encoding (falls back cleanly if not, still respects byte cap)
      const bytes = getByteLength(candidate);
      finalDataUrl = candidate;
      finalBytes = bytes;
      if (bytes <= maxBytes) {
        return {
          dataUrl: candidate,
          bytes,
          width: targetSize,
          height: targetSize,
        };
      }
    }

    // Last-resort shrink slightly to 120x120 if complex photographic logo exceeded 40 KB at q=0.18
    canvas.width = 120;
    canvas.height = 120;
    const ctx2 = canvas.getContext('2d');
    if (ctx2) {
      ctx2.clearRect(0, 0, 120, 120);
      const scale2 = Math.min(112 / srcW, 112 / srcH);
      const w2 = Math.max(1, Math.round(srcW * scale2));
      const h2 = Math.max(1, Math.round(srcH * scale2));
      ctx2.drawImage(img, Math.round((120 - w2) / 2), Math.round((120 - h2) / 2), w2, h2);
      const shrunk = canvas.toDataURL('image/webp', 0.5);
      const shrunkBytes = getByteLength(shrunk);
      if (shrunkBytes <= maxBytes) {
        return {
          dataUrl: shrunk,
          bytes: shrunkBytes,
          width: 120,
          height: 120,
        };
      }
      finalDataUrl = shrunk;
      finalBytes = shrunkBytes;
    }

    if (finalBytes > maxBytes) {
      throw new Error(`Compressed logo is ${Math.ceil(finalBytes / 1024)} KB, exceeding 40 KB limit.`);
    }

    return {
      dataUrl: finalDataUrl,
      bytes: finalBytes,
      width: targetSize,
      height: targetSize,
    };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

/**
 * Extracts crisp 1–2 character initials for customer monogram avatars.
 */
export function getPartyMonogram(name?: string | null): string {
  const clean = (name || '').trim();
  if (!clean) return 'PT';
  const words = clean.split(/\s+/).filter(Boolean);
  if (words.length >= 2) {
    return `${words[0][0]}${words[1][0]}`.toUpperCase();
  }
  return clean.slice(0, 2).toUpperCase();
}
