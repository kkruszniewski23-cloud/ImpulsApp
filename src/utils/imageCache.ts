// Memory cache to keep track of blob URLs during the current session.
// audit I8: this had no size cap and revokeObjectURL only ran inside
// clearAvatarCache(), which nothing ever called -- scrolling a long user
// list left every avatar's blob URL alive for the rest of the session.
// MAX_MEMORY_CACHE_ENTRIES bounds it: the oldest (first-inserted, since Map
// preserves insertion order) entry's object URL is revoked before a new one
// is added past the cap.
const memoryCache = new Map<string, string>();
const MAX_MEMORY_CACHE_ENTRIES = 200;
// Keep track of URLs that failed to fetch due to CORS or other network issues, so we don't retry them.
// audit finding #40: had no size cap (unlike memoryCache above) -- a
// session that scrolls past many broken/expired avatar URLs (a common
// long-lived state on e.g. a leaderboard or friends list) grew this
// forever. Bounded the same way: Sets preserve insertion order too, so the
// oldest entry is evicted before a new one is added past the cap.
const failedUrls = new Set<string>();
const MAX_FAILED_URLS_ENTRIES = 200;

function rememberFailedUrl(url: string) {
  if (failedUrls.size >= MAX_FAILED_URLS_ENTRIES) {
    const oldestUrl = failedUrls.values().next().value;
    if (oldestUrl !== undefined) failedUrls.delete(oldestUrl);
  }
  failedUrls.add(url);
}

// audit (post-merge review, finding #19): multiple simultaneous callers for
// the SAME url (e.g. the same avatar rendered in a feed post, a friend-list
// row, and a notification at once) used to each independently race through
// the whole fetch+cache+createObjectURL sequence below -- only the last one
// to finish ever got remembered in memoryCache (a plain overwrite), so every
// other concurrent call's blob URL was created and then never revoked, a
// real (if slow) blob URL leak on any screen with duplicate avatars. This
// map lets concurrent callers for the same url share one in-flight request
// instead of each starting their own.
const inFlightRequests = new Map<string, Promise<string>>();

const CACHE_NAME = "user-avatars-v1";

function rememberObjectUrl(url: string, objectUrl: string) {
  if (memoryCache.size >= MAX_MEMORY_CACHE_ENTRIES) {
    const oldestKey = memoryCache.keys().next().value;
    if (oldestKey !== undefined) {
      const oldestUrl = memoryCache.get(oldestKey);
      if (oldestUrl) URL.revokeObjectURL(oldestUrl);
      memoryCache.delete(oldestKey);
    }
  }
  memoryCache.set(url, objectUrl);
}

/**
 * Checks if Cache API is supported in the current environment
 */
function isCacheSupported(): boolean {
  return typeof caches !== "undefined";
}

async function fetchAndCacheAvatarUrl(url: string): Promise<string> {
  try {
    if (isCacheSupported()) {
      const cache = await caches.open(CACHE_NAME);
      const cachedResponse = await cache.match(url);

      if (cachedResponse) {
        const blob = await cachedResponse.blob();
        const objectUrl = URL.createObjectURL(blob);
        rememberObjectUrl(url, objectUrl);
        return objectUrl;
      }

      // Not in cache, fetch it
      const response = await fetch(url, { mode: "cors" });
      if (response.ok) {
        const responseToCache = response.clone();
        await cache.put(url, responseToCache);

        const blob = await response.blob();
        const objectUrl = URL.createObjectURL(blob);
        rememberObjectUrl(url, objectUrl);
        return objectUrl;
      }

      // audit I9: a non-ok response (404/403 -- an expired or deleted
      // avatar) isn't a thrown exception, so this used to fall through
      // silently without ever landing in failedUrls. Every subsequent
      // render calling this for the same broken URL re-fetched it from
      // scratch -- a ranking list re-rendering 60 times a minute meant 60
      // requests for one dead avatar.
      rememberFailedUrl(url);
    }
  } catch (error) {
    console.warn(`[ImageCache] Failed to cache/fetch: ${url}. Falling back to direct load.`, error);
    rememberFailedUrl(url);
  }

  // Fallback to original URL
  return url;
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

  // A request for this exact url is already in flight -- share its result
  // instead of starting a second, redundant fetch+cache+createObjectURL.
  const inFlight = inFlightRequests.get(url);
  if (inFlight) {
    return inFlight;
  }

  const requestPromise = fetchAndCacheAvatarUrl(url).finally(() => {
    inFlightRequests.delete(url);
  });
  inFlightRequests.set(url, requestPromise);
  return requestPromise;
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
