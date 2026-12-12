# Optional Background Video

The slideshow images are stored in `../slideshow/` and listed in
`../media-config.json`. This directory is reserved for an optional ambient
background video.

To enable one, place a muted-loop-friendly `.mp4` file here and add its relative
path as `backgroundVideo` in `../media-config.json`, for example
`"./assets/bg.mp4"`. The video is optional; the slideshow works without it.

After adding or replacing the video, run `node sync.js` from the project root.
It adds a content hash to the video URL and updates the shell cache version
automatically; do not edit `CACHE_VERSION` by hand.
