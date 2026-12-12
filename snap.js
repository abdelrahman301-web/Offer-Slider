const fs = require('fs');
const path = require('path');

const rootDir = __dirname;
const outputFile = path.join(rootDir, 'project-snapshot.html');

const codeExtensions = new Set(['.html', '.css', '.js', '.json', '.md', '.txt']);
const exactNames = new Set(['CNAME', '.nojekyll']);
const ignoreDirs = new Set(['.git', 'node_modules', '.github']);

function escapeHtml(str) {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function collectFiles(dir, base = '') {
  let codeFiles = [];
  let mediaFiles = [];

  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ignoreDirs.has(entry.name)) continue;
    const relPath = base ? `${base}/${entry.name}` : entry.name;
    const fullPath = path.join(dir, entry.name);

    if (entry.isDirectory()) {
      const sub = collectFiles(fullPath, relPath);
      codeFiles = codeFiles.concat(sub.codeFiles);
      mediaFiles = mediaFiles.concat(sub.mediaFiles);
    } else if (entry.name !== 'project-snapshot.html') {
      const ext = path.extname(entry.name).toLowerCase();
      const stats = fs.statSync(fullPath);
      if (codeExtensions.has(ext) || exactNames.has(entry.name)) {
        codeFiles.push({ relPath, fullPath, size: stats.size });
      } else {
        mediaFiles.push({ relPath, size: stats.size });
      }
    }
  }
  return { codeFiles, mediaFiles };
}

const { codeFiles, mediaFiles } = collectFiles(rootDir);
const timestamp = new Date().toISOString();

const filesHtml = codeFiles.map(f => {
  const content = fs.readFileSync(f.fullPath, 'utf8');
  return `
  <section class="file-block">
    <div class="file-header">
      <strong>${escapeHtml(f.relPath)}</strong>
      <span>(${(f.size / 1024).toFixed(1)} KB)</span>
    </div>
    <pre><code>${escapeHtml(content)}</code></pre>
  </section>`;
}).join('\n');

const mediaListHtml = mediaFiles.length
  ? mediaFiles.map(m => `<li>${escapeHtml(m.relPath)} (${(m.size / 1024).toFixed(1)} KB)</li>`).join('\n')
  : '<li>لا توجد ملفات وسائط</li>';

const html = `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
  <meta charset="UTF-8" />
  <title>Project Snapshot - Offer-Slider</title>
  <style>
    body { font-family: system-ui, sans-serif; background: #0f172a; color: #e2e8f0; margin: 0; padding: 24px; }
    h1, h2 { color: #38bdf8; }
    .meta { background: #1e293b; padding: 12px 16px; border-radius: 8px; margin-bottom: 20px; }
    .file-block { background: #1e293b; border: 1px solid #334155; border-radius: 8px; margin-bottom: 20px; overflow: hidden; }
    .file-header { background: #334155; padding: 10px 16px; display: flex; justify-content: space-between; direction: ltr; }
    pre { margin: 0; padding: 16px; overflow-x: auto; direction: ltr; text-align: left; font-size: 13px; line-height: 1.5; color: #f8fafc; }
    ul { background: #1e293b; padding: 16px 32px; border-radius: 8px; direction: ltr; text-align: left; }
  </style>
</head>
<body>
  <h1>لقطة مراجعة المشروع (Offer-Slider)</h1>
  <div class="meta">
    <div>تاريخ التوليد: <strong dir="ltr">${timestamp}</strong></div>
    <div>الملفات البرمجية: <strong>${codeFiles.length}</strong> | ملفات الوسائط: <strong>${mediaFiles.length}</strong></div>
  </div>
  <h2>ملفات الكود والإعدادات</h2>
  ${filesHtml}
  <h2>ملفات الوسائط (الأسماء والأحجام فقط لتخفيف الحجم)</h2>
  <ul>${mediaListHtml}</ul>
</body>
</html>`;

fs.writeFileSync(outputFile, html, 'utf8');
console.log(`تم إنشاء ${outputFile} بنجاح (${codeFiles.length} ملف برمجي).`);