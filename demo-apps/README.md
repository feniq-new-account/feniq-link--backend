# تطبيقات العرض (بيانات وهمية)

ثلاثة تطبيقات أندرويد منفصلة ولوحة محاسب ولوحة أدمن، للعرض فقط. كل تطبيق هو تطبيق `phoenix/` نفسه ومعه سيرفر صغير
بداخله وبيانات وهمية: لا يتصل بالإنتاج ولا يلمس أي صيدلية حقيقية، ويعمل بلا إنترنت. إغلاق التطبيق نهائياً
يعيد بيانات العرض كما كانت.

| التطبيق | الرقم | كلمة السر |
|---|---|---|
| Feniq Pharmacy | 0911111111 | feniq2026 |
| Feniq Rep | 0922222222 | feniq2026 |
| Feniq Manager | 0933333333 | feniq2026 |
| لوحة المحاسب (`panel.html`) | 0944444444 | feniq2026 |
| لوحة الأدمن (`admin.html`) | 0955555555 | feniq2026 |

## إعادة البناء

يلزم: Flutter 3.35.7، Java 21، Android SDK (`ANDROID_HOME`)، ومكتبات `backend` و`web` منزّلة، وPlaywright.

```bash
export DEMO_OUT=/path/to/empty/folder
node demo-apps/art.js                      # لوغوهات وإعلانات المستودعات الوهمية
node demo-apps/seed.js &                   # قاعدة مؤقتة بالذاكرة + السيرفر الحقيقي على 4200 (انتظر ready.json)
node demo-apps/record.js                   # يسجّل أجوبة السيرفر: pharmacy.json وrep.json وmanager.json

# لوحة المحاسب (من داخل $DEMO_OUT):
(cd web && VITE_API_BASE_URL=http://127.0.0.1:4200/api npx vite build --outDir $DEMO_OUT/panel-live)
node demo-apps/panel/serve-static.js $DEMO_OUT/panel-live 5182 &
(cd $DEMO_OUT && node $OLDPWD/demo-apps/panel/crawl.js accountant)
(cd web && npx vite build --config ../demo-apps/panel/vite.config.mjs) && node demo-apps/panel/pack.js

# لوحة الأدمن: نفس الخطوات مع crawl.js admin ثم pack.js admin، والفحص على قياس موبايل:
node demo-apps/panel/check-admin.js

demo-apps/build.sh                         # الملفات في $DEMO_OUT/apk (أو: build.sh rep لتطبيق واحد)
```

`app/serve.dart` يشغّل سيرفر أي تطبيق لوحده لتجربته في المتصفح.

## ما هو محاكى

- في تطبيق الصيدلاني يردّ «المستودع» لوحده على الطلب الجديد: موافقة على الآجل بعد 20 ثانية، قبول بعد 40،
  خروج للتوصيل بعد 90، وتسليم بعد 3 دقائق.
- كل تطبيق عنده بياناته: طلب من تطبيق الصيدلاني لا يظهر في تطبيق المدير.
- رمز زيارة صيدلية الشروق المعروض في تطبيق الصيدلاني يُمسح من تطبيق المندوب على هاتف آخر.
- لوحة الأدمن (`panel/mock-admin.js`): المفاتيح والموافقات وسعر الصرف والشكاوى والرحلات تتغيّر فعلاً داخل الملف،
  وتعود كما كانت عند إغلاقه.
- الأزرار غير المحاكاة تقول إنها تعمل في فينيق الحقيقي فقط.
