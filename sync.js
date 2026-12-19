const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const slidesDir = path.join(__dirname, 'slideshow');
const audioDir = path.join(__dirname, 'audio');
const qrDir = path.join(__dirname, 'QR Code');
const configPath = path.join(__dirname, 'media-config.json');
const swPath = path.join(__dirname, 'sw.js');

const files = fs.readdirSync(slidesDir)
  .filter(f => f.toLowerCase().endsWith('.webp'))
  .sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }));

if (files.length === 0) {
  console.error('لم يتم العثور على صور WebP في مجلد slideshow/');
  process.exit(1);
}

const audioExtensions = new Set(['.mp3', '.ogg', '.m4a', '.wav']);
const audioFiles = fs.existsSync(audioDir)
  ? fs.readdirSync(audioDir, { withFileTypes: true })
    .filter(entry => entry.isFile() && audioExtensions.has(path.extname(entry.name).toLowerCase()))
    .map(entry => entry.name)
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }))
  : [];

const qrExtensions = new Set(['.webp', '.png', '.jpg', '.jpeg', '.svg']);
const qrFiles = fs.existsSync(qrDir)
  ? fs.readdirSync(qrDir, { withFileTypes: true })
    .filter(entry => entry.isFile() && qrExtensions.has(path.extname(entry.name).toLowerCase()))
    .map(entry => entry.name)
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }))
  : [];

const configText = fs.readFileSync(configPath, 'utf8').replace(/^\uFEFF/, '');
const config = JSON.parse(configText);

function hashFile(filePath) {
  return crypto.createHash('sha256')
    .update(fs.readFileSync(filePath))
    .digest('hex')
    .slice(0, 8);
}

function hashUrl(url, filePath) {
  const cleanUrl = url.split(/[?#]/)[0];
  return `${cleanUrl}?v=${hashFile(filePath)}`;
}

function localMediaPath(url) {
  const relativePath = decodeURIComponent(url.split(/[?#]/)[0]).replace(/^\.\//, '');
  const filePath = path.resolve(__dirname, relativePath);
  const rootPath = `${path.resolve(__dirname)}${path.sep}`;
  if (!filePath.startsWith(rootPath) || !fs.existsSync(filePath)) {
    throw new Error(`تعذر العثور على ملف الوسائط: ${url}`);
  }
  return filePath;
}

config.slides = files.map(file => {
  const url = `./slideshow/${file}`;
  return hashUrl(url, path.join(slidesDir, file));
});
config.backgroundAudio = audioFiles.map(file => {
  const url = `./audio/${file}`;
  return hashUrl(url, path.join(audioDir, file));
});
config.qrCodes = qrFiles.map(file => {
  const url = `./QR Code/${file}`;
  return hashUrl(url, path.join(qrDir, file));
});
if (typeof config.backgroundVideo === 'string' && config.backgroundVideo) {
  config.backgroundVideo = hashUrl(
    config.backgroundVideo,
    localMediaPath(config.backgroundVideo)
  );
}
fs.writeFileSync(configPath, JSON.stringify(config, null, 2) + '\n', 'utf8');

let sw = fs.readFileSync(swPath, 'utf8').replace(/^\uFEFF/, '');
if (!/const CACHE_VERSION = '[^']+';/.test(sw)) {
  console.error('تعذر العثور على CACHE_VERSION في sw.js');
  process.exit(1);
}

const shellFiles = ['index.html', 'style.css', 'app.js', 'media-config.json', 'sw.js'];
const shellHashInput = shellFiles.map(file => {
  let contents = fs.readFileSync(path.join(__dirname, file), 'utf8');
  if (file === 'sw.js') {
    contents = contents.replace(
      /const CACHE_VERSION = '[^']+';/,
      "const CACHE_VERSION = '__CACHE_VERSION__';"
    );
  }
  return `${file}\n${contents}`;
}).join('\n');
const cacheVersion = crypto.createHash('sha256')
  .update(shellHashInput)
  .digest('hex')
  .slice(0, 12);
sw = sw.replace(/const CACHE_VERSION = '[^']+';/, `const CACHE_VERSION = '${cacheVersion}';`);
fs.writeFileSync(swPath, sw, 'utf8');

console.log(`تم تحديث القائمة إلى ${files.length} صورة و${audioFiles.length} مسار صوت و${qrFiles.length} كود QR، وتحديث إصدار الكاش إلى ${cacheVersion}`);
