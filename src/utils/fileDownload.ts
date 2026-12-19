import { Capacitor } from "@capacitor/core";
import type React from "react";
import { auth } from "../firebase";
import { getApiUrl } from "./apiConfig";
import { mobileForegroundService } from "../services/mobile/foregroundService";

async function buildDownloadAuthHeaders(): Promise<Record<string, string>> {
  try {
    const token = await auth.currentUser?.getIdToken();
    if (token) {
      return { Authorization: `Bearer ${token}` };
    }
  } catch {
    // Ignore token lookup error; caller handles 401/fallback gracefully
  }
  return {};
}

const BLOCKED_DOWNLOAD_SCHEMES = [
  "javascript:",
  "vbscript:",
  "data:text/html",
  "data:text/javascript",
  "data:application/javascript",
  "data:image/svg+xml",
  "file:",
];

const MIME_EXTENSION_MAP: Record<string, string> = {
  "application/pdf": "pdf",
  "application/msword": "doc",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "application/vnd.ms-excel": "xls",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "application/vnd.ms-powerpoint": "ppt",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": "pptx",
  "application/zip": "zip",
  "application/x-zip-compressed": "zip",
  "application/json": "json",
  "text/plain": "txt",
  "text/csv": "csv",
  "text/markdown": "md",
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/gif": "gif",
  "video/mp4": "mp4",
  "video/webm": "webm",
  "audio/mpeg": "mp3",
  "audio/webm": "webm",
  "audio/wav": "wav",
};

const EXTENSION_MIME_MAP: Record<string, string> = Object.fromEntries(
  Object.entries(MIME_EXTENSION_MAP).map(([mime, ext]) => [ext, mime])
);

const activeDownloads = new Set<string>();

export interface DirectDownloadCallbacks {
  onStart?: () => void;
  onSuccess?: (fileName: string) => void;
  onError?: (error: Error) => void;
}

export function sanitizeDownloadFilename(rawName?: string | null, fallback = "attachment"): string {
  const cleaned = String(rawName || fallback)
    .replace(/[\r\n"\\/:*?<>|]+/g, "_")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned || fallback;
}

export function isSafeDownloadUrl(url?: string | null): boolean {
  if (!url || typeof url !== "string") return false;
  const trimmed = url.trim();
  if (!trimmed) return false;
  const lower = trimmed.toLowerCase();

  for (const blocked of BLOCKED_DOWNLOAD_SCHEMES) {
    if (lower.startsWith(blocked)) return false;
  }

  if (lower.startsWith("data:") || lower.startsWith("blob:") || trimmed.startsWith("/")) {
    return true;
  }

  try {
    const parsed = new URL(trimmed);
    const protocol = parsed.protocol.toLowerCase();
    return protocol === "https:" || protocol === "http:";
  } catch {
    return false;
  }
}

export function dataUrlToBlobSync(dataUrl: string): Blob | null {
  try {
    const commaIdx = dataUrl.indexOf(",");
    if (commaIdx === -1) return null;
    const header = dataUrl.slice(5, commaIdx);
    const body = dataUrl.slice(commaIdx + 1);
    const mimeType = (header.split(";")[0] || "application/octet-stream").trim() || "application/octet-stream";
    const isBase64 = /;base64/i.test(header);

    if (isBase64) {
      const binary = atob(body.replace(/\s+/g, ""));
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
      }
      return new Blob([bytes], { type: mimeType });
    }

    return new Blob([decodeURIComponent(body)], { type: mimeType });
  } catch {
    return null;
  }
}

function ensureFilenameExtension(fileName: string, mimeType?: string): string {
  if (/\.[a-zA-Z0-9]{1,8}$/.test(fileName)) return fileName;
  const ext = mimeType ? MIME_EXTENSION_MAP[mimeType.toLowerCase().split(";")[0].trim()] : "";
  return ext ? `${fileName}.${ext}` : fileName;
}

function guessMimeFromFilename(fileName: string): string {
  const match = fileName.toLowerCase().match(/\.([a-z0-9]{1,8})$/);
  if (!match) return "application/octet-stream";
  return EXTENSION_MIME_MAP[match[1]] || "application/octet-stream";
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const res = typeof reader.result === "string" ? reader.result : "";
      const commaIdx = res.indexOf(",");
      if (commaIdx === -1) {
        reject(new Error("Could not encode file data"));
        return;
      }
      resolve(res.slice(commaIdx + 1));
    };
    reader.onerror = () => reject(new Error("Failed reading file blob"));
    reader.readAsDataURL(blob);
  });
}

function triggerAnchorDownload(href: string, fileName: string, revokeAfterMs = 0): void {
  const a = document.createElement("a");
  a.href = href;
  a.download = fileName;
  a.rel = "noopener";
  a.style.display = "none";
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  if (revokeAfterMs > 0) {
    setTimeout(() => {
      try {
        URL.revokeObjectURL(href);
      } catch {
        // Ignore cleanup failure
      }
    }, revokeAfterMs);
  }
}

function triggerHiddenIframeDownload(downloadUrl: string): void {
  const iframe = document.createElement("iframe");
  iframe.style.display = "none";
  iframe.setAttribute("aria-hidden", "true");
  iframe.src = downloadUrl;
  document.body.appendChild(iframe);
  setTimeout(() => {
    try {
      document.body.removeChild(iframe);
    } catch {
      // Ignore cleanup failure
    }
  }, 60_000);
}

/**
 * Returns the backend download proxy path for a safe remote http(s) URL,
 * or the safe URL itself for data:/blob:/relative paths.
 */
export function getMobileDownloadHref(url?: string | null, fileName?: string | null): string {
  if (!isSafeDownloadUrl(url)) return "#";
  const trimmed = url!.trim();
  const safeName = sanitizeDownloadFilename(fileName);

  if (trimmed.startsWith("https://") || trimmed.startsWith("http://")) {
    return getApiUrl(
      `/api/download-file?url=${encodeURIComponent(trimmed)}&name=${encodeURIComponent(safeName)}`
    );
  }

  return trimmed;
}

/**
 * Downloads any attachment (document, photo, video) directly in-app without
 * redirecting the window or opening an external browser tab.
 */
export async function triggerDirectFileDownload(
  rawUrl?: string | null,
  rawFileName?: string | null,
  callbacks?: DirectDownloadCallbacks
): Promise<boolean> {
  if (!isSafeDownloadUrl(rawUrl)) {
    callbacks?.onError?.(new Error("Invalid or unsafe file URL"));
    return false;
  }

  const url = rawUrl!.trim();
  const safeName = sanitizeDownloadFilename(rawFileName);
  const dedupeKey = `${url}::${safeName}`;

  if (activeDownloads.has(dedupeKey)) {
    return true;
  }

  activeDownloads.add(dedupeKey);
  callbacks?.onStart?.();

  try {
    const isAndroidNative = Capacitor.isNativePlatform() && Capacitor.getPlatform() === "android";

    // 1. data: URLs
    if (url.toLowerCase().startsWith("data:")) {
      const blob = dataUrlToBlobSync(url);
      if (!blob) {
        throw new Error("Could not decode attachment data");
      }
      const finalName = ensureFilenameExtension(safeName, blob.type);

      if (isAndroidNative) {
        const base64Data = await blobToBase64(blob);
        const res = await mobileForegroundService.downloadFileNatively({
          base64Data,
          mimeType: blob.type || guessMimeFromFilename(finalName),
          fileName: finalName,
        });
        if (!res.success) {
          throw new Error("Could not save file to Downloads");
        }
        callbacks?.onSuccess?.(res.fileName || finalName);
        return true;
      }

      const blobUrl = URL.createObjectURL(blob);
      triggerAnchorDownload(blobUrl, finalName, 30_000);
      callbacks?.onSuccess?.(finalName);
      return true;
    }

    // 2. blob: URLs
    if (url.toLowerCase().startsWith("blob:")) {
      if (isAndroidNative) {
        const resp = await fetch(url);
        const blob = await resp.blob();
        const finalName = ensureFilenameExtension(safeName, blob.type);
        const base64Data = await blobToBase64(blob);
        const res = await mobileForegroundService.downloadFileNatively({
          base64Data,
          mimeType: blob.type || guessMimeFromFilename(finalName),
          fileName: finalName,
        });
        if (!res.success) {
          throw new Error("Could not save file to Downloads");
        }
        callbacks?.onSuccess?.(res.fileName || finalName);
        return true;
      }

      triggerAnchorDownload(url, safeName);
      callbacks?.onSuccess?.(safeName);
      return true;
    }

    // 3. Remote https:// or relative /... URLs
    if (isAndroidNative) {
      const nativeUrl = url.startsWith("/") ? getApiUrl(url) : url;
      const guessedMime = guessMimeFromFilename(safeName);

      if (nativeUrl.toLowerCase().startsWith("https://")) {
        const nativeRes = await mobileForegroundService.downloadFileNatively({
          url: nativeUrl,
          mimeType: guessedMime,
          fileName: safeName,
        });
        if (nativeRes.success) {
          callbacks?.onSuccess?.(nativeRes.fileName || safeName);
          return true;
        }
      }

      // Fallback on native: fetch bytes via authenticated backend proxy or CORS and save via MediaStore
      const proxyUrl = url.startsWith("/") ? getApiUrl(url) : getMobileDownloadHref(url, safeName);
      const authHeaders = await buildDownloadAuthHeaders();
      const resp = await fetch(proxyUrl, { headers: authHeaders }).catch(() => fetch(nativeUrl, { mode: "cors" }));
      if (!resp || !resp.ok) {
        throw new Error("Failed to download attachment");
      }
      const blob = await resp.blob();
      const finalName = ensureFilenameExtension(safeName, blob.type);
      const base64Data = await blobToBase64(blob);
      const saved = await mobileForegroundService.downloadFileNatively({
        base64Data,
        mimeType: blob.type || guessedMime,
        fileName: finalName,
      });
      if (!saved.success) {
        throw new Error("Could not save file to device Downloads");
      }
      callbacks?.onSuccess?.(saved.fileName || finalName);
      return true;
    }

    // Web / Mobile Browser / Installed PWA / iOS:
    // Fetch into a same-origin Blob so `<a href="blob:..." download>` saves cleanly in-app
    // without navigating away or launching an external Chrome tab.
    const proxyUrl = url.startsWith("/") ? url : getMobileDownloadHref(url, safeName);
    const authHeaders = await buildDownloadAuthHeaders();
    let downloadedBlob: Blob | null = null;

    try {
      const proxyResp = await fetch(proxyUrl, { headers: authHeaders });
      const proxyContentType = (proxyResp.headers.get("content-type") || "").toLowerCase();
      if (proxyResp.ok && !proxyContentType.includes("text/html")) {
        downloadedBlob = await proxyResp.blob();
      }
    } catch {
      // Fall through to direct CORS fetch
    }

    if (!downloadedBlob && url.startsWith("http")) {
      try {
        const directResp = await fetch(url, { mode: "cors" });
        const directType = (directResp.headers.get("content-type") || "").toLowerCase();
        if (directResp.ok && !directType.includes("text/html")) {
          downloadedBlob = await directResp.blob();
        }
      } catch {
        // Fall through
      }
    }

    if (downloadedBlob) {
      const finalName = ensureFilenameExtension(safeName, downloadedBlob.type);
      const blobUrl = URL.createObjectURL(downloadedBlob);
      triggerAnchorDownload(blobUrl, finalName, 30_000);
      callbacks?.onSuccess?.(finalName);
      return true;
    }

    if (url.startsWith("/")) {
      triggerHiddenIframeDownload(proxyUrl);
      callbacks?.onSuccess?.(safeName);
      return true;
    }

    throw new Error("Could not download attachment");
  } catch (err: any) {
    const error = err instanceof Error ? err : new Error(String(err || "Download failed"));
    console.warn("[FileDownload] Direct download error:", error);
    callbacks?.onError?.(error);
    return false;
  } finally {
    setTimeout(() => {
      activeDownloads.delete(dedupeKey);
    }, 800);
  }
}

/**
 * Click handler for download controls: always prevents top-level navigation / redirects
 * and dispatches direct in-app download across Web, PWA, Android, and iOS.
 */
export function handleMobileFileDownload(
  e: React.MouseEvent,
  rawUrl?: string | null,
  rawFileName?: string | null,
  callbacks?: DirectDownloadCallbacks
): void {
  e.preventDefault();
  e.stopPropagation();
  void triggerDirectFileDownload(rawUrl, rawFileName, callbacks);
}
