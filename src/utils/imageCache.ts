// Memory cache to keep track of blob URLs during the current session
const memoryCache = new Map<string, string>();
// Keep track of URLs that failed to fetch due to CORS or other network issues, so we don't retry them
const failedUrls = new Set<string>();

const CACHE_NAME = "user-avatars-v1";

/**
 * Checks if Cache API is supported in the current environment
 */
function isCacheSupported(): boolean {
  return typeof caches !== "undefined";
}

/**
 * Fetches and caches an image URL. Returns a cached object URL or the original URL on failure.
 */
export async function getCachedAvatarUrl(url: string): Promise<string> {
  if (!url) return "";

  // If it's a data URL (Base64), no caching needed, return as is
  if (url.startsWith("data:")) {
    return url;
  }

  // Check if we have it in memory already (object URL)
  if (memoryCache.has(url)) {
    return memoryCache.get(url)!;
  }

  // If it failed before, return original url directly to avoid console noise
  if (failedUrls.has(url)) {
    return url;
  }

  try {
    if (isCacheSupported()) {
      const cache = await caches.open(CACHE_NAME);
      const cachedResponse = await cache.match(url);

      if (cachedResponse) {
        const blob = await cachedResponse.blob();
        const objectUrl = URL.createObjectURL(blob);
        memoryCache.set(url, objectUrl);
        return objectUrl;
      }

      // Not in cache, fetch it
      const response = await fetch(url, { mode: "cors" });
      if (response.ok) {
        const responseToCache = response.clone();
        await cache.put(url, responseToCache);

        const blob = await response.blob();
        const objectUrl = URL.createObjectURL(blob);
        memoryCache.set(url, objectUrl);
        return objectUrl;
      }
    }
  } catch (error) {
    console.warn(`[ImageCache] Failed to cache/fetch: ${url}. Falling back to direct load.`, error);
    failedUrls.add(url);
  }

  // Fallback to original URL
  return url;
}

/**
 * Pre-cache list of URLs in the background
 */
export function preCacheAvatars(urls: string[]) {
  urls.forEach(url => {
    if (url && !url.startsWith("data:") && !memoryCache.has(url) && !failedUrls.has(url)) {
      // Run asynchronously in the background
      getCachedAvatarUrl(url).catch(() => {});
    }
  });
}

/**
 * Clears cached avatars from memory and Cache API
 */
export async function clearAvatarCache(): Promise<void> {
  memoryCache.forEach(url => URL.revokeObjectURL(url));
  memoryCache.clear();
  failedUrls.clear();

  if (isCacheSupported()) {
    try {
      await caches.delete(CACHE_NAME);
    } catch (e) {
      console.error("[ImageCache] Failed to delete Cache API store", e);
    }
  }
}
