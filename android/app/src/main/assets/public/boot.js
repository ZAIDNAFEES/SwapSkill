(function () {
  try {
    var search = window.location.search || "";
    var path = window.location.pathname || "";
    var hash = window.location.hash || "";
    var isCallLaunch =
      /^\/call\/[^/?#]+/.test(path) ||
      /[?&](?:callId|autoAccept|alreadyAccepted|autoJoinLive)=/i.test(search) ||
      /(?:callId|autoAccept|alreadyAccepted|autoJoinLive)=/i.test(hash);
    if (isCallLaunch) {
      document.documentElement.style.background = "#0B0C10";
      document.body.style.background = "#0B0C10";
      var rootEl = document.getElementById("root");
      if (rootEl) {
        var params = new URLSearchParams(search);
        var callerName = (params.get("callerName") || "").trim();
        var wrap = document.createElement("div");
        wrap.style.cssText =
          "display:flex;flex-direction:column;align-items:center;justify-content:center;height:100vh;height:100dvh;background:#0B0C10;color:#FFFFFF;font-family:Inter,-apple-system,BlinkMacSystemFont,sans-serif;-webkit-user-select:none;user-select:none;";
        if (callerName) {
          var nameEl = document.createElement("div");
          nameEl.style.cssText =
            "font-size:22px;font-weight:600;letter-spacing:-0.02em;margin-bottom:10px;max-width:280px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;";
          nameEl.textContent = callerName;
          wrap.appendChild(nameEl);
        }
        var statusEl = document.createElement("div");
        statusEl.style.cssText =
          "display:flex;align-items:center;gap:8px;font-size:13px;font-weight:500;color:rgba(255,255,255,0.75);";
        var dotEl = document.createElement("span");
        dotEl.style.cssText =
          "width:6px;height:6px;border-radius:9999px;background:#38BDF8;display:inline-block;";
        var labelEl = document.createElement("span");
        labelEl.textContent = "Connecting...";
        statusEl.appendChild(dotEl);
        statusEl.appendChild(labelEl);
        wrap.appendChild(statusEl);
        rootEl.textContent = "";
        rootEl.appendChild(wrap);
      }
    }
  } catch (_) {}
})();

(function () {
  var shown = false;

  function clearStaleCaches() {
    try {
      if (window.caches && typeof window.caches.keys === "function") {
        window.caches
          .keys()
          .then(function (keys) {
            for (var i = 0; i < keys.length; i++) {
              if (keys[i] !== "swap-auth-cache") {
                window.caches.delete(keys[i]);
              }
            }
          })
          .catch(function () {});
      }
    } catch (_) {}
  }

  function showFallback(msg) {
    if (shown || window.__SWAPSKILL_BOOTED__ || window.__SWAPSKILL_MODULES_LOADED__) return;
    var box = document.getElementById("boot-fallback-action");
    var txt = document.getElementById("boot-fallback-msg");
    if (!box) return;
    shown = true;
    if (txt && msg) txt.textContent = msg;
    box.style.display = "flex";
  }

  function tryAutoRecover(reason) {
    if (window.__SWAPSKILL_BOOTED__ || window.__SWAPSKILL_MODULES_LOADED__) return;
    clearStaleCaches();
    try {
      var k = "swapskill_boot_retry_at";
      var last = Number(sessionStorage.getItem(k) || "0");
      var now = Date.now();
      if (!last || now - last > 15000) {
        sessionStorage.setItem(k, String(now));
        window.location.reload();
        return;
      }
    } catch (_) {}
    showFallback(reason || "Failed to load application modules.");
  }

  var reloadBtn = document.getElementById("boot-reload-btn");
  if (reloadBtn) {
    reloadBtn.addEventListener("click", function () {
      try {
        sessionStorage.removeItem("swapskill_boot_retry_at");
        sessionStorage.removeItem("swapskill_chunk_reload_at");
        clearStaleCaches();
      } catch (_) {}
      window.location.reload();
    });
  }

  function formatFailedFile(raw) {
    if (!raw) return "";
    var s = String(raw).trim();
    if (!s) return "";
    try {
      if (/^https?:\/\//i.test(s) || s.charAt(0) === "/") {
        var u = new URL(s, window.location.origin);
        return u.pathname || s;
      }
    } catch (_) {}
    var q = s.indexOf("?");
    if (q !== -1) s = s.slice(0, q);
    return s;
  }

  function extractFailedFile(text, fallbackUrl) {
    var direct = formatFailedFile(fallbackUrl);
    if (direct) return direct;
    if (!text) return "";
    var str = String(text);
    var match = str.match(/(?:https?:\/\/[^\s"'()<>]+|\/(?:assets|src)\/[^\s"'()<>]+|[A-Za-z0-9_.-]+\.(?:m?js|tsx?|css)(?:\?[^\s"'()<>]*)?)/i);
    return match ? formatFailedFile(match[0]) : "";
  }

  function buildModuleFailureMessage(failedFile) {
    return failedFile
      ? "Unable to load app modules (" + failedFile + "). Tap Reload App."
      : "Unable to load app modules. Tap Reload App.";
  }

  window.addEventListener("vite:preloadError", function (ev) {
    if (window.__SWAPSKILL_BOOTED__) return;
    if (ev && typeof ev.preventDefault === "function") ev.preventDefault();
    var payload = ev && ev.payload;
    var failedFile = extractFailedFile(payload && (payload.message || payload), payload && payload.url);
    tryAutoRecover(
      failedFile
        ? "Unable to load latest app version (" + failedFile + "). Tap Reload App."
        : "Unable to load latest app version. Tap Reload App."
    );
  });

  window.addEventListener(
    "error",
    function (ev) {
      if (window.__SWAPSKILL_BOOTED__ || window.__SWAPSKILL_MODULES_LOADED__) return;
      var isScriptOrLinkEl =
        ev && ev.target && (ev.target.tagName === "SCRIPT" || ev.target.tagName === "LINK");
      if (isScriptOrLinkEl) {
        var src = ev.target.src || ev.target.href || "";
        if (src && src.indexOf(window.location.origin) !== 0 && src.charAt(0) !== "/") return;
        tryAutoRecover(buildModuleFailureMessage(formatFailedFile(src)));
        return;
      }
      var isRuntimeErr = typeof ErrorEvent !== "undefined" && ev instanceof ErrorEvent;
      if (!isRuntimeErr) return;
      var msg = ev && ev.message ? String(ev.message) : "";
      var lower = msg.toLowerCase();
      if (
        lower.indexOf("dynamically imported module") !== -1 ||
        lower.indexOf("chunkloaderror") !== -1 ||
        lower.indexOf("loading chunk") !== -1
      ) {
        tryAutoRecover(buildModuleFailureMessage(extractFailedFile(msg, ev.filename)));
      }
    },
    true
  );

  window.addEventListener("unhandledrejection", function (ev) {
    if (window.__SWAPSKILL_BOOTED__ || window.__SWAPSKILL_MODULES_LOADED__) return;
    var r = ev && ev.reason;
    var rawMsg = r ? String((r && r.message) || r) : "";
    var msg = rawMsg.toLowerCase();
    if (
      msg.indexOf("dynamically imported module") !== -1 ||
      msg.indexOf("importing a module") !== -1 ||
      msg.indexOf("loading chunk") !== -1 ||
      msg.indexOf("chunkloaderror") !== -1
    ) {
      tryAutoRecover(buildModuleFailureMessage(extractFailedFile(rawMsg, r && r.fileName)));
    }
  });

  setTimeout(function () {
    if (!window.__SWAPSKILL_BOOTED__ && !window.__SWAPSKILL_MODULES_LOADED__) {
      showFallback("Connection is taking longer than expected. Tap Reload App.");
    }
  }, 20000);
})();
