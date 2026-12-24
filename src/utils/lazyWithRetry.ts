import React, { ComponentType, LazyExoticComponent } from "react";
import { logWarn } from "./logger";

const RELOAD_STORAGE_KEY = "swapskill_chunk_reload_at";
const RELOAD_COOLDOWN_MS = 15000;

export function isDynamicImportError(error: unknown): boolean {
  const msg = String((error as any)?.message || error || "").toLowerCase();
  return (
    msg.includes("failed to fetch dynamically imported module") ||
    msg.includes("importing a module script failed") ||
    msg.includes("error loading dynamically imported module") ||
    msg.includes("loading chunk") ||
    msg.includes("chunkloaderror")
  );
}

function waitMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function safePreload(importer: () => Promise<unknown>): void {
  try {
    void importer().catch((err) => {
      logWarn("chunk.preload", err);
    });
  } catch {
    // Ignore synchronous preload errors
  }
}

export function lazyWithRetry<T extends ComponentType<any>>(
  importer: () => Promise<{ default: T }>,
  moduleName?: string,
  devFallbackPath?: string
): LazyExoticComponent<T> {
  return React.lazy(async () => {
    const delays = [300, 800];
    let lastError: unknown;

    for (let attempt = 0; attempt <= delays.length; attempt++) {
      try {
        if (
          attempt > 0 &&
          import.meta.env?.DEV &&
          devFallbackPath &&
          typeof window !== "undefined"
        ) {
          const bustUrl = `${devFallbackPath}${devFallbackPath.includes("?") ? "&" : "?"}retry=${Date.now()}_${attempt}`;
          return await import(/* @vite-ignore */ bustUrl);
        }
        return await importer();
      } catch (err) {
        lastError = err;
        if (!isDynamicImportError(err) || attempt === delays.length) {
          break;
        }
        await waitMs(delays[attempt]);
      }
    }

    if (typeof window !== "undefined" && isDynamicImportError(lastError)) {
      try {
        const lastReloadRaw = window.sessionStorage?.getItem(RELOAD_STORAGE_KEY);
        const lastReloadAt = lastReloadRaw ? Number(lastReloadRaw) : 0;
        const now = Date.now();
        if (!lastReloadAt || now - lastReloadAt > RELOAD_COOLDOWN_MS) {
          window.sessionStorage?.setItem(RELOAD_STORAGE_KEY, String(now));
          window.location.reload();
          // Keep promise pending briefly while browser navigates so ErrorBoundary does not flash
          await waitMs(3000);
        }
      } catch {
        // Fallback to ErrorBoundary below
      }
    }

    if (moduleName && typeof console !== "undefined") {
      console.warn(`[lazyWithRetry] Failed to load module ${moduleName}:`, lastError);
    }
    throw lastError;
  });
}
