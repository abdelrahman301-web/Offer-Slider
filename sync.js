const fs = require('fs');
const path = require('path');

const slidesDir = path.join(__dirname, 'slideshow');
const configPath = path.join(__dirname, 'media-config.json');
const swPath = path.join(__dirname, 'sw.js');

const files = fs.readdirSync(slidesDir)
  .filter(f => f.toLowerCase().endsWith('.webp'))
  .sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }));

if (files.length === 0) {
  console.error('لم يتم العثور على صور WebP في مجلد slideshow/');
  process.exit(1);
}

const configText = fs.readFileSync(configPath, 'utf8').replace(/^\uFEFF/, '');
const config = JSON.parse(configText);
config.slides = files.map(f => `./slideshow/${f}`);
fs.writeFileSync(configPath, JSON.stringify(config, null, 2) + '\n', 'utf8');

let sw = fs.readFileSync(swPath, 'utf8').replace(/^\uFEFF/, '');
const match = sw.match(/const CACHE_VERSION = 'v(\d+)';/);
if (!match) {
  console.error('تعذر العثور على CACHE_VERSION في sw.js');
  process.exit(1);
}

const nextVersion = parseInt(match[1], 10) + 1;
sw = sw.replace(/const CACHE_VERSION = 'v\d+';/, `const CACHE_VERSION = 'v${nextVersion}';`);
fs.writeFileSync(swPath, sw, 'utf8');

console.log(`تم تحديث القائمة إلى ${files.length} صورة، ورفع الكاش إلى v${nextVersion}`);