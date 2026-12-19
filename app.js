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
  const IMAGE_LOAD_TIMEOUT_MS = 15000;
  const WATCHDOG_INTERVAL_MS = 15000;
  const SW_UPDATE_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;

  const dom = {
    viewport: document.querySelector('.kiosk-viewport'),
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
    statusTimeoutId: null,
    controlsTimeoutId: null,
    isTransitioning: false,
    isNavigating: false,
    isPaused: false,
    audio: null,
    playlist: [],
    playlistIndex: 0,
    playlistErrorAttempts: 0,
    audioObjectUrls: [],
    serviceWorkerRegistrationStarted: false,
    controlsInitialized: false,
    backgroundVideoInitialized: false,
    audioNeedsGesture: false,
    audioInitialized: false,
    shuffle: loadShufflePref(),
    shuffleBag: [],
    history: [],
    historyPos: -1,
    rainInitialized: false,
    qrInitialized: false,
    qrList: [],
    qrIndex: 0,
    qrShowTimerId: null,
    qrHideTimerId: null
  };

  const SHUFFLE_PREF_KEY = 'signage.shuffle';
  const MAX_HISTORY = 60;

  function loadShufflePref() {
    try {
      return window.localStorage.getItem('signage.shuffle') === '1';
    } catch (err) {
      return false;
    }
  }

  function saveShufflePref(value) {
    try {
      window.localStorage.setItem(SHUFFLE_PREF_KEY, value ? '1' : '0');
    } catch (err) {
      /* storage unavailable (private mode / restricted TV browser) */
    }
  }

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

  function showControlStatus(index = state.currentIndex) {
    const pill = document.getElementById('control-status');
    if (!pill) return;

    const current = Math.max(0, index) + 1;
    const icon = state.isPaused ? '▶' : '⏸';
    pill.textContent = `${icon} ${current} / ${state.slides.length}${state.shuffle ? ' 🔀' : ''}`;
    pill.classList.add('is-visible');
    if (state.statusTimeoutId !== null) {
      window.clearTimeout(state.statusTimeoutId);
    }
    state.statusTimeoutId = window.setTimeout(() => {
      pill.classList.remove('is-visible');
      state.statusTimeoutId = null;
    }, 1800);
  }

  function revealAudioControls() {
    document.documentElement.classList.add('controls-visible');
    if (state.controlsTimeoutId !== null) {
      window.clearTimeout(state.controlsTimeoutId);
    }
    state.controlsTimeoutId = window.setTimeout(() => {
      document.documentElement.classList.remove('controls-visible');
      state.controlsTimeoutId = null;
    }, 3000);
  }

  function updateAudioButton(button) {
    if (!state.audio || !state.audio.src || state.audio.paused) {
      button.textContent = 'Play Audio';
    } else {
      button.textContent = state.audio.muted ? 'Unmute Audio' : 'Mute Audio';
    }
  }

  function playAudio() {
    if (!state.audio) return;
    try {
      const promise = state.audio.play();
      if (promise && typeof promise.then === 'function') {
        promise.then(() => {
          state.audioNeedsGesture = false;
        }).catch((err) => {
          if (err && (err.name === 'NotAllowedError' || err.name === 'SecurityError')) {
            state.audioNeedsGesture = true;
          }
          console.warn('[Signage] Audio playback failed:', err);
        });
      }
    } catch (err) {
      if (err && (err.name === 'NotAllowedError' || err.name === 'SecurityError')) {
        state.audioNeedsGesture = true;
      }
      console.warn('[Signage] Audio playback failed:', err);
    }
  }

  function startAudioFromGesture() {
    if (!state.audioNeedsGesture || !state.audio || state.playlist.length === 0) return false;

    state.audioNeedsGesture = false;
    state.audio.muted = false;
    if (!state.audio.src) {
      state.audio.src = state.playlist[state.playlistIndex];
    }
    playAudio();
    return true;
  }

  function toggleAudio(button) {
    if (!state.audio) return;

    if (state.audio.paused) {
      state.playlistErrorAttempts = 0;
      state.audio.muted = false;
      if (!state.audio.src && state.playlist.length > 0) {
        state.audio.src = state.playlist[state.playlistIndex];
      }
      playAudio();
    } else {
      state.audio.muted = !state.audio.muted;
    }
    updateAudioButton(button);
    showControlStatus();
  }

  function loadUsbAudio(input, button) {
    const files = Array.from(input.files || []);
    if (files.length === 0 || !state.audio) return;

    state.audioObjectUrls.forEach((url) => URL.revokeObjectURL(url));
    state.audioObjectUrls = files.map((file) => URL.createObjectURL(file));
    state.playlist = state.audioObjectUrls.slice();
    state.playlistIndex = 0;
    state.playlistErrorAttempts = 0;
    state.audio.loop = state.playlist.length === 1;
    state.audio.src = state.playlist[0];
    state.audio.muted = false;
    playAudio();
    updateAudioButton(button);
    showControlStatus();
    input.value = '';
  }

  function advancePlaylistTrack() {
    if (state.playlist.length < 2) return;

    state.playlistIndex = (state.playlistIndex + 1) % state.playlist.length;
    state.audio.src = state.playlist[state.playlistIndex];
    playAudio();
  }

  function handleAudioError() {
    if (state.playlist.length === 0) return;
    if (state.playlistErrorAttempts >= state.playlist.length) {
      state.audio.pause();
      return;
    }

    const failedTrack = state.playlist[state.playlistIndex];
    console.warn(`[Signage] Audio track failed, trying next: ${failedTrack}`);
    state.playlistErrorAttempts += 1;
    if (state.playlistErrorAttempts >= state.playlist.length) {
      state.audio.pause();
      return;
    }
    state.playlistIndex = (state.playlistIndex + 1) % state.playlist.length;
    state.audio.src = state.playlist[state.playlistIndex];
    playAudio();
  }

  function updateShuffleButton(button) {
    button.textContent = state.shuffle ? '🔀 عشوائي: تشغيل' : '🔀 عشوائي: إيقاف';
    button.setAttribute('aria-pressed', state.shuffle ? 'true' : 'false');
  }

  function toggleShuffle(button) {
    state.shuffle = !state.shuffle;
    saveShufflePref(state.shuffle);
    state.shuffleBag = [];
    state.history = state.currentIndex >= 0 ? [state.currentIndex] : [];
    state.historyPos = state.currentIndex >= 0 ? 0 : -1;
    if (button) updateShuffleButton(button);
    showControlStatus();
  }

  function refillShuffleBag(excludeIndex) {
    const bag = [];
    for (let i = 0; i < state.slides.length; i++) {
      if (i !== excludeIndex) bag.push(i);
    }
    for (let i = bag.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const tmp = bag[i];
      bag[i] = bag[j];
      bag[j] = tmp;
    }
    state.shuffleBag = bag;
  }

  /**
   * Shuffle-mode picker. Every slide is shown once per cycle (shuffle bag),
   * and "previous / next" walk through the already-shown history.
   */
  async function findShuffledSlide(startIndex, direction) {
    const total = state.slides.length;
    const pos = state.historyPos;

    const historyTarget = pos + direction;
    if (startIndex >= 0 && pos >= 0 && historyTarget >= 0 && historyTarget < state.history.length) {
      const idx = state.history[historyTarget];
      try {
        await preloadAndDecode(state.slides[idx]);
        return { index: idx, src: state.slides[idx], historyPos: historyTarget };
      } catch (err) {
        console.warn(`[Signage] Skipping failed slide (${state.slides[idx]}):`, err.message);
      }
    }

    if (startIndex < 0) state.shuffleBag = [];

    for (let attempt = 0; attempt < total; attempt++) {
      if (state.shuffleBag.length === 0) refillShuffleBag(startIndex);
      const idx = state.shuffleBag.pop();
      if (idx === undefined) break;
      try {
        await preloadAndDecode(state.slides[idx]);
        const insertAt = direction > 0 ? Math.max(pos, -1) + 1 : Math.max(pos, 0);
        return { index: idx, src: state.slides[idx], insertAt };
      } catch (err) {
        console.warn(`[Signage] Skipping failed slide (${state.slides[idx]}):`, err.message);
      }
    }
    return null;
  }

  function commitShuffleStep(next) {
    if (!state.shuffle) return;
    if (next.historyPos !== undefined) {
      state.historyPos = next.historyPos;
    } else if (next.insertAt !== undefined) {
      state.history.splice(next.insertAt, 0, next.index);
      state.historyPos = next.insertAt;
      if (state.history.length > MAX_HISTORY) {
        if (state.historyPos > MAX_HISTORY / 2) {
          state.history.shift();
          state.historyPos -= 1;
        } else {
          state.history.pop();
        }
      }
    }
  }

  function togglePause() {
    state.isPaused = !state.isPaused;
    if (state.isPaused) {
      if (state.timerId !== null) {
        window.clearTimeout(state.timerId);
        state.timerId = null;
      }
      clearQr();
    } else {
      scheduleNextSlide();
    }
    showControlStatus();
  }

  async function toggleFullscreen() {
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else if (document.documentElement.requestFullscreen) {
        await document.documentElement.requestFullscreen();
      }
    } catch (err) {
      console.warn('[Signage] Fullscreen toggle failed:', err);
    }
    showControlStatus();
  }

  function initControls() {
    if (!dom.viewport || state.controlsInitialized) return;
    state.controlsInitialized = true;

    const status = document.createElement('div');
    status.id = 'control-status';
    status.className = 'control-status';
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    dom.viewport.appendChild(status);

    const bar = document.createElement('div');
    bar.className = 'audio-control-bar';
    bar.setAttribute('aria-label', 'Slideshow and audio controls');

    const createControlButton = (label, onClick) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = label;
      button.addEventListener('click', (event) => {
        event.stopPropagation();
        revealAudioControls();
        onClick(event);
      });
      return button;
    };

    const previousButton = createControlButton('◀ السابق', () => navigateSlides(-1));
    let pauseButton;
    pauseButton = createControlButton('⏸ إيقاف', () => {
      togglePause();
      pauseButton.textContent = state.isPaused ? '▶ استكمال' : '⏸ إيقاف';
    });
    const nextButton = createControlButton('التالي ▶', () => navigateSlides(1));
    const fullscreenButton = createControlButton('⛶ ملء الشاشة', toggleFullscreen);
    let shuffleButton;
    shuffleButton = createControlButton('🔀 عشوائي: إيقاف', () => toggleShuffle(shuffleButton));
    updateShuffleButton(shuffleButton);
    const audioButton = createControlButton('Play Audio', () => toggleAudio(audioButton));

    const usbButton = createControlButton('تشغيل صوت من الفلاشة', () => {
      fileInput.click();
      showControlStatus();
    });

    const fileInput = document.createElement('input');
    fileInput.type = 'file';
    fileInput.accept = 'audio/*';
    fileInput.multiple = true;
    fileInput.className = 'audio-file-input';
    fileInput.addEventListener('change', () => loadUsbAudio(fileInput, audioButton));

    bar.appendChild(previousButton);
    bar.appendChild(pauseButton);
    bar.appendChild(nextButton);
    bar.appendChild(shuffleButton);
    bar.appendChild(fullscreenButton);
    bar.appendChild(audioButton);
    bar.appendChild(usbButton);
    bar.appendChild(fileInput);
    bar.addEventListener('click', (event) => event.stopPropagation());
    bar.addEventListener('dblclick', (event) => event.stopPropagation());
    dom.viewport.appendChild(bar);

    state.audio = new Audio();
    state.audio.preload = 'none';
    state.audio.loop = state.playlist.length === 1;
    state.audio.addEventListener('ended', () => {
      if (state.playlist.length < 2) return;
      state.playlistErrorAttempts = 0;
      advancePlaylistTrack();
    });
    state.audio.addEventListener('error', handleAudioError);
    state.audio.addEventListener('play', () => {
      state.audioNeedsGesture = false;
      updateAudioButton(audioButton);
    });
    state.audio.addEventListener('pause', () => updateAudioButton(audioButton));
    state.audio.addEventListener('volumechange', () => updateAudioButton(audioButton));
    updateAudioButton(audioButton);

    dom.viewport.addEventListener('click', (event) => {
      const bounds = dom.viewport.getBoundingClientRect();
      const relativeX = (event.clientX - bounds.left) / bounds.width;
      if (relativeX < 0.25) {
        navigateSlides(-1);
      } else if (relativeX > 0.75) {
        navigateSlides(1);
      } else {
        togglePause();
      }
    });
    dom.viewport.addEventListener('dblclick', (event) => {
      event.preventDefault();
      toggleFullscreen();
    });

    const onPointerActivity = () => revealAudioControls();
    dom.viewport.addEventListener('pointermove', onPointerActivity);
    dom.viewport.addEventListener('mousemove', onPointerActivity);
    dom.viewport.addEventListener('pointerdown', onPointerActivity);

    document.addEventListener('click', (event) => {
      if (startAudioFromGesture()) {
        event.preventDefault();
        event.stopPropagation();
      }
    }, true);

    document.addEventListener('keydown', (event) => {
      if (event.repeat) return;
      if (startAudioFromGesture()) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (event.target && /^(INPUT|TEXTAREA|SELECT)$/.test(event.target.tagName)) return;
      if (event.target && event.target.closest('.audio-control-bar')) return;

      switch (event.key) {
        case 'ArrowRight':
          event.preventDefault();
          navigateSlides(1);
          break;
        case 'ArrowLeft':
          event.preventDefault();
          navigateSlides(-1);
          break;
        case 'ArrowUp':
        case 'm':
        case 'M':
          event.preventDefault();
          toggleAudio(audioButton);
          break;
        case 'Enter':
        case ' ':
        case 'Space':
        case 'Spacebar':
          event.preventDefault();
          togglePause();
          break;
        case 's':
        case 'S':
          event.preventDefault();
          toggleShuffle(shuffleButton);
          break;
        case 'f':
        case 'F':
          event.preventDefault();
          toggleFullscreen();
          break;
      }
    });

    window.addEventListener('pagehide', () => {
      state.audioObjectUrls.forEach((url) => URL.revokeObjectURL(url));
    }, { once: true });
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
        if (!registration.installing && !registration.waiting && registration.active) {
          registration.active.postMessage({ type: 'PRECACHE_MEDIA' });
        }

        const checkForUpdates = () => {
          registration.update().catch((err) => {
            console.warn('[Signage] Service Worker update check failed:', err);
          });
        };

        checkForUpdates();
        window.setInterval(checkForUpdates, SW_UPDATE_CHECK_INTERVAL_MS);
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
    if (!dom.video || !videoSrc || state.backgroundVideoInitialized) return;
    state.backgroundVideoInitialized = true;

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

      let settled = false;
      const done = (ok, value) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timeoutId);
        if (ok) resolve(value); else reject(value);
      };
      // A stalled request / decode must never freeze the whole slideshow.
      const timeoutId = window.setTimeout(() => {
        done(false, new Error(`Image load timed out: ${src}`));
      }, IMAGE_LOAD_TIMEOUT_MS);

      const onSuccess = () => {
        if (typeof img.decode === 'function') {
          img
            .decode()
            .then(() => done(true, src))
            .catch(() => {
              // Some engines reject decode() on already-decoded or cached images
              if (img.complete && img.naturalWidth > 0) {
                done(true, src);
              } else {
                done(false, new Error(`Image decode failed: ${src}`));
              }
            });
        } else {
          done(true, src);
        }
      };

      img.onload = onSuccess;
      img.onerror = () => done(false, new Error(`Image load failed: ${src}`));
      img.src = src;
    });
  }

  /**
   * Find and decode the next valid slide starting after `startIndex`.
   * Automatically skips broken/missing slides without halting playback.
   * @param {number} startIndex
   * @returns {Promise<{ index: number, src: string } | null>}
   */
  async function findNextValidSlide(startIndex, direction = 1) {
    const total = state.slides.length;
    if (total === 0) return null;

    if (state.shuffle && total > 1) {
      return findShuffledSlide(startIndex, direction);
    }

    for (let offset = 1; offset <= total; offset++) {
      const candidateIndex = (startIndex + offset * direction + total) % total;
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
    if (state.isTransitioning) return;
    const isFirstSlide = state.currentIndex === -1;
    const outgoing = state.activeBuffer === 'a' ? dom.slideA : dom.slideB;
    const incoming = state.activeBuffer === 'a' ? dom.slideB : dom.slideA;
    const transitionMs = state.config.transitionDurationMs || 800;

    if (isFirstSlide) {
      dom.slideA.src = nextSrc;
      dom.slideA.className = 'slide-layer is-active';
      state.activeBuffer = 'a';
      state.currentIndex = nextIndex;
      state.history = [nextIndex];
      state.historyPos = 0;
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
          const statusPill = document.getElementById('control-status');
          if (statusPill && statusPill.classList.contains('is-visible')) {
            showControlStatus(nextIndex);
          }
          scheduleNextSlide();
        }, transitionMs + 50);
      });
    });
  }

  /**
   * Schedule the next slide transition after `slideDurationMs`.
   */
  function scheduleNextSlide() {
    if (state.isPaused || state.isTransitioning || state.isNavigating) return;
    if (state.timerId !== null) {
      window.clearTimeout(state.timerId);
    }

    const slideDurationMs = state.config.slideDurationMs || 20000;

    state.timerId = window.setTimeout(() => {
      state.timerId = null;
      navigateSlides(1);
    }, slideDurationMs);

    scheduleQr(slideDurationMs);
  }

  /* ------------------------------------------------------------------
   * QR badge (bottom-left). Appears `qrShowAfterMs` after the slide is
   * steady and disappears `qrHideBeforeEndMs` before the next slide, so
   * with 20s slides it is visible from second 5 to second 15.
   * QR images come from the "QR Code/" folder (listed by sync.js in
   * media-config.json -> qrCodes). With several QRs they rotate, one per slide.
   * ------------------------------------------------------------------ */
  function clearQr() {
    if (state.qrShowTimerId !== null) {
      window.clearTimeout(state.qrShowTimerId);
      state.qrShowTimerId = null;
    }
    if (state.qrHideTimerId !== null) {
      window.clearTimeout(state.qrHideTimerId);
      state.qrHideTimerId = null;
    }
    const badge = document.getElementById('qr-badge');
    if (badge) badge.classList.remove('is-visible');
  }

  function scheduleQr(slideDurationMs) {
    clearQr();
    if (!state.qrInitialized || state.qrList.length === 0) return;

    const cfg = state.config || {};
    const showAfter = Number.isFinite(cfg.qrShowAfterMs) ? cfg.qrShowAfterMs : 5000;
    const hideBefore = Number.isFinite(cfg.qrHideBeforeEndMs) ? cfg.qrHideBeforeEndMs : 5000;
    const hideAt = slideDurationMs - hideBefore;
    if (hideAt <= showAfter) return; // slide too short for a QR window

    const badge = document.getElementById('qr-badge');
    const img = badge ? badge.firstChild : null;
    if (!badge || !img) return;

    // Pick this slide's QR now (already decoded/cached) and rotate for next time.
    img.src = state.qrList[state.qrIndex % state.qrList.length];
    state.qrIndex = (state.qrIndex + 1) % state.qrList.length;

    state.qrShowTimerId = window.setTimeout(() => {
      state.qrShowTimerId = null;
      badge.classList.add('is-visible');
    }, showAfter);
    state.qrHideTimerId = window.setTimeout(() => {
      state.qrHideTimerId = null;
      badge.classList.remove('is-visible');
    }, hideAt);
  }

  function initQr() {
    if (state.qrInitialized || !dom.viewport) return;
    const cfg = state.config || {};
    const list = Array.isArray(cfg.qrCodes)
      ? cfg.qrCodes.filter(src => typeof src === 'string' && src)
      : [];
    if (list.length === 0) return;

    const badge = document.createElement('div');
    badge.id = 'qr-badge';
    badge.className = 'qr-badge';
    badge.setAttribute('aria-hidden', 'true');
    if (Number.isFinite(cfg.qrSizeVh) && cfg.qrSizeVh > 0) {
      badge.style.width = `${cfg.qrSizeVh}vh`;
      badge.style.height = `${cfg.qrSizeVh}vh`;
    }
    const img = document.createElement('img');
    img.alt = '';
    img.decoding = 'async';
    img.draggable = false;
    badge.appendChild(img);
    dom.viewport.appendChild(badge);
    state.qrInitialized = true;

    // Pre-decode in the background; broken files are silently dropped.
    list.forEach((src) => {
      preloadAndDecode(src).then(() => {
        state.qrList.push(src);
        // If the first slide is already steady and had no QR yet, start now.
        if (state.qrList.length === 1 && state.currentIndex >= 0 &&
            state.timerId !== null && !state.isPaused) {
          scheduleQr(state.config.slideDurationMs || 20000);
        }
      }).catch((err) => {
        console.warn(`[Signage] QR skipped (${src}):`, err.message);
      });
    });
  }

  async function navigateSlides(direction) {
    if (
      state.currentIndex < 0 ||
      state.isTransitioning ||
      state.isNavigating
    ) {
      return;
    }

    if (state.timerId !== null) {
      window.clearTimeout(state.timerId);
      state.timerId = null;
    }
    clearQr();

    state.isNavigating = true;
    let next = null;
    try {
      next = await findNextValidSlide(state.currentIndex, direction);
    } catch (err) {
      console.error('[Signage] Navigation error:', err);
    } finally {
      state.isNavigating = false;
    }
    if (next) {
      commitShuffleStep(next);
      crossfadeToSlide(next.src, next.index);
      showControlStatus(next.index);
    } else {
      console.warn('[Signage] All slides failed to load; retrying...');
      window.setTimeout(scheduleNextSlide, RETRY_DELAY_MS);
    }
  }

  /**
   * Lightweight Christmas / rain overlay (GPU-friendly: only opacity/transform).
   * - Rain (always on, as before): 28 vertical blue drops.
   *   Disable with "winterRain": false, tune with { "drops": 28 }.
   * - Christmas decor (lights + falling snow/sparkles): until "christmas.endDate"
   *   (default 2027-01-07). Disable with "christmas": false.
   *   Tune with { "flakes": 12, "endDate": "2027-01-07" }.
   */
  function initFx() {
    if (state.rainInitialized || !dom.viewport) return;
    state.rainInitialized = true;

    const cfg = state.config || {};
    const rainCfg = cfg.winterRain;
    const xmasCfg = cfg.christmas;

    const rainOn = !(rainCfg === false || (rainCfg && rainCfg.enabled === false));
    let xmasOn = !(xmasCfg === false || (xmasCfg && xmasCfg.enabled === false));

    if (xmasOn) {
      const endText = (xmasCfg && typeof xmasCfg.endDate === 'string')
        ? xmasCfg.endDate : '2027-01-07';
      const end = new Date(`${endText}T00:00:00`);
      if (!isNaN(end.getTime()) && Date.now() > end.getTime()) xmasOn = false;
    }
    if (!rainOn && !xmasOn) return;

    const layer = document.createElement('div');
    layer.id = 'fx-layer';
    layer.className = 'fx-layer';
    layer.setAttribute('aria-hidden', 'true');

    if (rainOn) {
      let drops = 28;
      if (rainCfg && Number.isFinite(rainCfg.drops)) {
        drops = Math.max(0, Math.min(80, Math.round(rainCfg.drops)));
      }
      for (let i = 0; i < drops; i++) {
        const duration = 0.6 + Math.random() * 0.7;
        const drop = document.createElement('i');
        drop.className = 'rain-drop';
        drop.style.left = `${(Math.random() * 100).toFixed(1)}%`;
        drop.style.opacity = (0.2 + Math.random() * 0.6).toFixed(2);
        drop.style.animationDuration = `${duration.toFixed(2)}s`;
        drop.style.animationDelay = `-${(Math.random() * duration).toFixed(2)}s`;
        layer.appendChild(drop);
      }
    }

    if (xmasOn) {
      let flakes = 12;
      if (xmasCfg && Number.isFinite(xmasCfg.flakes)) {
        flakes = Math.max(0, Math.min(30, Math.round(xmasCfg.flakes)));
      }
      for (let i = 0; i < flakes; i++) {
        const duration = 5 + Math.random() * 5;
        const size = 1.3 + Math.random() * 1.3;
        const flake = document.createElement('i');
        // 2 of 3 are snowflakes, 1 of 3 is a golden sparkle
        flake.className = `snow-flake ${i % 3 === 2 ? 'snow-spark' : 'snow-ice'}`;
        flake.style.left = `${(Math.random() * 100).toFixed(1)}%`;
        flake.style.width = `${size.toFixed(2)}vh`;
        flake.style.height = `${size.toFixed(2)}vh`;
        flake.style.animationDuration = `${duration.toFixed(2)}s`;
        flake.style.animationDelay = `-${(Math.random() * duration).toFixed(2)}s`;
        layer.appendChild(flake);
      }

      // Top light string: bulbs grouped in 4 colour groups -> only 4 animations.
      const bulbCount = Math.max(12, Math.min(60,
        Math.round(window.innerWidth / (window.innerHeight * 0.045))));
      const lights = document.createElement('div');
      lights.className = 'xmas-lights';
      const groups = [];
      for (let g = 0; g < 4; g++) {
        const group = document.createElement('div');
        group.className = `xmas-group xmas-g${g}`;
        lights.appendChild(group);
        groups.push(group);
      }
      for (let i = 0; i < bulbCount; i++) {
        const bulb = document.createElement('i');
        bulb.className = 'xmas-bulb';
        bulb.style.left = `${(((i + 0.5) / bulbCount) * 100).toFixed(2)}%`;
        groups[i % 4].appendChild(bulb);
      }
      layer.appendChild(lights);
    }

    dom.viewport.appendChild(layer);
  }

  /**
   * Safety net: if nothing is scheduled and nothing is busy, restart the timer
   * so the slideshow can never stay frozen on one image.
   */
  function startWatchdog() {
    window.setInterval(() => {
      if (
        state.currentIndex >= 0 &&
        !state.isPaused &&
        !state.isTransitioning &&
        !state.isNavigating &&
        state.timerId === null
      ) {
        console.warn('[Signage] Watchdog: slideshow was idle, resuming.');
        scheduleNextSlide();
      }
    }, WATCHDOG_INTERVAL_MS);
  }

  /**
   * Bootstrap the digital signage application.
   */
  async function init() {
    if (!state.serviceWorkerRegistrationStarted) {
      state.serviceWorkerRegistrationStarted = true;
      registerServiceWorker();
    }

    try {
      if (!state.config) {
        const config = await loadConfig();
        state.config = config;
        state.slides = config.slides;
        state.playlist = Array.isArray(config.backgroundAudio)
          ? config.backgroundAudio.filter(src => typeof src === 'string')
          : typeof config.backgroundAudio === 'string'
            ? [config.backgroundAudio]
            : [];
        initControls();
        initFx();
        initQr();
        startWatchdog();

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

        if (state.audio && state.playlist.length > 0 && !state.audioInitialized) {
          state.audioInitialized = true;
          state.audio.src = state.playlist[state.playlistIndex];
          state.audioNeedsGesture = true;
          playAudio();
        }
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