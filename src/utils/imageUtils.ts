/**
 * Maximum raw image upload size accepted before client-side compression (10MB).
 */
export const MAX_AVATAR_FILE_BYTES = 10 * 1024 * 1024;

/**
 * Explicit image MIME allowlist (intentionally excludes image/svg+xml).
 */
export const ALLOWED_IMAGE_UPLOAD_MIMES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'image/avif',
  'image/gif',
]);

const ALLOWED_IMAGE_EXT_RE = /\.(jpe?g|png|webp|avif|gif)$/i;

export function isAllowedImageUploadFile(file: Pick<File, 'type' | 'name'>): boolean {
  const mime = String(file?.type || '').trim().toLowerCase();
  if (mime) {
    return ALLOWED_IMAGE_UPLOAD_MIMES.has(mime);
  }
  return ALLOWED_IMAGE_EXT_RE.test(String(file?.name || '').trim());
}

function tryEncodeCanvas(
  canvas: HTMLCanvasElement,
  mime: 'image/avif' | 'image/webp' | 'image/jpeg',
  quality: number
): string | null {
  try {
    const prefix = `data:${mime};base64,`;
    const out = canvas.toDataURL(mime, quality);
    if (typeof out === 'string' && out.startsWith(prefix) && out.length > prefix.length) {
      return out;
    }
  } catch {}
  return null;
}

/**
 * Compresses an image File in the browser into a square-bounded base64 Data URL.
 * Prefers the smallest truly supported encoding among AVIF, WebP, and JPEG.
 */
export function compressImageFileToBase64(
  file: File,
  maxDim: number = 200,
  quality: number = 0.8
): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (loadEvent) => {
      const img = new window.Image();
      img.onload = () => {
        try {
          let width = img.width;
          let height = img.height;
          if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
            reject(new Error('IMAGE_DECODE_ERROR'));
            return;
          }
          if (width > maxDim || height > maxDim) {
            if (width > height) {
              height = Math.max(1, Math.round((height * maxDim) / width));
              width = maxDim;
            } else {
              width = Math.max(1, Math.round((width * maxDim) / height));
              height = maxDim;
            }
          }

          const canvas = document.createElement('canvas');
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext('2d');
          if (!ctx) {
            reject(new Error('CANVAS_UNAVAILABLE'));
            return;
          }
          // Preserve alpha for AVIF/WebP candidates
          ctx.drawImage(img, 0, 0, width, height);

          const candidates: string[] = [];
          const avifDataUrl = tryEncodeCanvas(canvas, 'image/avif', quality);
          if (avifDataUrl) candidates.push(avifDataUrl);

          const webpDataUrl = tryEncodeCanvas(canvas, 'image/webp', quality);
          if (webpDataUrl) candidates.push(webpDataUrl);

          // Render onto a solid background before JPEG fallback so transparent PNGs never turn black
          const jpegCanvas = document.createElement('canvas');
          jpegCanvas.width = width;
          jpegCanvas.height = height;
          const jpegCtx = jpegCanvas.getContext('2d');
          if (jpegCtx) {
            jpegCtx.fillStyle = '#FFFFFF';
            jpegCtx.fillRect(0, 0, width, height);
            jpegCtx.drawImage(img, 0, 0, width, height);
            const jpegDataUrl = tryEncodeCanvas(jpegCanvas, 'image/jpeg', quality);
            if (jpegDataUrl) candidates.push(jpegDataUrl);
          } else {
            const jpegDataUrl = tryEncodeCanvas(canvas, 'image/jpeg', quality);
            if (jpegDataUrl) candidates.push(jpegDataUrl);
          }

          if (candidates.length === 0) {
            reject(new Error('CANVAS_UNAVAILABLE'));
            return;
          }

          let best = candidates[0];
          for (let i = 1; i < candidates.length; i++) {
            if (candidates[i].length < best.length) {
              best = candidates[i];
            }
          }
          resolve(best);
        } catch (err) {
          reject(err);
        }
      };
      img.onerror = () => reject(new Error('IMAGE_DECODE_ERROR'));
      img.src = String(loadEvent.target?.result || '');
    };
    reader.onerror = () => reject(new Error('FILE_READ_ERROR'));
    reader.readAsDataURL(file);
  });
}
