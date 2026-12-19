const CACHE_VERSION = '1c3a93406ea4';
const SHELL_CACHE_NAME = `signage-shell-${CACHE_VERSION}`;
const MEDIA_CACHE_NAME = 'signage-media';

const APP_SHELL_ASSETS = [
  './',
  './index.html',
  './style.css',
  './app.js',
  './media-config.json'
];

function getRequest(url) {
  return new Request(new URL(url, self.registration.scope).href, {
    cache: 'reload'
  });
}

function getMediaUrls(config) {
  if (!config || !Array.isArray(config.slides)) {
    throw new Error('Invalid media-config.json: "slides" array is required.');
  }

  const mediaUrls = config.slides.slice();
  if (config.backgroundVideo) {
    mediaUrls.push(config.backgroundVideo);
  }
  if (Array.isArray(config.backgroundAudio)) {
    mediaUrls.push.apply(mediaUrls, config.backgroundAudio);
  } else if (typeof config.backgroundAudio === 'string') {
    mediaUrls.push(config.backgroundAudio);
  }
  if (Array.isArray(config.qrCodes)) {
    mediaUrls.push.apply(mediaUrls, config.qrCodes);
  }
  if (mediaUrls.some((url) => typeof url !== 'string' || !url)) {
    throw new Error('Invalid media URL in media-config.json.');
  }
  return Array.from(new Set(mediaUrls));
}

async function broadcastMessage(payload) {
  const clients = await self.clients.matchAll({
    type: 'window',
    includeUncontrolled: true
  });
  for (const client of clients) {
    client.postMessage(payload);
  }
}

async function fetchRequiredAsset(cache, url) {
  const request = getRequest(url);
  const response = await fetch(request);
  if (!response.ok || response.status !== 200) {
    throw new Error(`Failed to cache ${url}: HTTP ${response.status}`);
  }
  await cache.put(request, response.clone());
  return response;
}

async function reportProgress(completed, total) {
  await broadcastMessage({
    type: 'CACHE_PROGRESS',
    completed,
    total
  });
}

async function cacheMissingMedia(config, mediaCache, progressStart, total) {
  const mediaUrls = getMediaUrls(config);
  let completed = progressStart;

  for (const url of mediaUrls) {
    const request = getRequest(url);
    const cached = await mediaCache.match(request, { ignoreVary: true });
    if (!cached) {
      await fetchRequiredAsset(mediaCache, url);
    }
    completed += 1;
    await reportProgress(completed, total);
  }

  for (const url of mediaUrls) {
    const cached = await mediaCache.match(getRequest(url), { ignoreVary: true });
    if (!cached) {
      throw new Error(`Media was not cached: ${url}`);
    }
  }
  return { completed, total, mediaUrls };
}

async function installWorker() {
  const shellCache = await caches.open(SHELL_CACHE_NAME);
  const mediaCache = await caches.open(MEDIA_CACHE_NAME);

  try {
    const configRequest = getRequest('./media-config.json');
    const configResponse = await fetch(configRequest);
    if (!configResponse.ok || configResponse.status !== 200) {
      throw new Error(`Failed to cache ./media-config.json: HTTP ${configResponse.status}`);
    }

    await shellCache.put(configRequest, configResponse.clone());
    const config = await configResponse.clone().json();
    const mediaUrls = getMediaUrls(config);
    const shellAssets = APP_SHELL_ASSETS.filter((url) => url !== './media-config.json');
    const total = 1 + shellAssets.length + mediaUrls.length;
    let completed = 1;
    await reportProgress(completed, total);

    for (const url of shellAssets) {
      await fetchRequiredAsset(shellCache, url);
      completed += 1;
      await reportProgress(completed, total);
    }

    const result = await cacheMissingMedia(config, mediaCache, completed, total);
    for (const url of APP_SHELL_ASSETS) {
      if (!await shellCache.match(getRequest(url), { ignoreVary: true })) {
        throw new Error(`Shell file was not cached: ${url}`);
      }
    }
    if (result.completed !== total) {
      throw new Error('Not all required files were cached.');
    }

    await broadcastMessage({ type: 'CACHE_COMPLETE', total });
    await self.skipWaiting();
  } catch (err) {
    await broadcastMessage({ type: 'CACHE_ERROR' });
    throw err;
  }
}

async function precacheActiveMedia() {
  try {
    const shellCache = await caches.open(SHELL_CACHE_NAME);
    const configResponse = await shellCache.match(getRequest('./media-config.json'));
    if (!configResponse) {
      throw new Error('Unable to load cached media-config.json.');
    }

    const config = await configResponse.json();
    const mediaUrls = getMediaUrls(config);
    const mediaCache = await caches.open(MEDIA_CACHE_NAME);
    const shellAssets = APP_SHELL_ASSETS;
    for (const url of shellAssets) {
      if (!await shellCache.match(getRequest(url), { ignoreVary: true })) {
        throw new Error(`Shell file was not cached: ${url}`);
      }
    }

    const result = await cacheMissingMedia(
      config,
      mediaCache,
      shellAssets.length,
      shellAssets.length + mediaUrls.length
    );
    await broadcastMessage({
      type: 'CACHE_COMPLETE',
      total: result.total
    });
  } catch (err) {
    await broadcastMessage({ type: 'CACHE_ERROR' });
    throw err;
  }
}

async function activateWorker() {
  const shellCache = await caches.open(SHELL_CACHE_NAME);
  const configResponse = await shellCache.match(getRequest('./media-config.json'));
  if (!configResponse) {
    throw new Error('Unable to load cached media-config.json during activation.');
  }
  const mediaUrls = getMediaUrls(await configResponse.json());
  const retainedMedia = new Set(mediaUrls.map((url) => getRequest(url).url));

  const cacheNames = await caches.keys();
  await Promise.all(cacheNames
    .filter((name) =>
      (name.indexOf('signage-shell-') === 0 && name !== SHELL_CACHE_NAME) ||
      name.indexOf('signage-cache-') === 0
    )
    .map((name) => caches.delete(name)));

  const mediaCache = await caches.open(MEDIA_CACHE_NAME);
  const mediaRequests = await mediaCache.keys();
  await Promise.all(mediaRequests
    .filter((request) => !retainedMedia.has(request.url))
    .map((request) => mediaCache.delete(request)));

  await self.clients.claim();
}

/**
 * Serve HTTP Range requests from a cached full Response.
 * @param {Request} request
 * @param {Response} cachedResponse
 * @returns {Promise<Response>}
 */
async function handleRangeRequest(request, cachedResponse) {
  const rangeHeader = request.headers.get('range');
  const blob = await cachedResponse.blob();
  const totalBytes = blob.size;
  const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader || '');

  if (!match || (!match[1] && !match[2])) {
    return new Response(null, {
      status: 416,
      headers: { 'Content-Range': `bytes */${totalBytes}` }
    });
  }

  let start;
  let end;
  if (!match[1]) {
    const suffixLength = parseInt(match[2], 10);
    if (!suffixLength || totalBytes === 0) {
      return new Response(null, {
        status: 416,
        headers: { 'Content-Range': `bytes */${totalBytes}` }
      });
    }
    start = Math.max(totalBytes - suffixLength, 0);
    end = totalBytes - 1;
  } else {
    start = parseInt(match[1], 10);
    end = match[2] ? Math.min(parseInt(match[2], 10), totalBytes - 1) : totalBytes - 1;
  }

  if (start >= totalBytes || start > end) {
    return new Response(null, {
      status: 416,
      headers: { 'Content-Range': `bytes */${totalBytes}` }
    });
  }

  const slicedBlob = blob.slice(start, end + 1);
  const headers = new Headers(cachedResponse.headers);
  headers.set('Content-Range', `bytes ${start}-${end}/${totalBytes}`);
  headers.set('Accept-Ranges', 'bytes');
  headers.set('Content-Length', String(slicedBlob.size));

  return new Response(slicedBlob, {
    status: 206,
    statusText: 'Partial Content',
    headers
  });
}

self.addEventListener('install', (event) => {
  event.waitUntil(installWorker());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(activateWorker());
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'PRECACHE_MEDIA') {
    event.waitUntil(precacheActiveMedia());
  }
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  event.respondWith((async () => {
    const mediaCache = await caches.open(MEDIA_CACHE_NAME);
    const mediaResponse = await mediaCache.match(request, { ignoreVary: true });
    if (mediaResponse) {
      if (request.headers.has('range')) {
        return handleRangeRequest(request, mediaResponse);
      }
      return mediaResponse;
    }

    const shellCache = await caches.open(SHELL_CACHE_NAME);
    const shellResponse = await shellCache.match(request, { ignoreVary: true });
    return shellResponse || fetch(request);
  })());
});
