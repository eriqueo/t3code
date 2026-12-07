// Deploys and desktop server swaps can invalidate lazy chunks; one reload fetches the fresh index.
// Keyed by build and kept across boots: a chunk loaded after boot can fail on every visit.
const CHUNK_RELOAD_GUARD_KEY = "t3code:chunk-load-reloaded";

export function reloadOnceForChunkLoadError(
  getStorage: () => Storage = () => window.sessionStorage,
  reload: () => void = () => window.location.reload(),
  build = globalThis.document?.querySelector<HTMLScriptElement>('script[type="module"][src]')
    ?.src || import.meta.env.APP_VERSION,
): boolean {
  const key = `${CHUNK_RELOAD_GUARD_KEY}:${build}`;
  try {
    const storage = getStorage();
    if (storage.getItem(key) !== null) return false;
    storage.setItem(key, "1");
  } catch {
    // Without storage, the reload guard cannot prevent an infinite loop.
    return false;
  }
  reload();
  return true;
}

// Browsers cache a failed dynamic import per document, so only a reload can retry it.
const CHUNK_LOAD_ERROR_PREFIXES = [
  "Failed to fetch dynamically imported module", // Chromium
  "error loading dynamically imported module", // Firefox
  "Importing a module script failed", // Safari
  "Failed to load module script",
];

export function isChunkLoadError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : undefined;
  return (
    message !== undefined &&
    (CHUNK_LOAD_ERROR_PREFIXES.some((prefix) => message.startsWith(prefix)) ||
      message.includes("not a valid JavaScript MIME type for module script"))
  );
}

export const chunkLoadState = { reloadScheduled: false };

// Registered from the entry before main loads, so main-chunk and route-chunk failures share one decision.
export function handleChunkLoadErrors() {
  window.addEventListener("vite:preloadError", (event) => {
    if (reloadOnceForChunkLoadError()) {
      chunkLoadState.reloadScheduled = true;
      event.preventDefault();
    }
  });
}
