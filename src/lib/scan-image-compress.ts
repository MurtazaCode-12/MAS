// Client-side Canvas image compression for AI Bill Scanning
// Resizes longest edge to <= 1600px, re-encodes as JPEG (quality 0.8) stripping EXIF metadata,
// and ensures payload remains well under the Edge Function 5 MB cap.

export const MAX_SCAN_EDGE_PX = 1600;
export const SCAN_JPEG_QUALITY = 0.8;
export const MAX_SCAN_BINARY_BYTES = 5 * 1024 * 1024;

export interface CompressedScanImage {
  imageBase64: string;
  mimeType: 'image/jpeg';
  previewDataUrl: string;
  width: number;
  height: number;
  estimatedBytes: number;
}

const SUPPORTED_INPUT_MIME = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
]);

function loadImageElementFromFile(file: File): Promise<{
  img: HTMLImageElement;
  cleanup: () => void;
}> {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      resolve({
        img,
        cleanup: () => URL.revokeObjectURL(objectUrl),
      });
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error('Could not decode selected image. Please choose a valid JPG, PNG, or WebP photo.'));
    };
    img.src = objectUrl;
  });
}

export async function compressBillImageFile(
  file: File,
  maxEdgePx = MAX_SCAN_EDGE_PX,
  quality = SCAN_JPEG_QUALITY
): Promise<CompressedScanImage> {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    throw new Error('Image compression can only run in the browser.');
  }

  const fileMime = (file.type || '').toLowerCase().trim();
  const ext = (file.name || '').split('.').pop()?.toLowerCase() || '';
  const hasSupportedExt = ['jpg', 'jpeg', 'png', 'webp'].includes(ext);
  if (fileMime && !SUPPORTED_INPUT_MIME.has(fileMime) && !hasSupportedExt) {
    throw new Error('Unsupported file format. Please choose a JPG, PNG, or WebP image.');
  }

  const { img, cleanup } = await loadImageElementFromFile(file);
  try {
    const srcW = img.naturalWidth || img.width;
    const srcH = img.naturalHeight || img.height;
    if (!srcW || !srcH) {
      throw new Error('Selected image appears empty or corrupted.');
    }

    const longest = Math.max(srcW, srcH);
    const scale = longest > maxEdgePx ? maxEdgePx / longest : 1;
    const targetW = Math.max(1, Math.round(srcW * scale));
    const targetH = Math.max(1, Math.round(srcH * scale));

    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;

    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Canvas rendering context unavailable.');
    }

    // Paint solid white background before drawing transparent PNGs/WebPs so JPEG output stays crisp
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, targetW, targetH);
    ctx.drawImage(img, 0, 0, targetW, targetH);

    // Re-encoding via canvas strips all EXIF camera/GPS metadata bloat cleanly
    let activeQuality = quality;
    let dataUrl = canvas.toDataURL('image/jpeg', activeQuality);
    let base64 = dataUrl.split(',')[1] || '';
    let estimatedBytes = Math.floor((base64.length * 3) / 4);

    if (estimatedBytes > MAX_SCAN_BINARY_BYTES) {
      activeQuality = 0.65;
      dataUrl = canvas.toDataURL('image/jpeg', activeQuality);
      base64 = dataUrl.split(',')[1] || '';
      estimatedBytes = Math.floor((base64.length * 3) / 4);
    }

    if (estimatedBytes > MAX_SCAN_BINARY_BYTES) {
      throw new Error('Image is too large even after compression. Please try a clearer, closer photo.');
    }

    return {
      imageBase64: base64,
      mimeType: 'image/jpeg',
      previewDataUrl: dataUrl,
      width: targetW,
      height: targetH,
      estimatedBytes,
    };
  } finally {
    cleanup();
  }
}
