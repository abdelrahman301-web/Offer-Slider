@echo off
chcp 65001 >nul
cd /d "%~dp0"

echo [1/4] جاري سحب آخر التحديثات من GitHub للحفاظ على إعدادات الدومين...
git pull origin main
if errorlevel 1 (
    echo [خطأ] تعذر سحب التحديثات. تأكد من الاتصال بالإنترنت أو عدم وجود تعارض في الملفات.
    pause
    exit /b 1
)

echo [2/4] جاري تحديث قائمة الصور والصوت ورفع إصدار الكاش...
node sync.js
if errorlevel 1 (
    echo [خطأ] فشل تشغيل sync.js.
    pause
    exit /b 1
)

echo [3/4] جاري تجهيز التعديلات...
git add slideshow/ audio/ media-config.json sw.js
if errorlevel 1 (
    echo [خطأ] فشل تجهيز الملفات للنشر.
    pause
    exit /b 1
)

git diff --cached --quiet
if errorlevel 2 (
    echo [خطأ] تعذر فحص التغييرات المجهزة.
    pause
    exit /b 1
)
if errorlevel 1 (
    git commit -m "Update slideshow and audio media"
    if errorlevel 1 (
        echo [خطأ] فشل إنشاء الحفظ في Git.
        pause
        exit /b 1
    )
)

echo [4/4] جاري الرفع والنشر على GitHub...
git push origin main
if errorlevel 1 (
    echo [خطأ] فشل الرفع إلى GitHub.
    pause
    exit /b 1
)

echo.
echo ========================================================
echo تم النشر بنجاح! ستتحدث الشاشة تلقائيا على offers.mespah.com
echo ========================================================
pause