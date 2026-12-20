import { lazy, useEffect, type ComponentType, type LazyExoticComponent } from "react";

export type PreloadableComponent<T extends ComponentType<any>> = LazyExoticComponent<T> & {
  preload: () => Promise<void>;
};

interface RouteEntry {
  pattern: RegExp;
  literalSegments: number;
  totalSegments: number;
  preload: () => Promise<void>;
  preloaded: () => boolean;
}

const routeRegistry: RouteEntry[] = [];

function compilePattern(pattern: string): { regex: RegExp; literalSegments: number; totalSegments: number } {
  const clean = pattern.split("?")[0].replace(/\/+$/, "") || "/";
  if (clean === "/") {
    return { regex: /^\/$/, literalSegments: 1, totalSegments: 1 };
  }
  const parts = clean.split("/").filter(Boolean);
  let literalSegments = 0;
  const regexParts = parts.map((part) => {
    if (part.startsWith(":")) {
      return "[^/]+";
    }
    literalSegments += 1;
    return part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  });
  return {
    regex: new RegExp(`^/${regexParts.join("/")}/?$`),
    literalSegments,
    totalSegments: parts.length,
  };
}

/**
 * Wraps React.lazy with an idempotent, error-safe `.preload()` method and
 * optionally registers one or more route patterns in the global route preloader.
 */
export function lazyWithPreload<T extends ComponentType<any>>(
  factory: () => Promise<{ default: T }>,
  patterns?: string | string[],
): PreloadableComponent<T> {
  let promise: Promise<{ default: T }> | null = null;
  let resolved = false;

  const load = () => {
    if (!promise) {
      promise = factory()
        .then((mod) => {
          resolved = true;
          return mod;
        })
        .catch((err) => {
          promise = null;
          throw err;
        });
    }
    return promise;
  };

  const preload = () => load().then(() => undefined).catch(() => undefined);

  const Component = lazy(load) as PreloadableComponent<T>;
  Component.preload = preload;

  if (patterns) {
    const list = Array.isArray(patterns) ? patterns : [patterns];
    for (const pat of list) {
      const compiled = compilePattern(pat);
      routeRegistry.push({
        pattern: compiled.regex,
        literalSegments: compiled.literalSegments,
        totalSegments: compiled.totalSegments,
        preload,
        preloaded: () => resolved || promise !== null,
      });
    }
    // Keep more specific routes ahead of parameterized fallbacks
    routeRegistry.sort(
      (a, b) => b.literalSegments - a.literalSegments || b.totalSegments - a.totalSegments,
    );
  }

  return Component;
}

function normalizeInternalPath(rawHref: string): string | null {
  if (!rawHref) return null;
  const trimmed = rawHref.trim();
  if (
    !trimmed ||
    trimmed.startsWith("#") ||
    trimmed.startsWith("mailto:") ||
    trimmed.startsWith("tel:") ||
    trimmed.startsWith("javascript:")
  ) {
    return null;
  }

  try {
    const url = trimmed.startsWith("http://") || trimmed.startsWith("https://")
      ? new URL(trimmed)
      : new URL(trimmed, window.location.origin);
    if (url.origin !== window.location.origin) return null;
    const pathname = url.pathname.replace(/\/+$/, "") || "/";
    if (pathname.startsWith("/api/") || pathname.startsWith("/ws")) return null;
    return pathname;
  } catch {
    return null;
  }
}

function findRouteEntry(pathname: string): RouteEntry | undefined {
  for (const entry of routeRegistry) {
    if (entry.pattern.test(pathname)) return entry;
  }
  return undefined;
}

/**
 * Preloads the JS chunk for any internal URL or path if not already loaded.
 */
export function preloadRoute(rawHref: string): void {
  if (typeof window === "undefined") return;
  const pathname = normalizeInternalPath(rawHref);
  if (!pathname) return;
  const entry = findRouteEntry(pathname);
  if (entry && !entry.preloaded()) {
    void entry.preload();
  }
}

function isSaveDataEnabled(): boolean {
  if (typeof navigator === "undefined") return false;
  const conn = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
  if (!conn) return false;
  return Boolean(conn.saveData) || conn.effectiveType === "slow-2g" || conn.effectiveType === "2g";
}

function runWhenIdle(cb: () => void, timeoutMs = 2000): () => void {
  if (typeof window === "undefined") return () => {};
  const w = window as Window & {
    requestIdleCallback?: (fn: () => void, opts?: { timeout: number }) => number;
    cancelIdleCallback?: (id: number) => void;
  };
  if (typeof w.requestIdleCallback === "function" && typeof w.cancelIdleCallback === "function") {
    const id = w.requestIdleCallback(cb, { timeout: timeoutMs });
    return () => w.cancelIdleCallback!(id);
  }
  const id = window.setTimeout(cb, 80);
  return () => window.clearTimeout(id);
}

function scheduleStaggeredPreload(paths: string[], initialDelayMs: number, stepDelayMs: number): () => void {
  let cancelled = false;
  let cancelCurrent: (() => void) | null = null;

  const startTimer = window.setTimeout(() => {
    let index = 0;

    const next = () => {
      if (cancelled || index >= paths.length) return;
      const raw = paths[index++];
      const pathname = normalizeInternalPath(raw);
      const entry = pathname ? findRouteEntry(pathname) : undefined;

      // Skip entries already preloaded without waiting stepDelayMs
      if (!entry || entry.preloaded()) {
        next();
        return;
      }

      cancelCurrent = runWhenIdle(() => {
        if (cancelled) return;
        void entry.preload().finally(() => {
          if (cancelled) return;
          const t = window.setTimeout(next, stepDelayMs);
          cancelCurrent = () => window.clearTimeout(t);
        });
      });
    };

    next();
  }, initialDelayMs);

  return () => {
    cancelled = true;
    window.clearTimeout(startTimer);
    if (cancelCurrent) cancelCurrent();
  };
}

const PRIMARY_IDLE_ROUTES = [
  // Wave 1: Primary top & sidebar sections
  "/",
  "/my-space",
  "/projects",
  "/payments",
  "/permits",
  "/reports",
  // Wave 2: High-frequency daily pages across the app
  "/projects/_id",
  "/projects/_id/requests",
  "/requests/_id",
  "/organizations",
  "/team",
  "/notifications",
  "/settings",
  "/handover",
];

function getContextualSiblingRoutes(pathname: string): string[] {
  if (pathname === "/projects" || /^\/projects\/[^/]+$/.test(pathname)) {
    return [
      "/projects/_id",
      "/projects/_id/requests",
      "/projects/_id/purchase-orders",
      "/projects/_id/progress-matrix",
      "/projects/_id/subcontractors",
      "/projects/_id/warehouse",
      "/projects/_id/material-gallery",
      "/projects/_id/storage",
      "/projects/_id/snag-list",
      "/projects/_id/deliveries",
    ];
  }
  if (/^\/projects\/[^/]+\/requests$/.test(pathname)) {
    return ["/requests/_id", "/create-wir/_id"];
  }
  if (/^\/projects\/[^/]+\/purchase-orders/.test(pathname)) {
    return [
      "/projects/_id/purchase-orders/new",
      "/projects/_id/purchase-orders/_poId",
      "/projects/_id/rfqs/new",
      "/projects/_id/rfqs/_rfqId",
    ];
  }
  if (pathname.startsWith("/payments")) {
    return ["/payments/certificates/_id", "/reports"];
  }
  if (pathname.startsWith("/permits")) {
    return ["/permits/_id", "/services"];
  }
  if (pathname.startsWith("/handover")) {
    return ["/handover/_id"];
  }
  if (
    pathname.startsWith("/settings") ||
    pathname === "/admin" ||
    pathname === "/list-library" ||
    pathname === "/work-list" ||
    pathname === "/checklist" ||
    pathname === "/activity-checklist-link"
  ) {
    return [
      "/settings",
      "/settings/about",
      "/settings/webhooks",
      "/admin",
      "/list-library",
      "/work-list",
      "/checklist",
      "/activity-checklist-link",
    ];
  }
  return [];
}

/**
 * App-wide route preloader:
 * 1. Delegated hover / focus / touchstart listener on all internal `<a href>` links.
 * 2. Staggered idle background preloading of core application sections after sign-in.
 * 3. Contextual sibling preloading for sub-pages of the section currently being viewed.
 */
export function useGlobalRoutePreloader(enabled: boolean, currentLocation: string): void {
  // 1. Global link intent listener (always active when enabled, even if Save-Data is on)
  useEffect(() => {
    if (!enabled || typeof document === "undefined") return;

    let lastHref = "";
    const handleIntent = (e: Event) => {
      const target = e.target as Element | null;
      const anchor = target?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!anchor) return;
      if (anchor.target && anchor.target !== "_self") return;
      const href = anchor.getAttribute("href");
      if (!href || href === lastHref) return;
      lastHref = href;
      preloadRoute(anchor.href || href);
    };

    document.addEventListener("pointerover", handleIntent, { passive: true });
    document.addEventListener("focusin", handleIntent, { passive: true });
    document.addEventListener("touchstart", handleIntent, { passive: true });

    return () => {
      document.removeEventListener("pointerover", handleIntent);
      document.removeEventListener("focusin", handleIntent);
      document.removeEventListener("touchstart", handleIntent);
    };
  }, [enabled]);

  // 2. Post-login staggered idle preloading of core routes
  useEffect(() => {
    if (!enabled || isSaveDataEnabled()) return;
    return scheduleStaggeredPreload(PRIMARY_IDLE_ROUTES, 1200, 220);
  }, [enabled]);

  // 3. Contextual sibling preloading based on the user's current section
  useEffect(() => {
    if (!enabled || isSaveDataEnabled()) return;
    const pathname = normalizeInternalPath(currentLocation) ?? "/";
    const siblings = getContextualSiblingRoutes(pathname);
    if (siblings.length === 0) return;
    return scheduleStaggeredPreload(siblings, 500, 180);
  }, [enabled, currentLocation]);
}
