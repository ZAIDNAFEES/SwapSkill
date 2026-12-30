import { useSyncExternalStore } from "react";
import { Capacitor } from "@capacitor/core";
import { App as CapApp } from "@capacitor/app";

let isDocVisible = typeof document !== "undefined" ? document.visibilityState !== "hidden" : true;
let isNativeForeground = true;
let listenersAttached = false;
const subscribers = new Set<() => void>();

function notifySubscribers() {
  subscribers.forEach((cb) => {
    try {
      cb();
    } catch {
      // INTENTIONAL: Foreground listener errors must not break sibling subscribers.
    }
  });
}

function attachGlobalListeners() {
  if (listenersAttached || typeof document === "undefined") return;
  listenersAttached = true;

  document.addEventListener("visibilitychange", () => {
    const nextVisible = document.visibilityState !== "hidden";
    if (nextVisible !== isDocVisible) {
      isDocVisible = nextVisible;
      notifySubscribers();
    }
  });

  if (Capacitor.isNativePlatform()) {
    CapApp.addListener("appStateChange", (state) => {
      const nextNative = Boolean(state.isActive);
      if (nextNative !== isNativeForeground) {
        isNativeForeground = nextNative;
        notifySubscribers();
      }
    }).catch(() => {
      // INTENTIONAL: Native appStateChange listener is unavailable on non-native environments.
    });
  }
}

export function getIsAppForeground(): boolean {
  return isDocVisible && isNativeForeground;
}

export function useAppForeground(): boolean {
  return useSyncExternalStore(
    (onStoreChange) => {
      attachGlobalListeners();
      subscribers.add(onStoreChange);
      return () => {
        subscribers.delete(onStoreChange);
      };
    },
    getIsAppForeground,
    () => true
  );
}
