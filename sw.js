const CACHE_VERSION = 'v14';
const CACHE_NAME = `signage-cache-${CACHE_VERSION}`;

const APP_SHELL_ASSETS = [
  './',
  './index.html',
  './style.css',
  './app.js',
  './media-config.json'
];

let precachePromise = null;

/**
 * Broadcast a status message to all open window clients.
 * @param {object} payload
 */
async function broadcastMessage(payload) {
  const clients = await self.clients.matchAll({
    type: 'window',
    includeUncontrolled: true
  });
  for (const client of clients) {
    client.postMessage(payload);
  }
}

/**
 * Pre-fetch and cache all media assets declared in media-config.json.
 * Runs idempotently so already-cached assets are not re-downloaded.
 */
async function precacheMediaAssets() {
  if (precachePromise) {
    return precachePromise;
  }

  precachePromise = (async () => {
    try {
      const cache = await caches.open(CACHE_NAME);

      // Read media-config.json from cache or network
      let configResponse = await cache.match('./media-config.json');
      if (!configResponse) {
        configResponse = await fetch('./media-config.json', { cache: 'no-cache' });
        if (configResponse.ok) {
          await cache.put('./media-config.json', configResponse.clone());
        }
      }

      if (!configResponse || !configResponse.ok) {
        throw new Error('Unable to load media-config.json for pre-caching');
      }

      const config = await configResponse.json();
      const rawUrls = [];

      if (Array.isArray(config.slides)) {
        rawUrls.push(...config.slides);
      }
      if (config.backgroundVideo) {
        rawUrls.push(config.backgroundVideo);
      }
      const audioUrls = Array.isArray(config.backgroundAudio)
        ? config.backgroundAudio
        : typeof config.backgroundAudio === 'string'
          ? [config.backgroundAudio]
          : [];
      const optionalAudioUrls = new Set(audioUrls);
      if (audioUrls.length > 0) {
        rawUrls.push(...audioUrls);
      }

      // Deduplicate asset URLs
      const mediaUrls = Array.from(new Set(rawUrls));
      const total = mediaUrls.length;
      let completed = 0;

      for (const url of mediaUrls) {
        try {
          const existing = await cache.match(url);
          if (!existing) {
            const response = await fetch(url, { cache: 'reload' });
            if (response.ok) {
              await cache.put(url, response);
            } else if (!(optionalAudioUrls.has(url) && response.status === 404)) {
              console.warn(`[SW] Failed to pre-cache ${url}: HTTP ${response.status}`);
            }
          }
        } catch (err) {
          console.warn(`[SW] Error pre-caching ${url}:`, err);
        }

        completed += 1;
        await broadcastMessage({
          type: 'CACHE_PROGRESS',
          completed,
          total
        });
      }

      await broadcastMessage({
        type: 'CACHE_COMPLETE',
        total
      });
    } catch (err) {
      console.error('[SW] Media pre-cache failed:', err);
      await broadcastMessage({ type: 'CACHE_ERROR' });
    } finally {
      precachePromise = null;
    }
  })();

  return precachePromise;
}

/**
 * Serve HTTP Range requests from a cached full Response.
 * Required for offline <video> playback and looping in Chromium / Tizen.
 * @param {Request} request
 * @param {Response} cachedResponse
 * @returns {Promise<Response>}
 */
async function handleRangeRequest(request, cachedResponse) {
  const rangeHeader = request.headers.get('range');
  const buffer = await cachedResponse.arrayBuffer();
  const totalBytes = buffer.byteLength;

  const match = /bytes=(\d*)-(\d*)/.exec(rangeHeader);
  if (!match) {
    return new Response(buffer, {
      status: 200,
      headers: cachedResponse.headers
    });
  }

  const start = match[1] ? parseInt(match[1], 10) : 0;
  const end = match[2] ? Math.min(parseInt(match[2], 10), totalBytes - 1) : totalBytes - 1;

  if (start >= totalBytes || start > end) {
    return new Response(null, {
      status: 416,
      headers: {
        'Content-Range': `bytes */${totalBytes}`
      }
    });
  }

  const slicedBuffer = buffer.slice(start, end + 1);
  const headers = new Headers(cachedResponse.headers);
  headers.set('Content-Range', `bytes ${start}-${end}/${totalBytes}`);
  headers.set('Accept-Ranges', 'bytes');
  headers.set('Content-Length', String(slicedBuffer.byteLength));

  return new Response(slicedBuffer, {
    status: 206,
    statusText: 'Partial Content',
    headers
  });
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(APP_SHELL_ASSETS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith('signage-cache-') && key !== CACHE_NAME)
            .map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
      .then(() => {
        // Trigger background pre-caching without blocking activation
        precacheMediaAssets();
      })
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'PRECACHE_MEDIA') {
    precacheMediaAssets();
  }
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  const cachePromise = caches.open(CACHE_NAME);
  let cacheWritePromise = null;
  const responsePromise = (async () => {
    const cache = await cachePromise;

    // Handle byte-range requests (e.g., looping <video>) from cache
    if (request.headers.has('range')) {
      const cachedFull = await cache.match(url.href, { ignoreVary: true });
      if (cachedFull) {
        return handleRangeRequest(request, cachedFull);
      }
    }

    // Aggressive Cache-First lookup
    const cached = await cache.match(request);
    if (cached) {
      return cached;
    }

    // Network fallback for uncached assets, then store in cache
    const networkResponse = await fetch(request);
    if (networkResponse && networkResponse.ok && networkResponse.status === 200) {
      cacheWritePromise = cache.put(request, networkResponse.clone()).catch((err) => {
        console.warn(`[SW] Failed to cache ${request.url}:`, err);
      });
    }
    return networkResponse;
  })();

  event.respondWith(responsePromise);
  event.waitUntil(
    responsePromise.then(() => cacheWritePromise).catch((err) => {
      console.warn(`[SW] Fetch failed for ${request.url}:`, err);
    })
  );
});
