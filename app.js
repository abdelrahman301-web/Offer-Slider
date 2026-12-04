/**
 * 4K Digital Signage Engine
 * Optimized for low-powered Smart TV browsers (Samsung Tizen OS)
 *
 * Features:
 * - Zero dependencies (Pure Vanilla ES6+)
 * - Sequential image preloading with Image.prototype.decode() to eliminate black flashes
 * - Double-buffered <img> DOM nodes to avoid 4K GPU texture thrashing
 * - Automatic recovery on transient media or video playback errors
 * - Service Worker integration with non-blocking first-load cache indicator
 */

(() => {
  'use strict';

  const CONFIG_URL = './media-config.json';
  const SW_URL = './sw.js';
  const RETRY_DELAY_MS = 5000;
  const SW_UPDATE_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;

  const dom = {
    video: document.getElementById('bg-video'),
    slideA: document.getElementById('slide-a'),
    slideB: document.getElementById('slide-b'),
    loader: document.getElementById('loader'),
    loaderText: document.getElementById('loader-text')
  };

  const state = {
    config: null,
    slides: [],
    currentIndex: -1,
    activeBuffer: 'a',
    timerId: null,
    videoRetryId: null,
    isTransitioning: false
  };

  /**
   * Hide the minimal non-blocking cache indicator.
   */
  function hideLoader() {
    if (dom.loader && !dom.loader.classList.contains('is-hidden')) {
      dom.loader.classList.add('is-hidden');
    }
  }

  /**
   * Update the loader status text.
   * @param {string} text
   */
  function setLoaderText(text) {
    if (dom.loaderText) {
      dom.loaderText.textContent = text;
    }
  }

  /**
   * Register the Service Worker and wire up non-blocking cache progress updates.
   */
  function registerServiceWorker() {
    if (!('serviceWorker' in navigator)) {
      hideLoader();
      return;
    }

    if (navigator.serviceWorker.controller) {
      navigator.serviceWorker.addEventListener(
        'controllerchange',
        () => window.location.reload(),
        { once: true }
      );
    }

    navigator.serviceWorker.addEventListener('message', (event) => {
      const data = event.data;
      if (!data || typeof data.type !== 'string') return;

      if (data.type === 'CACHE_PROGRESS') {
        setLoaderText(`Caching media (${data.completed}/${data.total})…`);
      } else if (data.type === 'CACHE_COMPLETE') {
        setLoaderText('Offline ready');
        window.setTimeout(hideLoader, 800);
      } else if (data.type === 'CACHE_ERROR') {
        window.setTimeout(hideLoader, 1500);
      }
    });

    navigator.serviceWorker
      .register(SW_URL, { scope: './' })
      .then((registration) => {
        const sw = registration.active || registration.waiting || registration.installing;
        if (sw) {
          sw.postMessage({ type: 'PRECACHE_MEDIA' });
        }

        const checkForUpdates = () => {
          registration.update().catch((err) => {
            console.warn('[Signage] Service Worker update check failed:', err);
          });
        };

        checkForUpdates();
        window.setInterval(checkForUpdates, SW_UPDATE_CHECK_INTERVAL_MS);

        // If already controlled and SW doesn't emit progress (already cached), hide loader gracefully
        if (navigator.serviceWorker.controller) {
          window.setTimeout(hideLoader, 2000);
        }
      })
      .catch((err) => {
        console.warn('[Signage] Service Worker registration failed:', err);
        hideLoader();
      });
  }

  /**
   * Fetch and validate media-config.json.
   * @returns {Promise<object>}
   */
  async function loadConfig() {
    const response = await fetch(CONFIG_URL, { cache: 'no-cache' });
    if (!response.ok) {
      throw new Error(`Failed to load ${CONFIG_URL}: HTTP ${response.status}`);
    }
    const config = await response.json();
    if (!config || !Array.isArray(config.slides)) {
      throw new Error('Invalid media-config.json: "slides" array is required.');
    }
    return config;
  }

  /**
   * Initialize Layer 1 looping ambient video with automatic recovery.
   * @param {string} videoSrc
   */
  function initBackgroundVideo(videoSrc) {
    if (!dom.video || !videoSrc) return;

    const video = dom.video;
    video.muted = true;
    video.loop = true;
    video.playsInline = true;
    video.autoplay = true;

    const attemptPlay = () => {
      const playPromise = video.play();
      if (playPromise && typeof playPromise.catch === 'function') {
        playPromise.catch((err) => {
          console.warn('[Signage] Video autoplay blocked or interrupted:', err);
        });
      }
    };

    const scheduleVideoRecovery = () => {
      if (state.videoRetryId !== null) return;
      state.videoRetryId = window.setTimeout(() => {
        state.videoRetryId = null;
        video.src = videoSrc;
        video.load();
        attemptPlay();
      }, RETRY_DELAY_MS);
    };

    video.addEventListener('error', () => {
      console.warn('[Signage] Background video error, scheduling recovery...');
      scheduleVideoRecovery();
    });

    video.addEventListener('canplay', attemptPlay);

    video.src = videoSrc;
    video.load();
    attemptPlay();
  }

  /**
   * Preload and decode a 4K WebP image in memory before displaying it.
   * Uses Image.prototype.decode() with fallback for older TV engines.
   * @param {string} src
   * @returns {Promise<string>}
   */
  function preloadAndDecode(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.decoding = 'async';

      const onSuccess = () => {
        if (typeof img.decode === 'function') {
          img
            .decode()
            .then(() => resolve(src))
            .catch(() => {
              // Some engines reject decode() on already-decoded or cached images
              if (img.complete && img.naturalWidth > 0) {
                resolve(src);
              } else {
                reject(new Error(`Image decode failed: ${src}`));
              }
            });
        } else {
          resolve(src);
        }
      };

      img.onload = onSuccess;
      img.onerror = () => reject(new Error(`Image load failed: ${src}`));
      img.src = src;
    });
  }

  /**
   * Find and decode the next valid slide starting after `startIndex`.
   * Automatically skips broken/missing slides without halting playback.
   * @param {number} startIndex
   * @returns {Promise<{ index: number, src: string } | null>}
   */
  async function findNextValidSlide(startIndex) {
    const total = state.slides.length;
    if (total === 0) return null;

    for (let offset = 1; offset <= total; offset++) {
      const candidateIndex = (startIndex + offset) % total;
      const candidateSrc = state.slides[candidateIndex];
      try {
        await preloadAndDecode(candidateSrc);
        return { index: candidateIndex, src: candidateSrc };
      } catch (err) {
        console.warn(`[Signage] Skipping failed slide (${candidateSrc}):`, err.message);
      }
    }

    return null;
  }

  /**
   * Crossfade from the currently active buffer to the standby buffer.
   * @param {string} nextSrc
   * @param {number} nextIndex
   */
  function crossfadeToSlide(nextSrc, nextIndex) {
    const isFirstSlide = state.currentIndex === -1;
    const outgoing = state.activeBuffer === 'a' ? dom.slideA : dom.slideB;
    const incoming = state.activeBuffer === 'a' ? dom.slideB : dom.slideA;
    const transitionMs = state.config.transitionDurationMs || 800;

    if (isFirstSlide) {
      dom.slideA.src = nextSrc;
      dom.slideA.className = 'slide-layer is-active';
      state.activeBuffer = 'a';
      state.currentIndex = nextIndex;
      scheduleNextSlide();
      return;
    }

    // If only 1 valid slide exists and it's already shown, keep it steady
    if (nextIndex === state.currentIndex) {
      scheduleNextSlide();
      return;
    }

    state.isTransitioning = true;

    // Keep outgoing slide solid at z-index 1
    outgoing.className = 'slide-layer is-outgoing';

    // Prepare incoming slide at z-index 2, opacity 0
    incoming.className = 'slide-layer is-incoming';
    incoming.src = nextSrc;

    // Double rAF guarantees the browser commits opacity: 0 before transitioning to 1
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        incoming.classList.add('is-active');

        window.setTimeout(() => {
          outgoing.className = 'slide-layer';
          outgoing.removeAttribute('src');
          state.activeBuffer = state.activeBuffer === 'a' ? 'b' : 'a';
          state.currentIndex = nextIndex;
          state.isTransitioning = false;
          scheduleNextSlide();
        }, transitionMs + 50);
      });
    });
  }

  /**
   * Schedule the next slide transition after `slideDurationMs`.
   */
  function scheduleNextSlide() {
    if (state.timerId !== null) {
      window.clearTimeout(state.timerId);
    }

    const slideDurationMs = state.config.slideDurationMs || 8000;

    state.timerId = window.setTimeout(async () => {
      const next = await findNextValidSlide(state.currentIndex);
      if (next) {
        crossfadeToSlide(next.src, next.index);
      } else {
        // All slides failed; retry after delay so signage never permanently freezes
        console.warn('[Signage] All slides failed to load; retrying...');
        window.setTimeout(scheduleNextSlide, RETRY_DELAY_MS);
      }
    }, slideDurationMs);
  }

  /**
   * Bootstrap the digital signage application.
   */
  async function init() {
    registerServiceWorker();

    try {
      const config = await loadConfig();
      state.config = config;
      state.slides = config.slides;

      const transitionMs = Number.isFinite(config.transitionDurationMs)
        ? config.transitionDurationMs
        : 800;
      document.documentElement.style.setProperty(
        '--transition-duration',
        `${transitionMs}ms`
      );

      if (config.backgroundVideo) {
        initBackgroundVideo(config.backgroundVideo);
      }

      if (state.slides.length > 0) {
        const first = await findNextValidSlide(-1);
        if (first) {
          crossfadeToSlide(first.src, first.index);
        } else {
          window.setTimeout(init, RETRY_DELAY_MS);
        }
      }
    } catch (err) {
      console.error('[Signage] Initialization error, retrying:', err);
      window.setTimeout(init, RETRY_DELAY_MS);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();
