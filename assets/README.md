# Optional Background Video

The slideshow images are stored in `../public/slideshow/` and listed in
`../media-config.json`. This directory is reserved for an optional ambient
background video.

To enable one, place a muted-loop-friendly `.mp4` file here and add its relative
path as `backgroundVideo` in `../media-config.json`, for example
`"./assets/bg.mp4"`. The video is optional; the slideshow works without it.

When replacing media on deployed displays, bump `CACHE_VERSION` at the top of
`../sw.js` so existing service-worker caches are refreshed.
