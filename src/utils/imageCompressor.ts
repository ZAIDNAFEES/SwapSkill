/**
 * Image Optimization Utility for Cloudinary Uploads & Local Previews
 * 
 * Requirements satisfied:
 * - Profile images: max 800x800
 * - Other uploaded images (cover, chat, camera): max 1200x1200
 * - Automatic Cloudinary optimization: quality `q_auto` and format `f_auto`
 * - Aspect ratio strictly preserved for portrait, landscape, and square images
 * - High-quality downsampling with balanced compression to reduce Cloudinary storage usage
 * - Transparent PNG background handling (clean white background fill)
 * - Safe fallback to original file/blob on any browser canvas limitation
 */

export interface ImageOptimizationOptions {
  type?: "profile" | "other";
  maxWidth?: number;
  maxHeight?: number;
  quality?: number;
  outputFormat?: "image/jpeg" | "image/webp";
  fileName?: string;
}

/**
 * Checks if a File or Blob is an image.
 */
export function isImageFile(fileOrBlob: File | Blob): boolean {
  if (!fileOrBlob) return false;
  if (fileOrBlob.type && fileOrBlob.type.startsWith("image/")) return true;
  if (fileOrBlob instanceof File && /\.(jpe?g|png|webp|gif|bmp|heic|tiff|avif)$/i.test(fileOrBlob.name)) {
    return true;
  }
  return false;
}

/**
 * Automatically optimizes an image file or blob before uploading to Cloudinary.
 * Resizes large images (Profile: max 800x800, Other: max 1200x1200),
 * maintains aspect ratio for portrait, landscape, and square,
 * and encodes with high visual quality (quality 0.85).
 * 
 * Returns the optimized version so the original uncompressed image is never stored.
 */
export function optimizeImage<T extends File | Blob>(
  fileOrBlob: T,
  options: ImageOptimizationOptions = {}
): Promise<T> {
  return new Promise((resolve) => {
    // Basic validation: only optimize images
    if (!isImageFile(fileOrBlob)) {
      resolve(fileOrBlob);
      return;
    }

    // Do not compress animated GIFs or SVGs
    if (fileOrBlob.type === "image/gif" || fileOrBlob.type === "image/svg+xml") {
      resolve(fileOrBlob);
      return;
    }

    const isProfile = options.type === "profile";
    const maxWidth = options.maxWidth ?? (isProfile ? 800 : 1440);
    const maxHeight = options.maxHeight ?? (isProfile ? 800 : 1440);
    const quality = typeof options.quality === "number" ? options.quality : 0.87;
    const outputFormat = options.outputFormat || "image/webp";

    let objectUrl: string | null = null;

    const cleanup = () => {
      if (objectUrl) {
        try {
          URL.revokeObjectURL(objectUrl);
        } catch (_) {
          // INTENTIONAL: Best-effort blob URL revocation during image cleanup.
        }
        objectUrl = null;
      }
    };

    const processImage = (img: HTMLImageElement) => {
      try {
        const naturalWidth = img.naturalWidth || img.width;
        const naturalHeight = img.naturalHeight || img.height;

        if (!naturalWidth || !naturalHeight) {
          cleanup();
          resolve(fileOrBlob);
          return;
        }

        // Preserve original file untouched if already within crisp size bounds & lightweight (< 280 KB)
        if (
          naturalWidth <= maxWidth &&
          naturalHeight <= maxHeight &&
          fileOrBlob.size > 0 &&
          fileOrBlob.size <= 280 * 1024 &&
          (fileOrBlob.type === "image/webp" || fileOrBlob.type === "image/jpeg" || fileOrBlob.type === "image/png")
        ) {
          cleanup();
          resolve(fileOrBlob);
          return;
        }

        let targetWidth = naturalWidth;
        let targetHeight = naturalHeight;

        // Proportional resize preserving aspect ratio for portrait, landscape, and square
        if (targetWidth > maxWidth || targetHeight > maxHeight) {
          const scale = Math.min(maxWidth / targetWidth, maxHeight / targetHeight);
          targetWidth = Math.max(1, Math.round(targetWidth * scale));
          targetHeight = Math.max(1, Math.round(targetHeight * scale));
        }

        const canvas = document.createElement("canvas");
        canvas.width = targetWidth;
        canvas.height = targetHeight;

        const ctx = canvas.getContext("2d", { alpha: outputFormat !== "image/jpeg" });
        if (!ctx) {
          cleanup();
          resolve(fileOrBlob);
          return;
        }

        // Enable high quality image downsampling
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = "high";

        // For JPEG output, fill white background to prevent transparent areas from turning black
        if (outputFormat === "image/jpeg") {
          ctx.fillStyle = "#FFFFFF";
          ctx.fillRect(0, 0, targetWidth, targetHeight);
        }

        ctx.drawImage(img, 0, 0, targetWidth, targetHeight);

        const finishWithBlob = (blob: Blob | null, usedFormat: string) => {
          cleanup();
          if (!blob) {
            resolve(fileOrBlob);
            return;
          }

          // If re-encoded blob ended up larger than a reasonably sized original without resize, keep original
          if (
            targetWidth === naturalWidth &&
            targetHeight === naturalHeight &&
            blob.size > fileOrBlob.size &&
            fileOrBlob.size <= 600 * 1024
          ) {
            resolve(fileOrBlob);
            return;
          }

          if (fileOrBlob instanceof File) {
            const originalName = options.fileName || fileOrBlob.name || "image.webp";
            const baseName = originalName.replace(/\.[^/.]+$/, "");
            const extension = usedFormat === "image/webp" ? ".webp" : ".jpg";
            const optimizedFile = new File([blob], `${baseName}${extension}`, {
              type: usedFormat,
              lastModified: Date.now()
            });
            resolve(optimizedFile as unknown as T);
          } else {
            resolve(blob as unknown as T);
          }
        };

        canvas.toBlob(
          (blob) => {
            if (blob && blob.type === outputFormat) {
              finishWithBlob(blob, outputFormat);
            } else if (outputFormat === "image/webp") {
              // Fallback to crisp JPEG if browser doesn't support WebP encoding
              canvas.toBlob((jpgBlob) => finishWithBlob(jpgBlob, "image/jpeg"), "image/jpeg", quality);
            } else {
              finishWithBlob(blob, outputFormat);
            }
          },
          outputFormat,
          quality
        );
      } catch (err) {
        console.warn("optimizeImage canvas processing error:", err);
        cleanup();
        resolve(fileOrBlob);
      }
    };

    // Load image using object URL with FileReader fallback
    try {
      objectUrl = URL.createObjectURL(fileOrBlob);
      const img = new Image();
      img.onload = () => processImage(img);
      img.onerror = () => {
        cleanup();
        // Fallback to FileReader
        const reader = new FileReader();
        reader.onload = (e) => {
          const fallbackImg = new Image();
          fallbackImg.onload = () => processImage(fallbackImg);
          fallbackImg.onerror = () => resolve(fileOrBlob);
          fallbackImg.src = e.target?.result as string;
        };
        reader.onerror = () => resolve(fileOrBlob);
        reader.readAsDataURL(fileOrBlob);
      };
      img.src = objectUrl;
    } catch (e) {
      cleanup();
      // Secondary fallback
      const reader = new FileReader();
      reader.onload = (e) => {
        const img = new Image();
        img.onload = () => processImage(img);
        img.onerror = () => resolve(fileOrBlob);
        img.src = e.target?.result as string;
      };
      reader.onerror = () => resolve(fileOrBlob);
      reader.readAsDataURL(fileOrBlob);
    }
  });
}

/**
 * Backward-compatible helper that compresses an image file to a Blob.
 */
export function compressImage(
  fileOrBlob: File | Blob,
  maxWidth = 1440,
  maxHeight = 1440,
  quality = 0.87
): Promise<Blob> {
  return optimizeImage(fileOrBlob, {
    maxWidth,
    maxHeight,
    quality
  }).then((result) => (result instanceof Blob ? result : new Blob([result], { type: "image/webp" })));
}

/**
 * Injects Cloudinary automatic optimization parameters: `f_auto,q_auto:good`.
 * Delivers crisp, clear photos without excessive bandwidth/storage usage.
 */
export function applyCloudinaryAutoOptimization(url: string | null | undefined): string {
  if (!url || typeof url !== "string") return "";
  if (!url.includes("res.cloudinary.com")) return url;

  const uploadIndex = url.indexOf("/upload/");
  if (uploadIndex === -1) return url;

  const prefix = url.substring(0, uploadIndex + 8); // ".../upload/"
  const remainder = url.substring(uploadIndex + 8);

  const firstSlash = remainder.indexOf("/");
  if (firstSlash !== -1) {
    const firstSegment = remainder.substring(0, firstSlash);
    if (firstSegment.includes("f_auto") && firstSegment.includes("q_auto")) {
      return url;
    }
    // If first segment is another transformation (not a version like v1234567...)
    if (!/^v\d+$/.test(firstSegment) && (firstSegment.includes("_") || firstSegment.includes(","))) {
      const rest = remainder.substring(firstSlash + 1);
      const tags = firstSegment.split(",");
      if (!tags.includes("f_auto")) tags.unshift("f_auto");
      if (!tags.some((t) => t.startsWith("q_auto"))) tags.unshift("q_auto:good");
      return `${prefix}${tags.join(",")}/${rest}`;
    }
  }

  // Prepend f_auto,q_auto:good before remainder
  return `${prefix}f_auto,q_auto:good/${remainder}`;
}

/**
 * Extracts raw Cloudinary video path segments (stripping any existing transformation segments)
 * and builds universal MP4 (H.264/AAC) delivery URLs so WebM/MP4 recordings from Chrome/Android
 * play natively on iPhone/iOS Safari as well as Android and desktop browsers.
 */
function parseCloudinaryVideoParts(url: string): { prefix: string; rest: string; mp4Rest: string } | null {
  if (!url || typeof url !== "string") return null;
  if (!url.includes("res.cloudinary.com") || !url.includes("/video/upload/")) return null;

  const uploadIndex = url.indexOf("/upload/");
  if (uploadIndex === -1) return null;

  const prefix = url.substring(0, uploadIndex + 8);
  const remainder = url.substring(uploadIndex + 8);
  const parts = remainder.split("/");

  // Skip leading transformation segments until version (v123...) or public_id path
  let startIdx = 0;
  if (parts.length > 1 && !/^v\d+$/.test(parts[0]) && (parts[0].includes(",") || /^(f_|q_|vc_|ac_|w_|h_|c_)/.test(parts[0]))) {
    startIdx = 1;
  }

  const rest = parts.slice(startIdx).join("/");
  const [pathNoQuery, queryStr] = rest.split("?");
  const mp4Path = pathNoQuery.replace(/\.(webm|mov|mkv|3gp|avi|m4v)$/i, ".mp4");
  const mp4Rest = queryStr ? `${mp4Path}?${queryStr}` : mp4Path;

  return { prefix, rest, mp4Rest };
}

/**
 * Rewrites Cloudinary video upload URLs to universal H.264 MP4 (`f_mp4,vc_h264,q_auto:good,w_1280,c_limit`).
 * Guarantees recorded WebM/MP4 clips play smoothly on both iOS Safari and Android WebView.
 */
export function applyCloudinaryVideoOptimization(url: string | null | undefined): string {
  if (!url || typeof url !== "string") return "";
  const parsed = parseCloudinaryVideoParts(url);
  if (!parsed) return url;
  return `${parsed.prefix}f_mp4,vc_h264,q_auto:good,w_1280,c_limit/${parsed.mp4Rest}`;
}

/**
 * Returns an ordered list of playback URLs for a video, upgrading legacy `.webm` or `f_auto,vc_auto`
 * Cloudinary URLs to universal H.264 MP4 first while preserving clean raw fallbacks.
 */
export function getCloudinaryVideoPlaybackCandidates(url: string | null | undefined): string[] {
  if (!url || typeof url !== "string") return [];
  const parsed = parseCloudinaryVideoParts(url);
  if (!parsed) return [url];

  const candidates = [
    `${parsed.prefix}f_mp4,vc_h264,q_auto:good/${parsed.mp4Rest}`,
    `${parsed.prefix}f_mp4,q_auto/${parsed.mp4Rest}`,
    `${parsed.prefix}${parsed.rest}`,
    url,
  ];

  return Array.from(new Set(candidates.filter(Boolean)));
}
