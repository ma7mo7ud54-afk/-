/* Sikka Safe Speed — service worker آمن.
   - cache-first للأصول الثابتة فقط (css/js/assets/manifest/صور/خطوط).
   - network-only لـ /api و/health وأي طلب غير GET: لا أكواد ولا بيانات بتتخزن أبدًا.
   - التنقل بين الصفحات network-first مع fallback للصفحة الرئيسية المخزنة offline.
   - v99 يتفعّل فورًا مرة واحدة عشان أيقونات الشرطة والإسعاف توصل
     للموبايل فعليًا، وبعده ترجع النسخ لانتظار «حدّث الآن».
   ارفع رقم الإصدار وحدّث UPDATE_NOTES مع أي تغيير في الأصول الثابتة. */
'use strict';

var CACHE_VERSION = 'v99';
var STATIC_CACHE = 'sikka-static-' + CACHE_VERSION;
/* إصدار واحد بس يتفعّل إجباريًا: v99 يوصل للموبايل أول ما يفتح أو
   يرجع للتطبيق عشان التعديلات ما تفضلش عالقة في كاش
   قديم. لما يترفع الإصدار اللي بعده من غير تحديث الثابت ده، يرجع
   الانتظار اليدوي لضغطة «حدّث الآن». */
var FORCE_ACTIVATE_VERSION = 'v99';

/* ملخص التحديثات اللي بيظهر للعميل جوه المنصة قبل ما يدوس «حدّث الآن».
   الصفحة القديمة بتسأل الـservice worker المستني عن الملخص ده، فكل إصدار
   جديد لازم يحدّث القائمة دي مع رقم الإصدار. */
var UPDATE_NOTES = [
  'بقت فيه أيقونة درع واضحة جنب زر «الشرطة 122» وأيقونة عربية إسعاف جنب زر «الإسعاف 123» في قسم الأمان، عشان زرارين الطوارئ يتعرفوا من شكلهم على طول.',
  'بقت فيه أيقونة حساب واضحة جنب عنوان «حسابي»، وأيقونات جنب أزرار الإشعارات والأمان والشكاوى عشان كل قسم يبقى معروف من شكله على طول.',
  'المحفظة بقت مكتوب عليها قريبًا عند الركاب ومفتوحة عند السائق بعمليات تحويل عمولة المنصة، ورقما محفظتي التحويل تحت «على الأرقام التالية» بقوا جنب بعض في صف واحد وبنفس الحجم تمامًا.',
  'إصلاح تداخل شعارات الدفع الثمانية في المحفظة: بقت في مستطيلات متساوية على سطرين (4 + 4) من غير ما تطلع فوق بعض أو تغطي عنوان «متاح التحويل من».',
  'شعارات طرق الدفع الثمانية بقت أصغر وكلها في مستطيلات بنفس الحجم تمامًا، الأربعة اللي فوق زي الأربعة اللي تحت على سطرين (4 + 4)، مع لوجو e& money الجديد.',
  'إصلاح تعليق المحفظة على «جاري حساب المستحق...»: حساب الإدارة ما بقاش يشوف كارت السائق، ولو السيرفر اتأخر بيظهر خطأ مع زر «حاول تاني» بدل التعليق.',
  'إصلاح ألوان كلام الأرباح والإحصائيات في شاشة الرحلات المتاحة: كان أبيض وفاتح على خلفية فاتحة ومش ظاهر، وبقى غامق وواضح، وزر «اطلب مشوار» الأحمر رجع واضح بعد ما كان باهت، واتثبتت ألوان أي نص مشابه في الأقسام المسطّحة عشان يفضل مقروء.',
  'إصلاح صوت الإشعارات فعليًا: الصوت الجديد اللي اخترته بقى يشتغل جوه المنصة ومع رسائل الشات وPush والصفحة مفتوحة، من غير ما صوت الهاتف الافتراضي يغطي عليه، وملف الصوت بقى يتحمّل مبكرًا عشان أول إشعار ما يفوتش. والتطبيق مغلق صوت الإشعار صوت نظام الهاتف لأن المتصفح ما بيسمحش بصوت مخصص وقتها.',
  'المحفظة الإلكترونية اتفتحت بدل قريبًا، وعمليات تحويل الفلوس بقت جواها: قسم تحويل عمولة المنصة وعمليات التحويل للسائق في المحفظة، ودفع المشاوير لسه كاش والدفع أونلاين قريبًا.',
  'كارت الترحيب بقى كارت كحلي واضح في حساب السائق والراكب عشان الكلام يبقى ظاهر، وصورة العربية فضلت في حساب السائق بس.',
  'حالة الاتصال للكابتن بقت في كارت كحلي واضح مكتوب فيه صراحة انت متصل وبتستقبل طلبات ولا غير متصل ومش بتستقبل، مع علامة حالة ملوّنة وزر تفعيل أو إيقاف استقبال الطلبات.',
  'شعارات طرق التحويل الثمانية في قسم عمولة المنصة صغرت أكثر، ولسه في مستطيلات صغيرة على سطرين (4 + 4).',
  'صوت الإشعارات جوه المنصة بقى الصوت الجديد اللي اخترته بدل صوت العربية، وبيشتغل مع الإشعار الجديد أو Push والصفحة مفتوحة. صوت إنذار العمولة المخصوص زي ما هو.',
  'شعارات طرق التحويل الثمانية في قسم عمولة المنصة بقت صغيرة في مستطيلات على سطرين (4 + 4) بدل ما تزحم الشاشة.',
  'شكل التطبيق بقى أخف: الأقسام بقت أجزاء طبيعية من الشاشة بخطوط فاصلة خفيفة بدل كروت جوه كروت بحدود وظلال متداخلة.',
  'شكل كروت بناء البيانات بقى ثابت للراكب والسائق: نفس الكارت الكحلي بعناوين بيضاء وحقول بيضاء كبيرة وزر أحمر، في الرئيسية وحسابي وإنشاء الحساب وتأكيد بيانات العربية.',
  'بيانات السائق فقط ما بقتش عند العميل: بيانات العربية والرخصة والرقم القومي وطريقة الكسب تظهر في حساب السائق بس، وكارت بيانات الراكب فيه بيانات الراكب فقط.',
  'نوع الحساب ثابت من التسجيل على طول: حساب السائق يفضل سائق وحساب الراكب يفضل راكب، ومفيش تحويل بينهم أبدًا، وحاجات كل نوع تظهر لصاحبها بس.',
  'إصلاح أزرار أقسام حسابي الفاضية: كل قسم ظاهر بقى يفتح محتواه فعليًا، وأقسام التعديل تظهر بعد «تغيير البيانات» وأقسام السائق ما تظهرش للراكب.',
  'شلنا صورة الشخص مع الحقائب من حساب الراكب واستبدلناها برسم أنيق لمسار المشوار ونقطة الوصول، وصورة العربية فضلت لحساب السائق بس ومن غير صوت.',
  'شروط السائق بقت تظهر وهو بينشأ حسابه، وبعدها زر «أنا أوافق على هذه الشروط» ولازم يوافق قبل إنشاء حساب السائق.',
  'قفل الحساب بعد إنذارات تأخير الدفع: لو عدّى 48 ساعة على قيمة مستحقة هيوصلك 3 إنذارات خلال 6 ساعات، وبعدها رسالة تقفل المنصة كلها ومفيش غير زرارين: التواصل مع الإدارة والخروج من المنصة. تكرار تأخير الدفع 3 مرات قفل نهائي وحظر اللوحة والبيانات.',
  'للإدارة: شاشة تتبع سائقين تعرض بُعد كل سائق بالمتر عن العميل. الوصول بيتسجل بالتتبع عند 20 متر أو أقل حتى لو ما ضغطش «وصلت»، ونطاق 10–20 متر تحذير خاص وإشعار للإدارة.',
  'إلغاء المشوار بعد تأكيده بقى بزر «تواصل مع الإدارة للإلغاء» للراكب والسائق: ابعت السبب والإدارة تراجعه، لو مقنع توصلك رسالة إنك معفي ولو مش مقنع توصلك رسالة بالقيمة المستحقة عليك.',
  'إنذارات الإلغاء بقت 6 إنذارات مستقلة عن إنذارات تأخير تحويل العمولة الثلاثة، وبعد الإنذار السادس حرمان نهائي للسائق ولوحة سيارته وبياناته.',
  'صورة رخصة القيادة بقت مطلوبة من السائق عند التسجيل أو من بيانات السائق في الصفحة الرئيسية، وبتتحفظ في حسابي، ومن غيرها بيانات السائق مش كاملة ومش هيقدر يقبل طلبات.',
  'أمان أعلى ضد التحايل على العمولة: الإلغاء بعد الوصول أو وانت جنب العميل بيفرض عمولة المنصة تلقائيًا والإدارة تعفي الكابتن لو السبب حقيقي، ونفس العميل والكابتن ما يرتبطوش تاني لمدة 24 ساعة بعد إلغاء مشبوه.',
  'أرقام الموبايل وروابط واتساب في شات الرحلة بتتخفى من السيرفر نفسه قبل بدء المشوار، حتى لو اتكتبت بأرقام عربية أو مفصولة.',
  'تتبع السائق بقى أصعب في التزوير: الموقع بره مصر أو القفزة المستحيلة أو إعادة إرسال موقع قديم أو الدقة الضعيفة جدًا بيترفضوا وما يكتبوش فوق آخر موقع سليم، وقطع التتبع قبل الإلغاء بيظهر للإدارة كدليل.',
  'إلغاء المشوار بقى بأسباب واضحة للعميل والكابتن (عطل عربية، ظرف طارئ، تأخير...)، والإلغاء بعد القبول أو الوصول بيتسجل وبيتراجع من الإدارة عشان ما يحصلش اتفاق بره المنصة والعمولة تضيع.',
  'بعد الإلغاء الطرف التاني بيوصله سؤال: ركبت فعلًا ودفعت بره المنصة؟ لو أيوه عمولة المنصة بتتفرض على الكابتن وتدخل في مستحقاته، والإدارة تقدر تعفيه لو الإلغاء حقيقي.',
  'أرقام الموبايل ما بقتش تظهر للطرف التاني قبل بدء المشوار، والتواصل قبل البدء من الشات والمكالمة جوه المنصة.',
  'إصلاح تتبع السائق: التتبع بيبدأ فور قبول المشوار وبيفضل يبعت الموقع كل 5 ثواني طول المشوار مهما اتنقلت بين الشاشات، ومفيش إيقاف مؤقت، والراكب بقى يشوف العربية فعلًا على الخريطة.',
  'الرقم القومي الكامل (14 رقم) بقى مطلوب من السائق: بيتملى عند التسجيل كسائق أو من بيانات السائق في الصفحة الرئيسية، وبيتحفظ في حسابي، ومن غيره بيانات السائق مش كاملة ومش هيقدر يقبل طلبات.',
  'إنذار عمولة المنصة بقى بأيقونة مثلث التحذير وصوت الإنذار: الأيقونة في إشعار الهاتف بره التطبيق مع اهتزاز أقوى، وجوه التطبيق رسالة الإنذار بالأيقونة والصوت المخصوص وفي قائمة الإشعارات.',
  'مفيش طلب ولا قبول قبل اكتمال البيانات: الراكب والسائق لازم يملوا كل بياناتهم المطلوبة من الصفحة الرئيسية الأول، والسائق ما يقدرش يقبل طلب راكب بياناته ناقصة والعكس.',
  'إصلاح ألوان كارت البيانات في الصفحة الرئيسية: الحقول بقت فاتحة والبيانات والعناوين ظاهرة بوضوح بدل الحقول السوداء.',
  'كارت عمولة المنصة: متاح التحويل من شعارات المحافظ والبنوك في مستطيلات من غير أسماء، وبعدها على الأرقام التالية. لو عدّى 48 ساعة من غير تحويل هيوصلك 3 إنذارات خلال 6 ساعات حتى والتطبيق مغلق، وبعد الثالث يتغلق الحساب وتشغيله بغرامة 50 جنيه + غير المحول، وتكرارها 3 مرات حظر نهائي للاسم والبيانات واللوحة.',
  'للإدارة: طباعة حرارية وطباعة حرارية PDF لبيانات حسابات الركاب والسائقين، وتأكيد حساب السائق من الإدارة خلال 24 ساعة مع تنبيه قبل انتهاء المهلة وبعدها.',
  'كارت جديد للسائق فيه القيمة المستحقة للمنصة بعمولة 10% من كل عملية توصيل، مع محفظتي e& money وOrange Cash والأساليب المتاحة للتحويل وإرسال الرقم والمرجع وصورة التحويل لمراجعة الإدارة.',
  'للإدارة: عمليات التحويل المكتملة جنب الرحلات المكتملة مع إظهار البيانات والطباعة الحرارية وPDF، وحسابات الركاب والسائقين مع تأكيد يدوي للسائق بعد التواصل على واتساب.',
  'إصلاح أيقونة إشعارات Sikka على أندرويد: بقت شكل لوجو المنصة نفسه بملف جديد يكسر كاش النقطة البيضاء القديمة.',
  'كل بيانات الراكب والسائق بتتملي من الصفحة الرئيسية وتتحفظ في حسابي تحت «بياناتي المحفوظة»، وأي تغيير بعد كده من زر «تغيير البيانات» في حسابي.',
  'أيقونة إشعارات Sikka على الهاتف بقت لوجو المنصة نفسه بدل النقطة البيضاء.',
  'زرارا «أنا راكب» و«أنا سائق» في إنشاء الحساب بقوا كبار وبأيقونات واضحة في أول الكارت.',
  'شلنا من حسابي كارت «عندك عربية؟ اكسب مع سكة» وكارت «جاهز تتحرك على سكة؟» لأنك مسجل بالفعل.',
  'لما الرحلة تكتمل عند السائق، بتظهر نفس علامة الصح الخضراء العائمة وبنفس صوت التأكيد.',
  'علامة الصح الخضراء بقت عائمة فوق التطبيق كله ولا يمكن تجاوزها: بتفضل ظاهرة وتمنع أي ضغط لحد ما الأنيميشن والصوت يخلصوا.',
  'علامة صح خضراء متحركة من غير خلفية مع صوت التأكيد لما تأكد طلبك أو يبدأ المشوار، زي تأكيد الدفع الإلكتروني.',
  'أيقونة زر «مشوار» بقت رسمة السيدان اللي اخترتها في شاشة الطلب والرئيسية، و«بين المدن» نفس العربية مع الحقائب.',
  'سهم الرجوع بقى يرجّع للرئيسية فعلًا بدل فتح صفحة طلب المشوار، للراكب والكابتن.',
  'أيقونة الحقائب بقت جنب أيقونة السيارة في زر «بين المدن» في الرئيسية وشاشة طلب المشوار.',
  'العناوين بقت حقيقية بأسماء الشوارع والأحياء والمدن بدل «موقعي الحالي» و«وجهة محددة من الخريطة» في الطلب والرحلات والتفاصيل والأدمن والطباعة.',
  'إصلاح تفعيل الإشعارات على الموبايل: التفعيل يتم مرة واحدة من غير تكرار الرسالة، والاشتراك القديم بيتصلّح تلقائيًا.',
  'إرسال التحديث للموبايل فعليًا: النسخة دي تتفعّل لوحدها على الجهاز العالق على نسخة قديمة، ومدير التحديث بقى يتحمّل مبكرًا بدل انتظار الملفات الثانوية.',
  'إصلاح زر التحديث على الموبايل: ضغطة واحدة تحدّث فعليًا، ولو التفعيل اتأخر تحصل إعادة تحميل مضمونة بدل «حاول التحديث تاني».',
  'إشعارات الهاتف بقت لكل أحداث المنصة حتى لو التطبيق مغلق، ومنها إشعار عند نشر تحديث جديد لكل المشتركين.',
  'إصلاح عناوين أقسام حسابي: كل زر بقى يدل على اللي بيفتحه فعلًا، وشلنا تكرار كلمة المرور.',
  'السائق يقدر يقيّم الراكب بالنجوم والرسالة، وبعد التقييم يظهر كارت بالتقييم وزر إظهار تفاصيل الرحلة للعميل والكابتن.',
  'صفحة جديدة للأدمن: الرحلات المكتملة خلال آخر 7 أيام مع إظهار التفاصيل وطباعة حرارية أبيض وأسود.',
  'التقييم على الموبايل بقى أسهل وأوضح: نجوم كبيرة سهلة اللمس وزر إرسال واضح.',
  'أيقونات جديدة: التقييمات والشكاوى في حسابي، ونفس رسمة السيدان لزر «بين المدن».',
  'إصلاح زر التحديثات: ما بقاش يعلّق في التحميل أو يرجع لوحده، والتحديث يتم مرة واحدة بضغطة «حدّث الآن».',
  'خريطة جديدة للكابتن: طريق واضح من مكانه للعميل وبعدين للوجهة.',
  'فحص وإصلاح شامل لنسخة الموبايل: الخريطة بقت محلية أسرع، ومفيش أزرار أو محتوى بيتغطى تحت.',
  'أيقونة زر «اطلب مشوار» بقت رسمة السيدان الجديدة، وأيقونة واتساب الجديدة في أزرار المشاركة.',
  'أيقونة أندرويد جنب «نزّل التطبيق على موبايلك»، وعلامات الخريطة بقت دبابيس واضحة.',
  'الكابتن ما يقدرش يقبل طلب غير لما يشغّل التتبع على جهازه.',
  'أيقونة عربية جديدة أوضح وأحلى في زر «اطلب مشوار».',
  'زر إشعارات جديد في الشريط العلوي جنب زر القائمة، بيفتح إشعاراتك ويبين عدد غير المقروء.',
  'إصلاح زر «حدّث الآن»: التحديث التلقائي ما بقاش يعطّل الزر، ووصول التحديثات لنسخة الموبايل بقى على طول.',
  'المسجل قبل كده يدخل على طول من غير أصوات البداية، والأصوات للجديد أول مرة بس.',
  'قيّم الكابتن بالنجوم والتعليق بعد الرحلة، وقسم الشكاوى في حسابي لمتابعة رد الأدمن.',
];

/* كل ملف مرقّم برقم الإصدار: الموبايل ما يقدرش يخدم نسخة قديمة من
   كاش HTTP، والـprecache صغير ومركّز على الأساسي عشان التثبيت ما يعلقش
   على شبكة بطيئة ويأخر تفعيل النسخة الجديدة. */
var PRECACHE_URLS = [
  '/',
  '/index.html',
  '/manifest.webmanifest',
  '/assets/sikka-logo-circle.png',
  '/assets/sikka-notification-badge-v75.png',
  '/assets/sikka-warning-v79.png',
  '/assets/sikka-warning-badge-v79.png',
  '/css/bundle.css?v=99',
  '/js/app.js?v=99',
  '/js/leaflet.js?v=99',
  '/js/session-bootstrap.js?v=99',
  '/js/pwa.js?v=99',
  '/js/notification-sound.js?v=99',
  '/js/success-check.js?v=99',
  '/js/landing-sounds.js?v=99',
];

var STATIC_PREFIXES = ['/css/', '/js/', '/assets/'];
var STATIC_EXTENSIONS = /\.(?:css|js|png|jpe?g|webp|svg|gif|ico|woff2?|ttf|webmanifest)$/i;

function isApiOrHealth(pathname) {
  return pathname === '/api' || pathname.indexOf('/api/') === 0 || pathname === '/health';
}

function isStaticAsset(pathname) {
  if (pathname === '/manifest.webmanifest') return true;
  for (var i = 0; i < STATIC_PREFIXES.length; i += 1) {
    if (pathname.indexOf(STATIC_PREFIXES[i]) === 0) return true;
  }
  return STATIC_EXTENSIONS.test(pathname);
}

self.addEventListener('install', function (event) {
  // v87 بس: skipWaiting فورًا قبل الـprecache عشان إصلاح أقسام حسابي
  // يوصل للموبايل فعليًا وما يفضلش waiting.
  // الصفحة القديمة عندها controllerchange فهتعيد التحميل مرة واحدة
  // وتجيب HTML/أصول v87 من الشبكة. أي إصدار تاني يستنى الزر.
  if (CACHE_VERSION === FORCE_ACTIVATE_VERSION) self.skipWaiting();
  event.waitUntil(
    caches.open(STATIC_CACHE).then(function (cache) {
      // كل أصل لوحده عشان فشل واحد ما يوقعش التثبيت كله.
      return Promise.all(PRECACHE_URLS.map(function (url) {
        // cache:'reload' يتجاوز كاش HTTP عشان ما نخزنش نسخة قديمة أبدًا.
        return cache.add(new Request(url, { cache: 'reload' }))
          .catch(function () { /* هيتخزن عند أول طلب */ });
      }));
    })
  );
});

/* الصفحة بتسأل النسخة المستنية عن ملخص تحديثاتها، وزر «حدّث الآن»
   بيبعت sikka:skip-waiting فتتفعّل النسخة الجديدة ويحصل reload من الصفحة. */
self.addEventListener('message', function (event) {
  var data = event.data || {};
  if (data.type === 'sikka:skip-waiting') {
    event.waitUntil(self.skipWaiting());
    return;
  }
  if (data.type === 'sikka:get-update-info') {
    var info = {
      type: 'sikka:update-info',
      version: CACHE_VERSION,
      notes: UPDATE_NOTES.slice(),
    };
    if (event.ports && event.ports[0]) event.ports[0].postMessage(info);
    else if (event.source) event.source.postMessage(info);
  }
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.map(function (key) {
        // حذف أي كاش قديم من إصدارات سابقة.
        return key === STATIC_CACHE ? null : caches.delete(key);
      }));
    }).then(function () { return self.clients.claim(); })
  );
});

self.addEventListener('fetch', function (event) {
  var request = event.request;

  // أي POST/PUT/DELETE يروح للشبكة مباشرة ومبيتخزنش.
  if (request.method !== 'GET') return;

  var url;
  try {
    url = new URL(request.url);
  } catch (err) {
    return;
  }
  if (url.origin !== self.location.origin) return; // أصول خارجية (خرائط/CDN) من الشبكة

  // API والصحة: network-only دايمًا، من غير أي تخزين.
  if (isApiOrHealth(url.pathname)) {
    event.respondWith(fetch(request));
    return;
  }

  // التنقل: شبكة الأول دايمًا عشان الرجوع للتطبيق يجيب أحدث نسخة،
  // والنسخة المخزنة fallback بس لو الشبكة وقعت (offline).
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request, { cache: 'reload' }).then(function (response) {
        if (response && response.ok) {
          var copy = response.clone();
          caches.open(STATIC_CACHE).then(function (cache) {
            return cache.put('/index.html', copy);
          }).catch(function () { /* التخزين اختياري */ });
        }
        return response;
      }).catch(function () {
        return caches.open(STATIC_CACHE).then(function (cache) {
          return cache.match('/index.html');
        }).then(function (cached) {
          return cached || caches.match('/');
        });
      })
    );
    return;
  }

  // الأصول الثابتة: cache-first، وتتخزن نسخة عند أول جلب ناجح.
  if (isStaticAsset(url.pathname)) {
    event.respondWith(
      caches.open(STATIC_CACHE).then(function (cache) {
        return cache.match(request);
      }).then(function (cached) {
        if (cached) return cached;
        // no-cache: نتحقق من السيرفر بدل ما كاش HTTP على الموبايل
        // يرجّع ملف JS/CSS قديم بعد ما الكاش القديم اتمسح.
        return fetch(request, { cache: 'no-cache' }).then(function (response) {
          if (response && response.ok) {
            var copy = response.clone();
            caches.open(STATIC_CACHE).then(function (cache) {
              return cache.put(request, copy);
            }).catch(function () { /* التخزين اختياري */ });
          }
          return response;
        });
      })
    );
    return;
  }

  // أي GET تاني: شبكة بس، من غير تخزين.
  event.respondWith(fetch(request));
});

/* ---------- Web Push ----------
   الإشعار بيعرض عنوان ونص قصير بس؛ مفيش أكواد ولا أرقام ولا بيانات رحلة
   حساسة بتتخزن أو تتعرض. الرابط لازم يكون مسار داخلي نسبي، وأي رابط
   خارجي أو مشبوه بيتحول للصفحة الرئيسية. */
function safeNotificationUrl(value) {
  if (typeof value !== 'string') return '/';
  var trimmed = value.trim();
  // مسار داخلي فقط: يبدأ بـ / واحدة، من غير بروتوكول أو // أو backslash.
  if (!/^\/(?![/\\])/.test(trimmed) || trimmed.indexOf('\\') !== -1) return '/';
  try {
    var url = new URL(trimmed, self.location.origin);
    if (url.origin !== self.location.origin) return '/';
    return url.pathname + url.search + url.hash;
  } catch (err) {
    return '/';
  }
}

function cleanNotificationText(value, fallback, maxLength) {
  var text = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
  if (!text) return fallback;
  return text.length > maxLength ? text.slice(0, maxLength - 1) + '…' : text;
}

self.addEventListener('push', function (event) {
  var payload = {};
  if (event.data) {
    try {
      payload = event.data.json() || {};
    } catch (err) {
      payload = {}; // نص غير JSON: نعرض إشعار عام من غير ما نعرض النص الخام
    }
  }
  var title = cleanNotificationText(payload.title, 'Sikka Safe Speed', 80);
  var body = cleanNotificationText(payload.body || payload.message, 'في تحديث جديد في رحلتك، افتح Sikka عشان تشوفه.', 160);
  var url = safeNotificationUrl(payload.url || payload.link || (payload.data && payload.data.url));
  var tag = typeof payload.tag === 'string' && /^[a-z0-9_-]{1,64}$/i.test(payload.tag)
    ? payload.tag : 'sikka-update';
  // إنذار عمولة المنصة: أيقونة مثلث التحذير بره التطبيق بدل لوجو المنصة،
  // واهتزاز أقوى، والإشعار يفضل ظاهر لحد ما السائق يقفله بنفسه. الصوت
  // بره التطبيق وهو مغلق صوت نظام الهاتف (المتصفح ما بيسمحش بصوت مخصص
  // لإشعار Push والتطبيق مغلق)؛ صوت الإنذار المخصوص بيشتغل جوه التطبيق.
  var warning = payload.kind === 'warning'
    || tag.indexOf('commission_overdue_warning') !== -1
    || tag.indexOf('driver_near_pickup_warning') !== -1
    || tag.indexOf('ride_cancel_warning') !== -1
    || tag.indexOf('cancellation_permanent_ban') !== -1
    || tag.indexOf('commission_account_closed') !== -1
    || tag.indexOf('commission_permanent_ban') !== -1;

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (clients) {
      // لو فيه صفحة ظاهرة، هي اللي هتشغّل صوت الإشعار المخصص الجديد،
      // فإشعار النظام لازم يبقى صامت وإلا صوت الهاتف الافتراضي بيغطي
      // على الصوت الجديد ويبان كأنه ما اتغيرش. لو التطبيق مقفول أو في
      // الخلفية، صوت النظام هو المتاح (المتصفح ما بيسمحش بصوت مخصص
      // لإشعار Push والتطبيق مغلق).
      var visibleClients = clients.filter(function (client) {
        return client.visibilityState === 'visible';
      });
      visibleClients.forEach(function (client) {
        client.postMessage({
          type: 'sikka:push-notification',
          kind: warning ? 'warning' : '',
          tag: tag,
        });
      });
      return visibleClients.length > 0;
    }).then(function (pageWillPlaySound) {
      return self.registration.showNotification(title, {
      body: body,
      icon: warning ? '/assets/sikka-warning-v79.png' : '/assets/sikka-logo-circle.png',
      badge: warning ? '/assets/sikka-warning-badge-v79.png' : '/assets/sikka-notification-badge-v75.png',
      tag: tag,
      renotify: true,
      silent: pageWillPlaySound,
      requireInteraction: warning,
      vibrate: warning ? [300, 100, 300, 100, 300] : [120, 60, 120],
      dir: 'rtl',
      lang: 'ar',
        data: { url: url },
      });
    })
  );
});

self.addEventListener('notificationclick', function (event) {
  event.notification.close();
  var url = safeNotificationUrl(event.notification.data && event.notification.data.url);
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (clients) {
      for (var i = 0; i < clients.length; i += 1) {
        var client = clients[i];
        try {
          if (new URL(client.url).origin !== self.location.origin) continue;
        } catch (err) {
          continue;
        }
        if ('navigate' in client) {
          return client.navigate(url).then(function (navigated) {
            return (navigated || client).focus();
          }).catch(function () { return client.focus(); });
        }
        return client.focus();
      }
      return self.clients.openWindow(url);
    })
  );
});

/* لو المتصفح جدّد الاشتراك، نعيد الاشتراك بنفس مفتاح VAPID ونبلّغ الصفحة
   عشان تحفظ الاشتراك الجديد على السيرفر بتوكن المستخدم (الـSW معندوش توكن). */
self.addEventListener('pushsubscriptionchange', function (event) {
  var oldSubscription = event.oldSubscription;
  var applicationServerKey = oldSubscription && oldSubscription.options
    ? oldSubscription.options.applicationServerKey : null;
  if (!applicationServerKey) return;
  event.waitUntil(
    self.registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: applicationServerKey,
    }).then(function () {
      return self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    }).then(function (clients) {
      clients.forEach(function (client) {
        client.postMessage({ type: 'sikka:push-subscription-changed' });
      });
    }).catch(function () { /* الصفحة هتكتشف غياب الاشتراك من زر الإشعارات */ })
  );
});
