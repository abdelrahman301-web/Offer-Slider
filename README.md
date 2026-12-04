# تطبيق العرض الرقمي

تطبيق خفيف لعرض شرائح الصور على الشاشات، مبني باستخدام HTML وCSS وJavaScript دون اعتماديات أو خطوة بناء.

## المزايا

- يعرض الصور المحددة في `media-config.json` بتأثير تلاشي انتقالي.
- يستخدم عنصرَي صورة بالتناوب؛ تُمسح الصورة الخارجة بعد الانتقال لتقليل استهلاك الذاكرة.
- يتجاوز الصور التي يتعذر تحميلها، ويعيد المحاولة عند تعذّر تحميل الوسائط.
- يستخدم عامل خدمة لتخزين ملفات التطبيق والوسائط مؤقتًا ودعم التشغيل دون اتصال بعد تحميلها.
- يفحص تحديث عامل الخدمة عند فتح التطبيق، ثم كل 6 ساعات أثناء تشغيل الصفحة.
- يمكن تشغيل فيديو خلفية اختياري، وهو غير مفعّل افتراضيًا.

## محتويات المشروع

- `index.html` — بنية صفحة العرض.
- `style.css` — تنسيقات ملء الشاشة والانتقالات.
- `app.js` — تحميل الإعدادات والوسائط وإدارة عرض الشرائح.
- `media-config.json` — مدة العرض والانتقال ومسارات الصور والفيديو الاختياري.
- `sw.js` — التخزين المؤقت للملفات والوسائط ودعم طلبات أجزاء الفيديو.
- `public/slideshow/` — صور الشرائح المستخدمة حاليًا.
- `assets/` — مكان اختياري لفيديو الخلفية.
- `vercel.json` — إعدادات ترويسات النشر على Vercel.

## التشغيل محليًا

يتطلب عامل الخدمة تشغيل الموقع عبر `localhost` أو HTTPS؛ لا تفتح `index.html` مباشرة من نظام الملفات.

من PowerShell، شغّل خادم Python البسيط من مجلد المشروع:

```powershell
python -m http.server 8080
```

ثم افتح [http://localhost:8080](http://localhost:8080) في المتصفح. أوقف الخادم باستخدام `Ctrl+C`.

## إضافة الصور وتحديثها

1. انسخ صور WebP الجديدة إلى `public/slideshow/`.
2. افتح PowerShell في مجلد المشروع وشغّل الأمر التالي. سيعيد بناء قائمة الصور في `media-config.json` من جميع ملفات WebP الموجودة في المجلد، ويحافظ على مدد العرض والفيديو الاختياري، ويرفع إصدار ذاكرة التخزين المؤقت تلقائيًا:

```powershell
$configPath = '.\media-config.json'
$swPath = '.\sw.js'
$config = Get-Content -Raw $configPath | ConvertFrom-Json
$slideFiles = @(Get-ChildItem -LiteralPath '.\public\slideshow' -File -Filter '*.webp' |
  Sort-Object @{ Expression = {
    if ($_.BaseName -match '\((\d+)\)$') { [int]$matches[1] }
    elseif ($_.BaseName -match '^\d+$') { [int]$matches[0] }
    else { [int]::MaxValue }
  } }, Name)

if ($slideFiles.Count -eq 0) {
  throw 'لم يتم العثور على صور WebP في public\slideshow.'
}

$sw = Get-Content -Raw $swPath
$versionMatch = [regex]::Match($sw, "const CACHE_VERSION = 'v(\d+)';")
if (-not $versionMatch.Success) {
  throw 'تعذر العثور على CACHE_VERSION في sw.js؛ لم يتم تحديث الملفات.'
}

$nextVersion = [int]$versionMatch.Groups[1].Value + 1
$sw = [regex]::Replace(
  $sw,
  "const CACHE_VERSION = 'v\d+';",
  "const CACHE_VERSION = 'v$nextVersion';",
  1
)
$config.slides = @($slideFiles | ForEach-Object { './public/slideshow/' + $_.Name })
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
[System.IO.File]::WriteAllText((Resolve-Path $configPath), ($config | ConvertTo-Json -Depth 10), $utf8NoBom)
[System.IO.File]::WriteAllText((Resolve-Path $swPath), $sw, $utf8NoBom)

Write-Output "تم تحديث الإعدادات إلى $($slideFiles.Count) صورة، وإصدار ذاكرة التخزين المؤقت إلى v$nextVersion."
```

3. ارفع التغييرات (`media-config.json` و`sw.js` والصور) إلى Vercel أو خادمك.
4. اترك صفحة العرض مفتوحة ومتّصلة بالإنترنت. سيكتشف المتصفح إصدار عامل الخدمة الجديد في الفحص التالي، بحد أقصى 6 ساعات أثناء نشاط الصفحة. عند تفعيل عامل الخدمة الجديد، يعيد التطبيق تحميل الصفحة تلقائيًا لتطبيق الإصدار الجديد.

الفحص الدوري يعمل ما دامت صفحة العرض مفتوحة؛ قد يؤجله المتصفح إذا كانت الصفحة متوقفة أو الجهاز غير متصل. لذلك لا تعتمد على الفحص الدوري لتفعيل التحديث فورًا.

## إعدادات الصور والفيديو

يمكنك تعديل الإعدادات يدويًا في `media-config.json` بدل تشغيل الأمر:

- `slides` — قائمة مسارات الصور.
- `slideDurationMs` — مدة عرض كل صورة بالمللي ثانية.
- `transitionDurationMs` — مدة الانتقال بين الصور بالمللي ثانية.
- `backgroundVideo` — مسار اختياري لفيديو خلفية، مثل `./assets/bg.mp4`. اترك الخاصية محذوفة لتعطيل الفيديو.

عند تعديل ملفات التطبيق أو الإعدادات يدويًا، ارفع `CACHE_VERSION` في `sw.js` قبل النشر حتى لا تُقدّم الأجهزة ملفات قديمة من الذاكرة المؤقتة.

## النشر

ارفع ملفات المشروع إلى مستودع Git، ثم اربطه بمشروع Vercel لنشره كموقع ثابت. إعداد `outputDirectory` في `vercel.json` يحدد جذر المشروع (`.`) كمجلد الإخراج، لأن `index.html` موجود في الجذر بينما مجلد `public/` يحتوي على الوسائط فقط. في إعدادات Vercel، اجعل **Root Directory** هو جذر المستودع، و**Framework Preset** هو **Other**، واترك **Build Command** فارغًا. اختبر عامل الخدمة والتشغيل دون اتصال من خلال HTTPS بعد النشر.
