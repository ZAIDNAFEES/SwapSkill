/**
 * Cloudinary Production Upload Service for SwapSkill
 *
 * Requirements:
 * - Uses VITE_CLOUDINARY_CLOUD_NAME and VITE_CLOUDINARY_UPLOAD_PRESET for unsigned uploads.
 * - Integrates image optimization/compression before uploading (preserving aspect ratios, max dimensions).
 * - Injects Cloudinary automatic performance transformations (f_auto, q_auto).
 * - CRITICAL: When Cloudinary is configured, fails fast with actionable errors rather than
 *   silently dumping multi-megabyte Base64 strings into Firestore documents.
 */

import { optimizeImage, applyCloudinaryAutoOptimization } from "./imageCompressor";

export interface CloudinaryConfig {
  cloudName: string;
  uploadPreset: string;
  isConfigured: boolean;
}

export interface CloudinaryUploadOptions {
  type?: "profile" | "cover" | "chat" | "other";
  folder?: string;
  fileName?: string;
  onProgress?: (progressPercent: number) => void;
  // If true and Cloudinary is NOT configured, returns an aggressively compressed local thumbnail (offline dev only)
  allowDevOfflineFallback?: boolean;
}

const ALLOWED_UPLOAD_MIME_TYPES = new Set([
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/webp",
  "image/gif",
]);

const ALLOWED_CLOUDINARY_FOLDERS = new Set([
  "swap_skill_profiles",
  "swap_skill_chat",
  "swap_skill_verifications",
  "swap_skill_battles",
]);

const MAX_IMAGE_INPUT_BYTES = 20 * 1024 * 1024;

function isSafeCloudinarySlug(val: string): boolean {
  return /^[a-zA-Z0-9_-]{1,80}$/.test(val);
}

/**
 * Reads Cloudinary credentials from Vite environment variables or validated local storage overrides.
 */
export function getCloudinaryConfig(): CloudinaryConfig {
  let savedCloudName = "";
  let savedUploadPreset = "";

  try {
    if (typeof window !== "undefined" && window.localStorage) {
      const rawCloud = window.localStorage.getItem("cloudinary_cloud_name") || "";
      const rawPreset = window.localStorage.getItem("cloudinary_upload_preset") || "";
      if (isSafeCloudinarySlug(rawCloud.trim())) savedCloudName = rawCloud.trim();
      if (isSafeCloudinarySlug(rawPreset.trim())) savedUploadPreset = rawPreset.trim();
    }
  } catch (_) {
    // Ignore storage errors in restricted contexts
  }

  const cloudName = (
    ((import.meta as any).env?.VITE_CLOUDINARY_CLOUD_NAME as string) ||
    savedCloudName ||
    ""
  ).trim();

  const uploadPreset = (
    ((import.meta as any).env?.VITE_CLOUDINARY_UPLOAD_PRESET as string) ||
    savedUploadPreset ||
    ""
  ).trim();

  return {
    cloudName,
    uploadPreset,
    isConfigured: Boolean(
      cloudName &&
      uploadPreset &&
      isSafeCloudinarySlug(cloudName) &&
      isSafeCloudinarySlug(uploadPreset)
    ),
  };
}

/**
 * Checks if Cloudinary is configured for production uploads.
 */
export function isCloudinaryConfigured(): boolean {
  const { isConfigured } = getCloudinaryConfig();
  return isConfigured;
}

export async function uploadImageToCloudinary(
  fileOrBlob: File | Blob,
  options: CloudinaryUploadOptions = {}
): Promise<string> {
  if (!fileOrBlob || fileOrBlob.size <= 0) {
    throw new Error("Invalid empty image file.");
  }
  if (fileOrBlob.size > MAX_IMAGE_INPUT_BYTES) {
    throw new Error("Image exceeds the 20MB upload limit.");
  }
  if (fileOrBlob.type && !ALLOWED_UPLOAD_MIME_TYPES.has(fileOrBlob.type.toLowerCase())) {
    throw new Error("Unsupported image type. Only JPEG, PNG, WEBP, and GIF images are allowed.");
  }

  const { cloudName, uploadPreset, isConfigured } = getCloudinaryConfig();
  const type = options.type || "other";
  const isProfile = type === "profile";
  const isCover = type === "cover";
  const defaultFolder = isProfile || isCover ? "swap_skill_profiles" : "swap_skill_chat";
  const requestedFolder = (options.folder || "").trim();
  const folder = ALLOWED_CLOUDINARY_FOLDERS.has(requestedFolder) ? requestedFolder : defaultFolder;

  options.onProgress?.(5);

  // 1. Single-pass high-clarity optimization before upload (minimizes storage & avoids double-compression)
  const optimizedBlob = await optimizeImage(fileOrBlob, {
    type: isProfile ? "profile" : "other",
    maxWidth: isProfile ? 800 : isCover ? 1600 : 1440,
    maxHeight: isProfile ? 800 : isCover ? 800 : 1440,
    quality: 0.87,
    outputFormat: "image/webp",
  });

  options.onProgress?.(20);

  // 2. Production Path: Cloudinary is configured
  if (isConfigured) {
    return new Promise<string>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open("POST", `https://api.cloudinary.com/v1_1/${encodeURIComponent(cloudName)}/image/upload`, true);

      xhr.upload.onprogress = (e) => {
        if (e.lengthComputable) {
          const percent = Math.round((e.loaded / e.total) * 100);
          options.onProgress?.(Math.max(20, percent));
        }
      };

      xhr.onload = () => {
        if (xhr.status >= 200 && xhr.status < 300) {
          try {
            const data = JSON.parse(xhr.responseText);
            if (data.secure_url) {
              options.onProgress?.(100);
              const optimizedUrl = applyCloudinaryAutoOptimization(data.secure_url);
              resolve(optimizedUrl);
            } else {
              reject(new Error("Cloudinary response missing secure_url"));
            }
          } catch (parseErr) {
            reject(new Error("Invalid response received from Cloudinary"));
          }
        } else {
          try {
            const errData = JSON.parse(xhr.responseText);
            const msg = errData.error?.message || `Cloudinary upload failed with status ${xhr.status}`;
            reject(new Error(msg));
          } catch (_) {
            reject(new Error(`Cloudinary server error (${xhr.status}). Verify cloud name & upload preset.`));
          }
        }
      };

      xhr.onerror = () => {
        reject(new Error("Network connection failed during image upload. Please check your internet connection."));
      };

      xhr.onabort = () => {
        reject(new Error("Image upload was cancelled"));
      };

      const formData = new FormData();
      const ext = optimizedBlob.type === "image/webp" ? "webp" : "jpg";
      const safeFileName = options.fileName || `${type}_${Date.now()}.${ext}`;
      formData.append("file", optimizedBlob, safeFileName);
      formData.append("upload_preset", uploadPreset);
      formData.append("folder", folder);

      xhr.send(formData);
    });
  }

  // 3. Fallback Path: Cloudinary NOT configured (sandbox/dev mode only)
  if (options.allowDevOfflineFallback !== false) {
    console.warn(
      "[Cloudinary] VITE_CLOUDINARY_CLOUD_NAME or VITE_CLOUDINARY_UPLOAD_PRESET is missing. Using lightweight compressed fallback for local preview."
    );

    // Compact WebP keeps local preview clear while staying small inside Firestore
    const microBlob = await optimizeImage(optimizedBlob, {
      maxWidth: 960,
      maxHeight: 960,
      quality: 0.78,
      outputFormat: "image/webp",
    });

    options.onProgress?.(60);

    return new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        options.onProgress?.(100);
        resolve(reader.result as string);
      };
      reader.onerror = () => reject(new Error("Failed to process local image"));
      reader.readAsDataURL(microBlob);
    });
  }

  throw new Error("Cloudinary image storage is not configured (VITE_CLOUDINARY_CLOUD_NAME or VITE_CLOUDINARY_UPLOAD_PRESET is missing).");
}

const ALLOWED_VIDEO_MIME_TYPES = new Set([
  "video/mp4",
  "video/webm",
  "video/quicktime",
  "video/x-m4v",
]);
const MAX_VIDEO_INPUT_BYTES = 35 * 1024 * 1024;

export async function uploadVideoToCloudinary(
  fileOrBlob: File | Blob,
  options: CloudinaryUploadOptions = {}
): Promise<string> {
  if (!fileOrBlob || fileOrBlob.size <= 0) {
    throw new Error("Invalid empty video file.");
  }
  if (fileOrBlob.size > MAX_VIDEO_INPUT_BYTES) {
    throw new Error("Video exceeds the 35MB upload limit.");
  }
  if (fileOrBlob.type && !ALLOWED_VIDEO_MIME_TYPES.has(fileOrBlob.type.toLowerCase())) {
    throw new Error("Unsupported video format. Please upload MP4, WebM, or MOV video.");
  }

  const { cloudName, uploadPreset, isConfigured } = getCloudinaryConfig();
  if (!isConfigured) {
    throw new Error("Video uploads require Cloudinary configuration.");
  }

  const requestedFolder = (options.folder || "").trim();
  const folder = ALLOWED_CLOUDINARY_FOLDERS.has(requestedFolder) ? requestedFolder : "swap_skill_battles";
  options.onProgress?.(10);

  return new Promise<string>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `https://api.cloudinary.com/v1_1/${encodeURIComponent(cloudName)}/video/upload`, true);

    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) {
        const percent = Math.round((e.loaded / e.total) * 100);
        options.onProgress?.(Math.max(15, percent));
      }
    };

    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          const data = JSON.parse(xhr.responseText);
          if (data.secure_url) {
            options.onProgress?.(100);
            resolve(String(data.secure_url));
          } else {
            reject(new Error("Cloudinary response missing secure_url"));
          }
        } catch {
          reject(new Error("Invalid response received from Cloudinary"));
        }
      } else {
        try {
          const errData = JSON.parse(xhr.responseText);
          const msg = errData.error?.message || `Cloudinary video upload failed (${xhr.status})`;
          reject(new Error(msg));
        } catch {
          reject(new Error(`Cloudinary server error (${xhr.status}) during video upload.`));
        }
      }
    };

    xhr.onerror = () => {
      reject(new Error("Network connection failed during video upload."));
    };
    xhr.onabort = () => {
      reject(new Error("Video upload was cancelled."));
    };

    const formData = new FormData();
    const safeFileName = options.fileName || `faceoff_video_${Date.now()}.mp4`;
    formData.append("file", fileOrBlob, safeFileName);
    formData.append("upload_preset", uploadPreset);
    formData.append("folder", folder);
    xhr.send(formData);
  });
}

