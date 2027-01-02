/*
 * Sikka expansion frontend — "اكتشف Sikka / Discover".
 *
 * Self-contained: the coordinator only links expansion.css + this file and
 * may add a #expansionRoot container and/or [data-expansion-open] buttons.
 * If either is missing this file creates it (floating button + root), so it
 * also works dropped into index.html on its own. No existing file is edited.
 *
 * Sections: driver earnings calculator + activation, first-ride / driver
 * offers, referral contest + leaderboard + sharing, quick re-order
 * (last / home / work / frequent), labelled local ads + ad requests,
 * shops (food / pharmacy / supermarket) with cart + order tracking,
 * recurring airport / university / school rides, car-with-driver rental
 * with offers, and settings (language ar/en, dark/light, font size).
 *
 * API contract (token: localStorage 'sikka_token'):
 *   GET    /api/expansion/public
 *   GET    /api/expansion/quick-suggestions
 *   GET    /api/expansion/my            (ads/orders/recurring/rentals/offers)
 *   POST   /api/expansion/city-interest
 *   POST   /api/expansion/ads
 *   POST   /api/expansion/ads/:id/impression | /click
 *   POST   /api/expansion/shop-orders
 *   POST   /api/expansion/shop-orders/:id/transition {action}
 *   POST   /api/expansion/recurring, PATCH/DELETE /:id, POST /:id/materialize
 *   POST   /api/expansion/rentals
 *   POST   /api/expansion/rentals/:id/offers
 *   POST   /api/expansion/rentals/:id/accept {offer_id}
 *   POST   /api/expansion/rentals/:id/cancel | /complete
 * Empty / error responses are handled gently; nothing here claims a partner
 * exists, and demo items from the API are always labelled as demo.
 *
 * Language: everything built by this file is fully translated (ar/en).
 * The pre-existing main page is translated through a safe dictionary of
 * common static texts (exact-match only, originals remembered so switching
 * back restores them; dynamic/user content is never touched). That means
 * main-page coverage is dictionary-based, not a full rewrite — the settings
 * screen says so honestly.
 */
(function () {
  'use strict';

  var TOKEN_KEY = 'sikka_token';
  var SETTINGS_KEY = 'sikka_expansion_settings';
  var PLACES_KEY = 'sikka_expansion_places';
  var DISMISS_KEY = 'sikka_expansion_dismissed';
  var API = '/api/expansion';

  /* ------------------------------- i18n ------------------------------- */
  var I18N = {
    ar: {
      discover: 'اكتشف Sikka', discoverSub: 'سواقين وعروض ومحلات ورحلات متكررة وتأجير',
      close: 'إغلاق', loading: 'جاري التحميل...', retry: 'حاول تاني',
      loadError: 'مقدرناش نجيب البيانات دلوقتي، اتأكد من النت وحاول تاني.',
      empty: 'لسه مفيش حاجة هنا، تابعنا قريب.',
      loginFirst: 'سجّل دخولك الأول عشان تكمل الخطوة دي.',
      login: 'تسجيل الدخول', register: 'إنشاء حساب', demo: 'تجريبي',
      demoNote: 'ده عنصر تجريبي للعرض، مش شريك حقيقي لسه.',
      ad: 'إعلان', egp: 'جنيه', save: 'حفظ', cancel: 'إلغاء', send: 'إرسال',
      done: 'تمام، اتسجل طلبك.', genericError: 'حصلت مشكلة، حاول تاني بعد شوية.',
      tabOverview: 'نظرة عامة', tabDriver: 'اشتغل سواق', tabOffers: 'العروض والدعوات',
      tabQuick: 'طلب سريع', tabAds: 'إعلانات محلية', tabShops: 'المحلات',
      tabRecurring: 'رحلات متكررة', tabRentals: 'تأجير بسواق', tabSettings: 'الإعدادات',
      simpleTitle: 'عايز تعمل إيه؟', simpleSub: 'اختار مجموعة واحدة، وهنوريك الاختيارات اللي تخصها بس.',
      simpleSearch: 'دوّر على خدمة…', simpleBack: 'رجوع', simpleAll: 'كل الخدمات',
      simpleNoResults: 'مش لاقيين خدمة بالاسم ده. جرّب كلمة أبسط.',
      groupRide: 'اطلب مشوار', groupRideSub: 'مشوار دلوقتي، طلب سريع، أو مواعيد ثابتة',
      groupDeliver: 'وصّل حاجة', groupDeliverSub: 'طرد أو طلب من محل قريب',
      groupMoney: 'عروض وفلوس', groupMoneySub: 'عروض وكوبونات ونقاط',
      groupWork: 'اشتغل معانا', groupWorkSub: 'سواقة، توصيل، أو إعلان لنشاطك',
      groupAccount: 'حسابي ومساعدة', groupAccountSub: 'بياناتك، الأمان، الدعم وشكل التطبيق',
      rideNow: 'مشوار دلوقتي', rideNowSub: 'حدد رايح فين واكتب سعرك بنفسك',
      parcel: 'وصّل طرد', parcelSub: 'ابعت حاجة مع سواق وتابعها بكود استلام وتسليم',
      shopOrders: 'طلباتي من المحلات', shopOrdersSub: 'تابع طلب الأكل أو الصيدلية أو السوبر ماركت',
      wallet: 'المحفظة', walletSub: 'رصيدك وحركاتك وشحن المحفظة',
      subscriptions: 'الاشتراكات', subscriptionsSub: 'خطط توفر عليك لو بتتحرك كتير',
      advertise: 'أعلن عن نشاطك', advertiseSub: 'وصّل عرض محلك لعملاء Sikka القريبين',
      account: 'حسابي', accountSub: 'اسمك وصورتك ومدينتك وبيانات العربية',
      safety: 'الأمان', safetySub: 'جهة الطوارئ ومشاركة رحلتك',
      support: 'الدعم', supportSub: 'كلمنا لو في مشكلة أو سؤال',
      displayPrefs: 'اللغة وشكل التطبيق', displayPrefsSub: 'عربي أو إنجليزي، ليلي أو نهاري، وحجم الخط',
      adminTools: 'أدوات الإدارة', adminToolsSub: 'للأدمن بس: عروض ومسابقات ومحلات وإعلانات',
      newRecurring: 'رحلة متكررة جديدة', newRental: 'طلب عربية بسواق جديد',
      confirmShop: 'هتبعت الطلب ده للمحل. راجع الأصناف والعنوان وطريقة الدفع قبل التأكيد.',
      confirmRental: 'هتقبل عرض السواق ده وتثبت التأجير بالسعر المعروض. أكمل؟',
      confirmAd: 'هتبعت طلب الإعلان بالميزانية اللي كتبتها، وهيتراجع قبل النشر. أكمل؟',
      ovDriverT: 'عندك عربية؟ اكسب من مشاويرك', ovDriverB: 'احسب دخلك المتوقع بشفافية وسجّل كسواق في دقايق.',
      ovOffersT: 'عروض أول رحلة ودعوات الأصحاب', ovOffersB: 'شوف العروض المتاحة ومسابقة الدعوات والصدارة.',
      ovShopsT: 'أكل وصيدلية وسوبر ماركت', ovShopsB: 'اطلب من محلات قريبة وتابع حالة طلبك خطوة بخطوة.',
      ovRentalsT: 'عربية بسواق بالساعة', ovRentalsB: 'اطلب عربية بسواق لمشاويرك الخاصة واستقبل عروض أسعار.',
      open: 'افتح',
      drvTitle: 'اشتغل سواق مع Sikka',
      drvLead: 'حاسبة شفافة: دخّل أرقامك وشوف المتوقع بعد عمولة المنصة والمصاريف. دي تقديرات للتوضيح، مش وعد بدخل ثابت — الدخل الحقيقي بيختلف حسب الطلب والمدينة وساعات الشغل.',
      drvHours: 'ساعات الشغل في اليوم', drvDays: 'أيام الشغل في الأسبوع',
      drvRides: 'مشاوير في الساعة', drvFare: 'متوسط سعر المشوار (جنيه)',
      drvCommission: 'عمولة المنصة %', drvFuel: 'بنزين ومصاريف يومية (جنيه)',
      drvGross: 'إجمالي المشاوير اليومي', drvCommissionAmt: 'عمولة المنصة',
      drvCosts: 'المصاريف اليومية', drvNetDay: 'الصافي المتوقع في اليوم',
      drvNetWeek: 'الصافي المتوقع في الأسبوع', drvNetMonth: 'الصافي المتوقع في الشهر (٤ أسابيع)',
      drvActivate: 'فعّل حساب السواق', drvRegister: 'سجّل كسواق جديد',
      drvAlready: 'حسابك حساب سائق ثابت، وطلبات الكباتن بتظهر لك هنا.',
      drvSteps: 'حساب السائق بيتعمل من التسجيل من البداية ويفضل ثابت؛ حساب الراكب مش بيتحول لسائق.',
      cityTitle: 'مدينتك لسه مش عندنا؟', cityLead: 'سجّل اهتمامك وهنعرف إن فيه طلب في مدينتك.',
      cityName: 'المدينة', cityPhone: 'رقم الموبايل (اختياري)', cityAs: 'مهتم كـ',
      cityRider: 'راكب', cityDriver: 'سواق', citySend: 'سجّل اهتمامي',
      offTitle: 'العروض ومسابقة الدعوات',
      offFirstRide: 'عرض أول رحلة', offDriver: 'عرض السواقين الجدد',
      offNone: 'مفيش عرض مفعّل حاليًا في القسم ده، هنعلن هنا أول ما يبقى متاح.',
      offContest: 'مسابقة دعوات الأصحاب',
      offContestLead: 'ادعُ أصحابك يجربوا Sikka، وكل دعوة ناجحة بتقربك من الصدارة.',
      offLeaderboard: 'صدارة الدعوات', offNoBoard: 'لسه مفيش صدارة معروضة، كن أول واحد يدعو أصحابه.',
      offInvites: 'دعوة', shareTitle: 'شارك Sikka مع أصحابك',
      shareText: 'جرّب Sikka Safe Speed لمشاويرك: اكتب سعرك بنفسك والكابتن يوافق أو يعرض سعر تاني، وتتبع مباشر للكابتن.',
      shareCopy: 'نسخ الرابط', copied: 'اتنسخ الرابط، الصقه في أي مكان.',
      quickTitle: 'طلب سريع', quickLead: 'كرر مشوارك المعتاد بضغطة واحدة.',
      quickLast: 'آخر مرة', quickHome: 'البيت', quickWork: 'الشغل',
      quickFrequent: 'وجهات متكررة', quickNone: 'لسه مفيش وجهات متكررة، بعد أول مشاوير هتظهر هنا.',
      quickSetHome: 'اكتب عنوان البيت', quickSetWork: 'اكتب عنوان الشغل',
      quickUse: 'اطلب لهناك', quickTimes: 'مرة',
      adsTitle: 'إعلانات محلية', adsLead: 'إعلانات موسومة بوضوح من نشاطات محلية طلبت الظهور هنا.',
      adsNone: 'مفيش إعلانات معروضة حاليًا.',
      adsRequest: 'اطلب إعلان لنشاطك', adsBusiness: 'اسم النشاط', adsHeadline: 'عنوان الإعلان',
      adsBody: 'نص الإعلان', adsCity: 'المدينة', adsPhone: 'رقم للتواصل',
      adsLink: 'رابط (اختياري)', adsCategory: 'التصنيف', adsDays: 'عدد أيام الظهور', adsBudget: 'الميزانية بالجنيه', adsPlacement: 'مكان الظهور', adsSend: 'ابعت طلب الإعلان',
      adsMine: 'طلبات إعلاناتي', adsVisit: 'زيارة الرابط',
      shopsTitle: 'المحلات', shopsLead: 'أكل وصيدلية وسوبر ماركت. اختار محل، ضيف للسلة، وتابع طلبك.',
      catAll: 'الكل', catFood: 'أكل', catPharmacy: 'صيدلية', catMarket: 'سوبر ماركت', catOther: 'أخرى',
      shopsNone: 'مفيش محلات متاحة حاليًا في التصنيف ده.',
      shopOpen: 'تصفح واطلب', shopNoProducts: 'المحل ده لسه ما ضافش منتجات، اكتب طلبك بالاسم وهنوصله.',
      shopCustomName: 'اكتب صنف عايزه', shopAdd: 'ضيف', cart: 'السلة',
      cartEmpty: 'سلتك فاضية، ضيف أصناف من أي محل.',
      cartTotal: 'الإجمالي التقريبي', checkoutAddress: 'عنوان التوصيل',
      checkoutPhone: 'رقم الموبايل', checkoutNotes: 'ملاحظات (اختياري)',
      checkoutSend: 'ابعت الطلب', paymentMethod: 'طريقة الدفع', payCash: 'كاش', payWallet: 'محفظة Sikka', shopOps: 'تشغيل المحل والتوصيل', shopAccept: 'قبول الطلب', shopReject: 'رفض', requestDriver: 'طلب سواق', driverAccept: 'قبول التوصيل', pickedUp: 'استلمت الطلب', driverWithdraw: 'انسحاب', delivered: 'تم التسليم', orderSent: 'اتسجل طلبك، تابعه من «طلباتي» تحت.',
      myOrders: 'طلباتي', ordersNone: 'لسه ما طلبتش من المحلات.',
      stPending: 'بانتظار التأكيد', stConfirmed: 'اتأكد', stPreparing: 'بيتجهز',
      stOnWay: 'في الطريق', stDelivered: 'اتسلم', stCancelled: 'اتلغى', stReceived: 'استلمته',
      orderCancel: 'إلغاء الطلب', orderReceived: 'أكد الاستلام',
      recTitle: 'رحلات متكررة', recLead: 'مطار أو جامعة أو مدرسة بمواعيد ثابتة، من غير ما تطلب كل مرة من الأول.',
      recKind: 'نوع الرحلة', recAirport: 'مطار', recUniversity: 'جامعة', recSchool: 'مدرسة', recOther: 'أخرى',
      recPickup: 'نقطة الانطلاق', recDest: 'الوجهة', recPickupCoords: 'إحداثيات الانطلاق (lat,lng)', recDestCoords: 'إحداثيات الوجهة (lat,lng)', recCoordsHint: 'انسخ الإحداثيات من الخريطة بصيغة 27.18,31.18', recTime: 'الساعة',
      recDays: 'أيام التكرار', recStart: 'تبدأ من', recNotes: 'ملاحظات (اختياري)',
      recCreate: 'أنشئ الرحلة المتكررة', recMine: 'رحلاتي المتكررة',
      recNone: 'لسه ما أنشأتش رحلات متكررة.',
      recMaterialize: 'حوّلها لطلب رحلة دلوقتي', recPause: 'إيقاف مؤقت', recResume: 'استئناف',
      recDelete: 'حذف', recActive: 'مفعّلة', recPaused: 'موقوفة',
      day0: 'الأحد', day1: 'الاثنين', day2: 'الثلاثاء', day3: 'الأربعاء',
      day4: 'الخميس', day5: 'الجمعة', day6: 'السبت',
      rentTitle: 'تأجير عربية بسواق', rentLead: 'اطلب عربية بسواق بالساعة لمناسبة أو مشوار خاص، واستقبل عروض من السواقين وقارن.',
      rentPickup: 'مكان الاستلام', rentCity: 'المدينة', rentDest: 'الوجهة / خط السير (اختياري)',
      rentDate: 'التاريخ والساعة', rentHours: 'عدد الساعات', rentCar: 'نوع العربية المفضل',
      rentBudget: 'ميزانيتك التقريبية (جنيه، اختياري)', rentNotes: 'تفاصيل إضافية (اختياري)',
      rentCreate: 'انشر طلب التأجير', rentMine: 'طلبات التأجير بتاعتي',
      rentOpen: 'طلبات مفتوحة تقدر تقدم عليها', rentNone: 'مفيش طلبات تأجير لسه.',
      rentOfferPrice: 'سعرك (جنيه)', rentOfferMsg: 'رسالة قصيرة (اختياري)',
      rentOfferSend: 'ابعت عرضك', rentOffers: 'العروض المستلمة',
      rentAccept: 'قبول العرض', rentCancelReq: 'إلغاء الطلب', rentComplete: 'إنهاء التأجير',
      rentHoursUnit: 'ساعة', rentAccepted: 'اتقبل عرض', rentStatus: 'الحالة',
      setTitle: 'الإعدادات', adminTitle: 'إدارة التوسع (أدمن)', adminWelcome: 'عرض ترحيبي جديد', adminContest: 'مسابقة دعوات جديدة', adminShop: 'محل شريك جديد', adminProduct: 'منتج جديد', adminAds: 'إعلانات بانتظار المراجعة', adminAward: 'صرف جائزة مسابقة', setLang: 'اللغة', setTheme: 'المظهر', setFont: 'حجم الخط',
      setDark: 'ليلي', setLight: 'نهاري', setNormal: 'عادي', setLarge: 'كبير',
      setNote: 'أقسام «اكتشف Sikka» مترجمة بالكامل عربي/إنجليزي. الصفحة الرئيسية الحالية بتتترجم بقاموس آمن للنصوص الثابتة الشائعة بس، فممكن تلاقي أجزاء لسه بالعربي لحد ما تتترجم في مصدرها — والمحتوى الديناميكي وبياناتك مش بتتلمس.',
      etaApprox: 'الوصول المتوقع تقريبًا', etaMin: 'دقيقة', etaNote: 'تقديري',
      promoDriverT: 'عندك عربية؟', promoDriverB: 'احسب دخلك المتوقع كسواق مع Sikka بشفافية قبل ما تسجل.',
      promoShopsT: 'جديد في Sikka', promoShopsB: 'محلات أكل وصيدلية وسوبر ماركت وتأجير عربية بسواق — اكتشفها دلوقتي.',
      status: 'الحالة'
    },
    en: {
      discover: 'Discover Sikka', discoverSub: 'Drivers, offers, shops, recurring rides & rental',
      close: 'Close', loading: 'Loading...', retry: 'Try again',
      loadError: 'We could not load the data right now. Check your connection and try again.',
      empty: 'Nothing here yet — check back soon.',
      loginFirst: 'Please log in first to continue.',
      login: 'Log in', register: 'Create account', demo: 'Demo',
      demoNote: 'This is a demo item for display, not a real partner yet.',
      ad: 'Ad', egp: 'EGP', save: 'Save', cancel: 'Cancel', send: 'Send',
      done: 'Done, your request was recorded.', genericError: 'Something went wrong, please try again shortly.',
      tabOverview: 'Overview', tabDriver: 'Drive & earn', tabOffers: 'Offers & invites',
      tabQuick: 'Quick order', tabAds: 'Local ads', tabShops: 'Shops',
      tabRecurring: 'Recurring rides', tabRentals: 'Car with driver', tabSettings: 'Settings',
      simpleTitle: 'What would you like to do?', simpleSub: 'Pick one group and we will show only the choices that belong to it.',
      simpleSearch: 'Search for a service…', simpleBack: 'Back', simpleAll: 'All services',
      simpleNoResults: 'No service matches that search. Try a simpler word.',
      groupRide: 'Order a ride', groupRideSub: 'Ride now, quick order, or fixed schedules',
      groupDeliver: 'Send something', groupDeliverSub: 'A parcel or an order from a nearby shop',
      groupMoney: 'Offers & money', groupMoneySub: 'Offers, coupons and points',
      groupWork: 'Work with us', groupWorkSub: 'Driving, delivery, or advertising your business',
      groupAccount: 'My account & help', groupAccountSub: 'Your details, safety, support and app appearance',
      rideNow: 'Ride now', rideNowSub: 'Choose where you are going and see the price first',
      parcel: 'Send a parcel', parcelSub: 'Send something with a driver and track it with pickup and delivery codes',
      shopOrders: 'My shop orders', shopOrdersSub: 'Track food, pharmacy or supermarket orders',
      wallet: 'Wallet', walletSub: 'Your balance, transactions and wallet top-up',
      subscriptions: 'Subscriptions', subscriptionsSub: 'Plans that save money if you travel often',
      advertise: 'Advertise your business', advertiseSub: 'Show your shop offer to nearby Sikka customers',
      account: 'My account', accountSub: 'Your name, photo, city and car details',
      safety: 'Safety', safetySub: 'Emergency contact and trip sharing',
      support: 'Support', supportSub: 'Talk to us if you have a problem or question',
      displayPrefs: 'Language & appearance', displayPrefsSub: 'Arabic or English, dark or light, and font size',
      adminTools: 'Admin tools', adminToolsSub: 'Admin only: offers, contests, shops and ads',
      newRecurring: 'New recurring ride', newRental: 'New car-with-driver request',
      confirmShop: 'You are about to send this order to the shop. Check the items, address and payment method before confirming.',
      confirmRental: 'Accept this driver offer and confirm the rental at the shown price?',
      confirmAd: 'Send this ad request with the budget you entered? It will be reviewed before publishing.',
      ovDriverT: 'Own a car? Earn from your trips', ovDriverB: 'Estimate your earnings transparently and register as a driver in minutes.',
      ovOffersT: 'First-ride offers & friend invites', ovOffersB: 'See available offers, the invite contest and the leaderboard.',
      ovShopsT: 'Food, pharmacy & supermarket', ovShopsB: 'Order from nearby shops and track your order step by step.',
      ovRentalsT: 'Car with driver by the hour', ovRentalsB: 'Request a car with driver for private trips and receive price offers.',
      open: 'Open',
      drvTitle: 'Drive with Sikka',
      drvLead: 'A transparent calculator: enter your numbers to see the estimate after platform commission and costs. These are illustrative estimates, not a promise of fixed income — real earnings vary with demand, city and hours.',
      drvHours: 'Working hours per day', drvDays: 'Working days per week',
      drvRides: 'Rides per hour', drvFare: 'Average fare (EGP)',
      drvCommission: 'Platform commission %', drvFuel: 'Fuel & daily costs (EGP)',
      drvGross: 'Gross daily fares', drvCommissionAmt: 'Platform commission',
      drvCosts: 'Daily costs', drvNetDay: 'Estimated net per day',
      drvNetWeek: 'Estimated net per week', drvNetMonth: 'Estimated net per month (4 weeks)',
      drvActivate: 'Activate driver account', drvRegister: 'Register as a new driver',
      drvAlready: 'Your account is active as a driver — open driver mode from the side menu.',
      drvSteps: 'Activation steps: create a driver account, verify phone and email, add your car details, then start receiving rides.',
      cityTitle: 'Your city is not here yet?', cityLead: 'Register your interest so we know there is demand in your city.',
      cityName: 'City', cityPhone: 'Mobile number (optional)', cityAs: 'Interested as',
      cityRider: 'Rider', cityDriver: 'Driver', citySend: 'Register my interest',
      offTitle: 'Offers & invite contest',
      offFirstRide: 'First-ride offer', offDriver: 'New-driver offer',
      offNone: 'No active offer in this section right now; we will announce it here when available.',
      offContest: 'Friend invite contest',
      offContestLead: 'Invite friends to try Sikka; every successful invite moves you up the leaderboard.',
      offLeaderboard: 'Invite leaderboard', offNoBoard: 'No leaderboard yet — be the first to invite friends.',
      offInvites: 'invites', shareTitle: 'Share Sikka with friends',
      shareText: 'Try Sikka Safe Speed for your trips: clear price before ordering and live driver tracking.',
      shareCopy: 'Copy link', copied: 'Link copied, paste it anywhere.',
      quickTitle: 'Quick order', quickLead: 'Repeat your usual trip in one tap.',
      quickLast: 'Last time', quickHome: 'Home', quickWork: 'Work',
      quickFrequent: 'Frequent destinations', quickNone: 'No frequent destinations yet; they will appear after your first rides.',
      quickSetHome: 'Type your home address', quickSetWork: 'Type your work address',
      quickUse: 'Ride there', quickTimes: 'times',
      adsTitle: 'Local ads', adsLead: 'Clearly labelled ads from local businesses that asked to appear here.',
      adsNone: 'No ads are showing right now.',
      adsRequest: 'Request an ad for your business', adsBusiness: 'Business name', adsHeadline: 'Ad headline',
      adsBody: 'Ad text', adsCity: 'City', adsPhone: 'Contact number',
      adsLink: 'Link (optional)', adsCategory: 'Category', adsDays: 'Days to run', adsBudget: 'Budget (EGP)', adsPlacement: 'Placement', adsSend: 'Send ad request',
      adsMine: 'My ad requests', adsVisit: 'Visit link',
      shopsTitle: 'Shops', shopsLead: 'Food, pharmacy and supermarket. Pick a shop, add to cart, and track your order.',
      catAll: 'All', catFood: 'Food', catPharmacy: 'Pharmacy', catMarket: 'Supermarket', catOther: 'Other',
      shopsNone: 'No shops available in this category right now.',
      shopOpen: 'Browse & order', shopNoProducts: 'This shop has not added products yet; type your order by name and we will pass it on.',
      shopCustomName: 'Type an item you want', shopAdd: 'Add', cart: 'Cart',
      cartEmpty: 'Your cart is empty; add items from any shop.',
      cartTotal: 'Approximate total', checkoutAddress: 'Delivery address',
      checkoutPhone: 'Mobile number', checkoutNotes: 'Notes (optional)',
      checkoutSend: 'Place order', paymentMethod: 'Payment method', payCash: 'Cash', payWallet: 'Sikka wallet', shopOps: 'Shop & delivery operations', shopAccept: 'Accept order', shopReject: 'Reject', requestDriver: 'Request driver', driverAccept: 'Accept delivery', pickedUp: 'Picked up', driverWithdraw: 'Withdraw', delivered: 'Delivered', orderSent: 'Your order was recorded; track it under “My orders” below.',
      myOrders: 'My orders', ordersNone: 'You have not ordered from shops yet.',
      stPending: 'Awaiting confirmation', stConfirmed: 'Confirmed', stPreparing: 'Preparing',
      stOnWay: 'On the way', stDelivered: 'Delivered', stCancelled: 'Cancelled', stReceived: 'Received',
      orderCancel: 'Cancel order', orderReceived: 'Confirm receipt',
      recTitle: 'Recurring rides', recLead: 'Airport, university or school on fixed schedules, without re-ordering every time.',
      recKind: 'Ride type', recAirport: 'Airport', recUniversity: 'University', recSchool: 'School', recOther: 'Other',
      recPickup: 'Pickup point', recDest: 'Destination', recPickupCoords: 'Pickup coordinates (lat,lng)', recDestCoords: 'Destination coordinates (lat,lng)', recCoordsHint: 'Copy coordinates from the map as 27.18,31.18', recTime: 'Time',
      recDays: 'Repeat days', recStart: 'Starts from', recNotes: 'Notes (optional)',
      recCreate: 'Create recurring ride', recMine: 'My recurring rides',
      recNone: 'You have not created recurring rides yet.',
      recMaterialize: 'Turn into a ride request now', recPause: 'Pause', recResume: 'Resume',
      recDelete: 'Delete', recActive: 'Active', recPaused: 'Paused',
      day0: 'Sunday', day1: 'Monday', day2: 'Tuesday', day3: 'Wednesday',
      day4: 'Thursday', day5: 'Friday', day6: 'Saturday',
      rentTitle: 'Rent a car with driver', rentLead: 'Request a car with driver by the hour for an occasion or private trip, receive driver offers and compare.',
      rentPickup: 'Pickup location', rentCity: 'City', rentDest: 'Destination / route (optional)',
      rentDate: 'Date & time', rentHours: 'Number of hours', rentCar: 'Preferred car type',
      rentBudget: 'Approximate budget (EGP, optional)', rentNotes: 'Extra details (optional)',
      rentCreate: 'Publish rental request', rentMine: 'My rental requests',
      rentOpen: 'Open requests you can bid on', rentNone: 'No rental requests yet.',
      rentOfferPrice: 'Your price (EGP)', rentOfferMsg: 'Short message (optional)',
      rentOfferSend: 'Send your offer', rentOffers: 'Received offers',
      rentAccept: 'Accept offer', rentCancelReq: 'Cancel request', rentComplete: 'Complete rental',
      rentHoursUnit: 'hours', rentAccepted: 'Offer accepted', rentStatus: 'Status',
      setTitle: 'Settings', adminTitle: 'Expansion admin', adminWelcome: 'New welcome offer', adminContest: 'New referral contest', adminShop: 'New partner shop', adminProduct: 'New product', adminAds: 'Ads awaiting review', adminAward: 'Award contest prize', setLang: 'Language', setTheme: 'Appearance', setFont: 'Font size',
      setDark: 'Dark', setLight: 'Light', setNormal: 'Normal', setLarge: 'Large',
      setNote: 'The “Discover Sikka” sections are fully translated (Arabic/English). The existing main page is translated through a safe dictionary of common static texts only, so some parts may stay in Arabic until translated at the source — dynamic content and your data are never touched.',
      etaApprox: 'Estimated arrival in about', etaMin: 'min', etaNote: 'estimate',
      promoDriverT: 'Own a car?', promoDriverB: 'Estimate your earnings as a Sikka driver transparently before registering.',
      promoShopsT: 'New on Sikka', promoShopsB: 'Food, pharmacy and supermarket shops plus car-with-driver rental — discover them now.',
      status: 'Status'
    }
  };

  /* Safe dictionary for the pre-existing main page: exact static texts only.
     Dynamic content (names, prices, messages) never matches, so it is safe. */
  var STATIC_DICT = {
    'تسجيل الدخول': 'Log in', 'إنشاء حساب': 'Create account', 'إنشاء الحساب': 'Create account',
    'عندي حساب، سجّل دخول': 'I have an account, log in', 'دخول': 'Log in', 'خروج': 'Log out',
    'تسجيل الخروج': 'Log out', 'اطلب مشوارك في ثواني': 'Order your ride in seconds',
    'سكة': 'Sikka', 'أهلاً': 'Welcome', 'المحفظة الداخلية': 'Internal wallet',
    'المحفظة': 'Wallet', 'اطلب مشوار 🚗': 'Order a ride 🚗', 'رحلاتي 🧾': 'My rides 🧾',
    'رحلاتي': 'My rides', 'الرحلات المتاحة 🚕': 'Available rides 🚕', 'الرحلات المتاحة': 'Available rides',
    'رحلاتي كسواق 🛣️': 'My driver rides 🛣️', 'رحلاتي كسواق': 'My driver rides',
    'بيانات العربية': 'Car details', 'حفظ بيانات العربية': 'Save car details',
    'الموديل': 'Model', 'اللون': 'Colour', 'رقم اللوحة': 'Plate number',
    'الاسم بالكامل': 'Full name', 'الاسم': 'Name', 'رقم الموبايل': 'Mobile number',
    'العنوان': 'Address', 'إلغاء': 'Cancel', 'تطبيق': 'Apply', 'حفظ': 'Save',
    'رجوع لتسجيل الدخول': 'Back to log in', 'نسيت كلمة المرور؟': 'Forgot your password?',
    'مش عندك حساب؟': "Don't have an account?", 'استعادة كلمة المرور': 'Recover password',
    'تأكيد الحساب': 'Verify account', 'تأكيد واتساب': 'Verify WhatsApp', 'تأكيد الإيميل': 'Verify email',
    'ابعت كود واتساب جديد': 'Send a new WhatsApp code', 'ابعت كود إيميل جديد': 'Send a new email code',
    'راكب': 'Rider', 'سواق': 'Driver', 'سواقون': 'Drivers', 'ركاب': 'Riders',
    'سجّل كسواق': 'Register as a driver', 'وضع السائق': 'Driver mode',
    'تفعيل وضع السائق': 'Activate driver mode', 'الأماكن المحفوظة': 'Saved places',
    'الإشعارات': 'Notifications', 'الأمان': 'Safety', 'الإعدادات': 'Settings', 'الدعم': 'Support',
    'الدفع والمحفظة': 'Payment & wallet', 'خدمات Sikka': 'Sikka services',
    'سجّل دخولك لعرض ملفك': 'Log in to view your profile', 'داخل المدينة': 'Within the city',
    'بين المدن': 'Between cities', 'اطلب سكة': 'Order Sikka', 'أدفع إزاي؟': 'How do I pay?',
    'اكتب سعرك بنفسك': 'Write your own price', 'سعرك بإيدك': 'Your price, your call',
    'أمانك أولًا': 'Your safety first', 'تتبع السواق': 'Track the driver',
    'تتبع مباشر للسواق': 'Live driver tracking', 'السواق وصل': 'Driver arrived',
    'جاري التحميل...': 'Loading...', 'لوحة الإدارة': 'Admin dashboard', 'إدارة': 'Admin',
    'المستخدمون': 'Users', 'الكوبونات': 'Coupons', 'إضافة كوبون': 'Add coupon',
    'حفظ الإعدادات': 'Save settings', 'تغيير كلمة المرور': 'Change password',
    'جهة اتصال الطوارئ': 'Emergency contact', 'حفظ جهة الطوارئ': 'Save emergency contact',
    'تواصل معنا': 'Contact us', 'الخصوصية': 'Privacy', 'الشروط': 'Terms',
    'أسئلة سريعة': 'Quick questions', 'إزاي بتشتغل؟': 'How does it work?',
    'جاهز تتحرك على سكة؟': 'Ready to move with Sikka?',
    'مشاوير داخل المدينة وبين المدن': 'Rides within and between cities',
    'نزّل تطبيق Sikka على موبايلك': 'Install the Sikka app on your phone',
    'أحدث الرحلات': 'Latest rides', 'سجل الطلبات': 'Order history',
    'اسم المكان': 'Place name', 'حفظ المكان': 'Save place', 'الوجهة الحالية': 'Current destination',
    'بأمان وسرعة': 'Safely and quickly', 'توثيق السواقين': 'Driver verification',
    'حفظ عرض السواقين الجدد': 'Save new-driver offer', 'الإسعاف 123': 'Ambulance 123',
    'الشرطة 122': 'Police 122', 'إرسال للدعم': 'Send to support', 'رسالتك': 'Your message',
    'رسائلي السابقة': 'My previous messages', 'إنشاء رابط مشاركة الرحلة': 'Create ride share link',
    'إلغاء روابط المشاركة': 'Cancel share links', 'العرض مفعّل': 'Offer active',
    'الكوبون مفعّل': 'Coupon active', 'جارية': 'In progress'
  };

  /* --------------------------- pure helpers --------------------------- */
  function num(v, fallback) {
    var n = Number(v);
    return isFinite(n) ? n : (fallback || 0);
  }
  function clamp(v, lo, hi) { return Math.min(hi, Math.max(lo, v)); }
  function round2(v) { return Math.round(v * 100) / 100; }

  /* Transparent driver earnings estimate (illustrative, not a promise). */
  function calcDriverEarnings(input) {
    input = input || {};
    var hours = clamp(num(input.hoursPerDay, 8), 0, 24);
    var days = clamp(num(input.daysPerWeek, 6), 0, 7);
    var rides = clamp(num(input.ridesPerHour, 1.5), 0, 10);
    var fare = Math.max(0, num(input.avgFare, 60));
    var commissionPct = clamp(num(input.commissionPct, 15), 0, 90);
    var costs = Math.max(0, num(input.dailyCosts, 150));
    var grossDay = hours * rides * fare;
    var commissionDay = grossDay * commissionPct / 100;
    var netDay = grossDay - commissionDay - costs;
    return {
      grossDay: round2(grossDay), commissionDay: round2(commissionDay),
      costsDay: round2(costs), netDay: round2(netDay),
      netWeek: round2(netDay * days), netMonth: round2(netDay * days * 4),
      ridesDay: round2(hours * rides)
    };
  }

  function haversineKm(a, b) {
    var R = 6371, toRad = function (d) { return d * Math.PI / 180; };
    var dLat = toRad(b[0] - a[0]), dLng = toRad(b[1] - a[1]);
    var h = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(toRad(a[0])) * Math.cos(toRad(b[0])) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
    return 2 * R * Math.asin(Math.sqrt(h));
  }
  /* Rough city ETA in minutes at an assumed average speed. Estimate only. */
  function estimateEtaMinutes(from, to, avgKmh) {
    if (!from || !to) return null;
    var km = haversineKm(from, to);
    return Math.max(1, Math.round(km / (avgKmh || 25) * 60));
  }
  function interpolatePoint(from, to, t) {
    t = clamp(num(t, 0), 0, 1);
    return [from[0] + (to[0] - from[0]) * t, from[1] + (to[1] - from[1]) * t];
  }
  function shareUrls(url, text) {
    var u = encodeURIComponent(url || ''), x = encodeURIComponent(text || '');
    return {
      whatsapp: 'https://wa.me/?text=' + encodeURIComponent((text || '') + ' ' + (url || '')),
      facebook: 'https://www.facebook.com/sharer/sharer.php?u=' + u,
      telegram: 'https://t.me/share/url?url=' + u + '&text=' + x
    };
  }
  function cartTotalCents(items) {
    return (items || []).reduce(function (sum, it) {
      return sum + Math.max(0, Math.round(num(it.price_cents, 0))) * Math.max(0, Math.round(num(it.qty, 0)));
    }, 0);
  }
  function isSafeUrl(url) {
    return typeof url === 'string' && (/^https?:\/\//i.test(url) || url.charAt(0) === '/');
  }
  function isDemo(item) {
    return Boolean(item && (item.is_demo || item.demo || item.isDemo));
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      I18N: I18N, STATIC_DICT: STATIC_DICT,
      calcDriverEarnings: calcDriverEarnings, haversineKm: haversineKm,
      estimateEtaMinutes: estimateEtaMinutes, interpolatePoint: interpolatePoint,
      shareUrls: shareUrls, cartTotalCents: cartTotalCents,
      isSafeUrl: isSafeUrl, isDemo: isDemo
    };
  }
  if (typeof document === 'undefined') return; // Node test import: helpers only.

  /* ------------------------------ state ------------------------------ */
  function loadJson(key, fallback) {
    try {
      var raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (_) { return fallback; }
  }
  function saveJson(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch (_) { /* private mode */ }
  }
  var settings = loadJson(SETTINGS_KEY, {});
  settings.lang = settings.lang === 'en' ? 'en' : 'ar';
  settings.theme = settings.theme === 'dark' ? 'dark' : 'light';
  settings.font = settings.font === 'large' ? 'large' : 'normal';

  var state = {
    tab: 'overview', group: null, history: [], settingsView: 'prefs', open: false, loaded: false, loading: false,
    pub: null, my: null, quick: null, pubError: false, myError: false,
    shopCategory: 'all', openShopId: null, cart: {}, cartShop: null,
    seenImpressions: {}
  };

  function t(key) {
    return (I18N[settings.lang] && I18N[settings.lang][key]) || I18N.ar[key] || key;
  }
  function $(sel, root) { return (root || document).querySelector(sel); }
  function $all(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }
  function esc(value) {
    return String(value === undefined || value === null ? '' : value)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function token() {
    try { return localStorage.getItem(TOKEN_KEY); } catch (_) { return null; }
  }
  function isAuthed() { return Boolean(token() || window.currentUser); }
  function me() { return window.currentUser || {}; }
  function money(cents, plain) {
    var v = cents !== undefined && cents !== null ? num(cents) / 100 : num(plain);
    var s = (Math.round(v * 100) / 100).toLocaleString(settings.lang === 'en' ? 'en-EG' : 'ar-EG');
    return s + ' ' + t('egp');
  }
  function priceOf(item) {
    if (!item) return '';
    if (item.price_cents !== undefined && item.price_cents !== null) return money(item.price_cents);
    if (item.price !== undefined && item.price !== null) return money(null, item.price);
    if (item.amount_cents !== undefined && item.amount_cents !== null) return money(item.amount_cents);
    return '';
  }
  function toast(message) {
    if (typeof window.showToast === 'function') { window.showToast(message); return; }
    var box = document.getElementById('toastBox');
    if (!box) return;
    var node = document.createElement('div');
    node.className = 'toast'; node.textContent = message;
    box.appendChild(node);
    setTimeout(function () { node.remove(); }, 6000);
  }
  function friendlyError(error) {
    var message = error && error.message ? String(error.message) : '';
    if (settings.lang === 'ar' && /[\u0600-\u06FF]/.test(message)) return message;
    if (/401|unauthori[sz]ed|token|session/i.test(message)) return t('loginFirst');
    if (/failed to fetch|network|load failed/i.test(message)) return t('loadError');
    return t('genericError');
  }
  function api(path, options) {
    options = options || {};
    var headers = { 'Content-Type': 'application/json' };
    var tk = token();
    if (tk) headers.Authorization = 'Bearer ' + tk;
    return fetch(path, {
      method: options.method || 'GET',
      headers: headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined
    }).then(function (res) {
      return res.text().then(function (text) {
        var data = null;
        try { data = text ? JSON.parse(text) : null; } catch (_) { data = null; }
        if (!res.ok) {
          var msg = (data && (data.error || data.message)) || ('HTTP ' + res.status);
          throw new Error(msg);
        }
        return data || {};
      });
    });
  }
  /* Response shapes may nest under data/result or use alias keys; be lenient. */
  function unwrap(data) {
    if (data && typeof data === 'object' && !Array.isArray(data)) {
      if (data.data && typeof data.data === 'object') return data.data;
      if (data.result && typeof data.result === 'object') return data.result;
    }
    return data || {};
  }
  function arrOf(obj, keys) {
    obj = unwrap(obj);
    if (Array.isArray(obj)) return obj;
    for (var i = 0; i < keys.length; i++) {
      if (Array.isArray(obj[keys[i]])) return obj[keys[i]];
    }
    return [];
  }
  function pick(obj, keys) {
    if (!obj) return undefined;
    for (var i = 0; i < keys.length; i++) {
      if (obj[keys[i]] !== undefined && obj[keys[i]] !== null) return obj[keys[i]];
    }
    return undefined;
  }
  function goScreen(id) {
    if (typeof window.showScreen === 'function') { window.showScreen(id); return true; }
    var el = document.getElementById(id);
    if (!el) return false;
    $all('.screen').forEach(function (s) { s.classList.toggle('active', s.id === id); });
    window.scrollTo(0, 0);
    return true;
  }

  /* --------------------- settings + main-page i18n --------------------- */
  var originalText = (typeof WeakMap !== 'undefined') ? new WeakMap() : null;
  var originalAttr = (typeof WeakMap !== 'undefined') ? new WeakMap() : null;

  function translateStatic(root) {
    if (!root) return;
    var toEn = settings.lang === 'en';
    var walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode: function (node) {
        var p = node.parentElement;
        if (!p || p.closest('#expansionRoot, script, style, textarea, [data-no-translate]')) {
          return NodeFilter.FILTER_REJECT;
        }
        return NodeFilter.FILTER_ACCEPT;
      }
    });
    var nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    nodes.forEach(function (node) {
      var raw = node.nodeValue;
      var trimmed = raw.trim();
      if (!trimmed) return;
      if (toEn) {
        var en = STATIC_DICT[trimmed];
        if (en) {
          if (originalText && !originalText.has(node)) originalText.set(node, raw);
          node.nodeValue = raw.replace(trimmed, en);
        }
      } else if (originalText && originalText.has(node)) {
        node.nodeValue = originalText.get(node);
      }
    });
    // placeholders / aria-labels / titles, exact-match only
    $all('[placeholder], [aria-label], [title]', root).forEach(function (el) {
      if (el.closest('#expansionRoot')) return;
      ['placeholder', 'aria-label', 'title'].forEach(function (attr) {
        var val = el.getAttribute(attr);
        if (!val) return;
        var store = originalAttr && originalAttr.get(el);
        if (toEn && STATIC_DICT[val.trim()]) {
          if (originalAttr) {
            store = store || {}; if (!(attr in store)) store[attr] = val;
            originalAttr.set(el, store);
          }
          el.setAttribute(attr, STATIC_DICT[val.trim()]);
        } else if (!toEn && store && store[attr]) {
          el.setAttribute(attr, store[attr]);
        }
      });
    });
  }

  var translateTimer = null;
  function watchStaticTranslation() {
    if (typeof MutationObserver === 'undefined' || !document.body) return;
    var observer = new MutationObserver(function () {
      if (settings.lang !== 'en') return;
      clearTimeout(translateTimer);
      translateTimer = setTimeout(function () { translateStatic(document.body); }, 350);
    });
    observer.observe(document.body, { childList: true, subtree: true });
  }

  function applySettings(rerender) {
    saveJson(SETTINGS_KEY, settings);
    document.documentElement.lang = settings.lang;
    document.documentElement.dir = settings.lang === 'en' ? 'ltr' : 'rtl';
    document.documentElement.setAttribute('data-expansion-theme', settings.theme);
    document.documentElement.setAttribute('data-expansion-font', settings.font);
    translateStatic(document.body);
    var fab = $('.exp-fab');
    if (fab) fab.textContent = '✦ ' + t('discover');
    if (rerender && state.open) renderPanel();
    renderPromoSlots();
  }

  /* --------------------------- panel shell --------------------------- */
  var TABS = [
    ['overview', 'tabOverview'], ['driver', 'tabDriver'], ['offers', 'tabOffers'],
    ['quick', 'tabQuick'], ['ads', 'tabAds'], ['shops', 'tabShops'],
    ['recurring', 'tabRecurring'], ['rentals', 'tabRentals'], ['settings', 'tabSettings']
  ];
  var GROUPS = [
    { id: 'ride', icon: '🚗', title: 'groupRide', sub: 'groupRideSub', choices: [      { icon: '⚡', title: 'quickTitle', sub: 'quickLead', tab: 'quick' },
      { icon: '🗓️', title: 'recTitle', sub: 'recLead', tab: 'recurring' },
      { icon: '🚙', title: 'rentTitle', sub: 'rentLead', tab: 'rentals' }
    ] },
    { id: 'deliver', icon: '📦', title: 'groupDeliver', sub: 'groupDeliverSub', choices: [      { icon: '🛒', title: 'shopsTitle', sub: 'shopsLead', tab: 'shops' }
    ] },
    { id: 'money', icon: '🎁', title: 'groupMoney', sub: 'groupMoneySub', choices: [
      { icon: '🎁', title: 'offTitle', sub: 'ovOffersB', tab: 'offers' }
    ] },
    { id: 'work', icon: '💼', title: 'groupWork', sub: 'groupWorkSub', choices: [
      { icon: '🚕', title: 'drvTitle', sub: 'ovDriverB', tab: 'driver' },
      { icon: '📣', title: 'advertise', sub: 'advertiseSub', tab: 'ads' }
    ] },
    { id: 'account', icon: '👤', title: 'groupAccount', sub: 'groupAccountSub', choices: [      { icon: '🌙', title: 'displayPrefs', sub: 'displayPrefsSub', tab: 'settings', settingsView: 'prefs' }
    ] }
  ];
  var TAB_GROUP = {
    quick: 'ride', recurring: 'ride', rentals: 'ride', shops: 'deliver',
    offers: 'money', driver: 'work', ads: 'work', settings: 'account'
  };
  function groupById(id) {
    for (var i = 0; i < GROUPS.length; i++) if (GROUPS[i].id === id) return GROUPS[i];
    return null;
  }
  function choicesForGroup(group) {
    var choices = (group.choices || []).slice();
    // نوع الحساب ثابت: أقسام الراكب ما تظهرش للسائق، وقسم السائق
    // ما يظهرش للراكب، عشان محدش يتحول من «اكتشف Sikka».
    var role = me() && me().role;
    if (role === 'driver') {
      choices = choices.filter(function (c) {
        return ['quick', 'recurring'].indexOf(c.tab) < 0;
      });
    } else if (role === 'rider') {
      choices = choices.filter(function (c) { return c.tab !== 'driver'; });
    }
    if (group.id === 'account' && me() && me().role === 'admin') {
      choices.push({ icon: '🛠️', title: 'adminTools', sub: 'adminToolsSub', tab: 'settings', settingsView: 'admin' });
    }
    return choices;
  }
  function navigateTab(tab, options) {
    options = options || {};
    if (tab === 'overview') {
      state.tab = 'overview'; state.group = null; state.history = [];
    } else {
      state.group = options.group || TAB_GROUP[tab] || state.group;
      state.tab = tab;
      state.settingsView = options.settingsView || (tab === 'settings' ? 'prefs' : state.settingsView);
      state.history = ['overview'];
      if (state.group) state.history.push('group:' + state.group);
    }
    renderPanel(); loadData();
    if (options.anchor) {
      setTimeout(function () {
        var target = document.querySelector('[data-exp-anchor="' + options.anchor + '"]');
        if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 80);
    }
  }
  function goBack() {
    var previous = state.history.pop();
    if (!previous) { closePanel(); return; }
    if (previous === 'overview') {
      state.tab = 'overview'; state.group = null;
    } else if (previous.indexOf('group:') === 0) {
      state.tab = 'overview'; state.group = previous.slice(6);
    }
    renderPanel();
  }
  function runChoice(choice) {
    if (choice.tab) {
      navigateTab(choice.tab, { group: state.group, anchor: choice.anchor, settingsView: choice.settingsView });
      return;
    }
    closePanel();
    if (choice.action === 'ride-now') { goScreen(isAuthed() ? 'ride' : 'login'); return; }
    if (choice.screen) { goScreen(isAuthed() ? choice.screen : 'login'); return; }
    if (choice.growth && typeof window.openSikkaGrowth === 'function') window.openSikkaGrowth(choice.growth);
    if (choice.drawer && typeof window.openSikkaDrawerAction === 'function') window.openSikkaDrawerAction(choice.drawer);
  }

  function ensureRoot() {
    var root = document.getElementById('expansionRoot');
    if (!root) {
      root = document.createElement('div');
      root.id = 'expansionRoot';
      document.body.appendChild(root);
    }
    if (!root.querySelector('.exp-overlay')) {
      root.innerHTML =
        '<div class="exp-overlay" hidden>' +
          '<div class="exp-panel" role="dialog" aria-modal="true" aria-label="' + esc(t('discover')) + '">' +
            '<div class="exp-head"><button type="button" class="exp-icon-btn" data-exp-back hidden aria-label="' + esc(t('simpleBack')) + '">→</button><h2></h2>' +
              '<button type="button" class="exp-icon-btn" data-exp-close aria-label="' + esc(t('close')) + '">✕</button>' +
            '</div>' +
              '<div class="exp-body"></div>' +
          '</div>' +
        '</div>';
      root.querySelector('[data-exp-close]').addEventListener('click', closePanel);
      root.querySelector('[data-exp-back]').addEventListener('click', goBack);
      root.querySelector('.exp-overlay').addEventListener('click', function (e) {
        if (e.target === e.currentTarget) closePanel();
      });
    }
    return root;
  }
  function ensureFab() {
    if (document.querySelector('[data-expansion-open]') || $('.exp-fab')) return;
    var fab = document.createElement('button');
    fab.type = 'button';
    fab.className = 'exp-fab';
    fab.setAttribute('data-expansion-open', '');
    fab.textContent = '✦ ' + t('discover');
    document.body.appendChild(fab);
  }
  function openPanel(tab) {
    ensureRoot();
    if (tab) {
      state.tab = tab;
      state.group = tab === 'overview' ? null : (TAB_GROUP[tab] || null);
      state.history = tab === 'overview' ? [] : ['overview'].concat(state.group ? ['group:' + state.group] : []);
      if (tab === 'settings') state.settingsView = 'prefs';
    }
    state.open = true;
    var overlay = $('#expansionRoot .exp-overlay');
    overlay.hidden = false;
    document.body.style.overflow = 'hidden';
    renderPanel();
    loadData();
    var closeBtn = $('#expansionRoot [data-exp-close]');
    if (closeBtn) closeBtn.focus();
  }
  function closePanel() {
    state.open = false;
    var overlay = $('#expansionRoot .exp-overlay');
    if (overlay) overlay.hidden = true;
    document.body.style.overflow = '';
  }
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && state.open) { if (state.history.length) goBack(); else closePanel(); }
  });
  document.addEventListener('click', function (e) {
    var opener = e.target.closest && e.target.closest('[data-expansion-open]');
    if (opener) {
      e.preventDefault();
      openPanel(opener.getAttribute('data-expansion-open') || undefined);
    }
  });

  function renderPanel() {
    var root = ensureRoot();
    var group = groupById(state.group);
    var title = state.tab === 'overview'
      ? (group ? t(group.title) : t('simpleTitle'))
      : t((TABS.filter(function (pair) { return pair[0] === state.tab; })[0] || ['overview', 'tabOverview'])[1]);
    var subtitle = state.tab === 'overview'
      ? (group ? t(group.sub) : t('simpleSub'))
      : (group ? t(group.title) : t('discoverSub'));
    root.querySelector('.exp-head h2').innerHTML = esc(title) + '<small>' + esc(subtitle) + '</small>';
    var back = root.querySelector('[data-exp-back]');
    if (back) {
      back.hidden = !state.history.length;
      back.setAttribute('aria-label', t('simpleBack'));
    }
    var body = root.querySelector('.exp-body');
    var renderers = {
      overview: renderOverview, driver: renderDriver, offers: renderOffers,
      quick: renderQuick, ads: renderAds, shops: renderShops,
      recurring: renderRecurring, rentals: renderRentals, settings: renderSettings
    };
    body.innerHTML = '';
    (renderers[state.tab] || renderOverview)(body);
    body.scrollTop = 0;
  }

  function loadData(force) {
    if (state.loading || (state.loaded && !force)) return;
    state.loading = true;
    var jobs = [
      api(API + '/public').then(function (d) { state.pub = unwrap(d); state.pubError = false; })
        .catch(function () { state.pub = state.pub || {}; state.pubError = true; })
    ];
    if (isAuthed()) {
      jobs.push(Promise.all([
        api(API + '/ads/mine').catch(function () { return {}; }),
        api(API + '/shop-orders/mine').catch(function () { return {}; }),
        api(API + '/shop-orders/incoming').catch(function () { return {}; }),
        api(API + '/shop-orders/available').catch(function () { return {}; }),
        api(API + '/recurring').catch(function () { return {}; }),
        api(API + '/rentals/mine').catch(function () { return {}; }),
        api(API + '/rentals').catch(function () { return {}; })
      ]).then(function (parts) {
        state.my = {
          ads: unwrap(parts[0]).ads || [],
          orders: unwrap(parts[1]).shop_orders || [],
          incoming_orders: unwrap(parts[2]).shop_orders || [],
          available_orders: unwrap(parts[3]).shop_orders || [],
          recurring: unwrap(parts[4]).recurring || [],
          rentals: unwrap(parts[5]).rentals || [],
          open_rentals: unwrap(parts[6]).rentals || [],
          offers: []
        };
        state.myError = false;
      }).catch(function () { state.my = state.my || {}; state.myError = true; }));
      jobs.push(api(API + '/quick-suggestions').then(function (d) { state.quick = unwrap(d); })
        .catch(function () { state.quick = state.quick || {}; }));
    }
    Promise.all(jobs).then(function () {
      state.loading = false;
      state.loaded = true;
      if (state.open) renderPanel();
      renderPromoSlots();
      observeAds();
    });
  }
  function refresh() { state.loaded = false; loadData(true); }

  function sectionHead(el, titleKey, leadKey) {
    el.innerHTML = '<h3>' + esc(t(titleKey)) + '</h3>' +
      (leadKey ? '<p class="exp-lead">' + esc(t(leadKey)) + '</p>' : '');
  }
  function statusBox(el) {
    if (state.loading && !state.loaded) {
      el.insertAdjacentHTML('beforeend', '<p class="exp-empty">' + esc(t('loading')) + '</p>');
      return true;
    }
    if (state.pubError && !Object.keys(state.pub || {}).length) {
      el.insertAdjacentHTML('beforeend',
        '<p class="exp-error">' + esc(t('loadError')) +
        ' <button type="button" class="exp-btn exp-btn-ghost exp-btn-small" data-exp-retry>' +
        esc(t('retry')) + '</button></p>');
      var btn = el.querySelector('[data-exp-retry]');
      if (btn) btn.addEventListener('click', refresh);
      return false;
    }
    return false;
  }
  function demoBadge(item) {
    return isDemo(item)
      ? ' <span class="exp-badge exp-badge-demo">' + esc(t('demo')) + '</span>' : '';
  }
  function requireLogin(el) {
    if (isAuthed()) return true;
    el.insertAdjacentHTML('beforeend',
      '<div class="exp-note">' + esc(t('loginFirst')) +
      ' <button type="button" class="exp-btn exp-btn-small" data-exp-login>' + esc(t('login')) + '</button></div>');
    var btn = el.querySelector('[data-exp-login]');
    if (btn) btn.addEventListener('click', function () { closePanel(); goScreen('login'); });
    return false;
  }
  function submitForm(form, handler) {
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var btn = form.querySelector('[type="submit"]');
      if (btn) btn.disabled = true;
      Promise.resolve()
        .then(function () { return handler(new FormData(form)); })
        .then(function () { toast(t('done')); refresh(); })
        .catch(function (err) { if (!err || err.message !== 'cancelled') toast(friendlyError(err)); })
        .then(function () { if (btn) btn.disabled = false; });
    });
  }

  /* ----------------------------- overview ----------------------------- */
  function renderOverview(el) {
    var group = groupById(state.group);

    var grid = document.createElement('div');
    grid.className = group ? 'simple-subgrid' : 'simple-group-grid';
    el.appendChild(grid);

    function draw(query) {
      query = String(query || '').trim().toLowerCase();
      var cards = [];
      if (!group) {
        GROUPS.forEach(function (item) {
          if (!choicesForGroup(item).length) return;
          var haystack = (t(item.title) + ' ' + t(item.sub) + ' ' +
            choicesForGroup(item).map(function (c) { return t(c.title) + ' ' + t(c.sub); }).join(' ')).toLowerCase();
          if (!query || haystack.indexOf(query) >= 0) {
            cards.push({ group: item, icon: item.icon, title: item.title, sub: item.sub });
          }
        });
      } else {
        choicesForGroup(group).forEach(function (choice) {
          cards.push({ choice: choice, icon: choice.icon, title: choice.title, sub: choice.sub });
        });
      }
      if (!cards.length) {
        grid.innerHTML = '<p class="simple-empty-search">' + esc(t('simpleNoResults')) + '</p>';
        return;
      }
      grid.innerHTML = cards.map(function (card, index) {
        return '<button type="button" class="' + (group ? 'simple-choice-card' : 'simple-group-card') +
          '" data-exp-simple-card="' + index + '">' +
          '<span class="simple-icon" aria-hidden="true">' + esc(card.icon) + '</span>' +
          (group
            ? '<span><strong>' + esc(t(card.title)) + '</strong><small>' + esc(t(card.sub)) + '</small></span>'
            : '<strong>' + esc(t(card.title)) + '</strong><small>' + esc(t(card.sub)) + '</small>') +
          '<span class="simple-arrow" aria-hidden="true">' + (settings.lang === 'en' ? '›' : '‹') + '</span>' +
          '</button>';
      }).join('');
      $all('[data-exp-simple-card]', grid).forEach(function (btn) {
        btn.addEventListener('click', function () {
          var card = cards[Number(btn.getAttribute('data-exp-simple-card'))];
          if (!card) return;
          if (card.group) {
            state.group = card.group.id;
            state.history = ['overview'];
            renderPanel();
          } else {
            runChoice(card.choice);
          }
        });
      });
    }
    draw('');
  }

  /* ------------------------------ driver ------------------------------ */
  function commissionDefault() {
    var pub = state.pub || {};
    var v = pick(pub, ['commission_percent', 'commissionPercent']) ||
      pick(pub.driver || {}, ['commission_percent', 'commissionPercent', 'commission']);
    return v !== undefined ? clamp(num(v), 0, 90) : 15;
  }
  function renderDriver(el) {
    sectionHead(el, 'drvTitle', 'drvLead');
    var card = document.createElement('div');
    card.className = 'exp-card';
    card.innerHTML =
      '<form class="exp-form" data-exp-calc>' +
        '<div class="exp-form-2">' +
          field('hours', t('drvHours'), 'number', '8', 'min="0" max="24" step="0.5"') +
          field('days', t('drvDays'), 'number', '6', 'min="0" max="7" step="1"') +
          field('rides', t('drvRides'), 'number', '1.5', 'min="0" max="10" step="0.1"') +
          field('fare', t('drvFare'), 'number', '60', 'min="0" step="1"') +
          field('commission', t('drvCommission'), 'number', String(commissionDefault()), 'min="0" max="90" step="1"') +
          field('costs', t('drvFuel'), 'number', '150', 'min="0" step="1"') +
        '</div>' +
        '<div class="exp-calc-out" data-exp-calc-out aria-live="polite"></div>' +
      '</form>';
    el.appendChild(card);
    var form = card.querySelector('[data-exp-calc]');
    function update() {
      var fd = new FormData(form);
      var r = calcDriverEarnings({
        hoursPerDay: fd.get('hours'), daysPerWeek: fd.get('days'),
        ridesPerHour: fd.get('rides'), avgFare: fd.get('fare'),
        commissionPct: fd.get('commission'), dailyCosts: fd.get('costs')
      });
      form.querySelector('[data-exp-calc-out]').innerHTML =
        calcRow(t('drvGross'), money(null, r.grossDay)) +
        calcRow(t('drvCommissionAmt'), '− ' + money(null, r.commissionDay)) +
        calcRow(t('drvCosts'), '− ' + money(null, r.costsDay)) +
        '<div class="exp-row-between"><span>' + esc(t('drvNetDay')) + '</span>' +
          '<span class="exp-calc-net">' + esc(money(null, r.netDay)) + '</span></div>' +
        calcRow(t('drvNetWeek'), money(null, r.netWeek)) +
        calcRow(t('drvNetMonth'), money(null, r.netMonth));
    }
    form.addEventListener('input', update);
    form.addEventListener('submit', function (e) { e.preventDefault(); });
    update();

    var act = document.createElement('div');
    act.className = 'exp-card';
    var isDriver = me().role === 'driver';
    act.innerHTML = '<p>' + esc(isDriver ? t('drvAlready') : t('drvSteps')) + '</p>' +
      '<div class="exp-row">' +
        (!isAuthed()
          ? '<button type="button" class="exp-btn" data-exp-driver-register>' + esc(t('drvRegister')) + '</button>' +
            '<button type="button" class="exp-btn exp-btn-ghost" data-exp-login2>' + esc(t('login')) + '</button>' : '') +
      '</div>';
    el.appendChild(act);
    var reg = act.querySelector('[data-exp-driver-register]');
    if (reg) reg.addEventListener('click', function () {
      closePanel();
      var existing = document.querySelector('[data-go="register"][data-register-role="driver"]');
      if (existing) existing.click(); else goScreen('register');
    });
    var login2 = act.querySelector('[data-exp-login2]');
    if (login2) login2.addEventListener('click', function () { closePanel(); goScreen('login'); });

    // city interest
    var city = document.createElement('div');
    city.className = 'exp-card';
    city.innerHTML = '<h4>' + esc(t('cityTitle')) + '</h4><p>' + esc(t('cityLead')) + '</p>' +
      '<form class="exp-form" data-exp-city>' +
        '<div class="exp-form-2">' +
          field('city', t('cityName'), 'text', '', 'required maxlength="80"') +
          field('phone', t('cityPhone'), 'tel', '', 'maxlength="20"') +
        '</div>' +
        '<label class="exp-field">' + esc(t('cityAs')) +
          '<select name="interest_type"><option value="rider">' + esc(t('cityRider')) + '</option>' +
          '<option value="driver">' + esc(t('cityDriver')) + '</option></select></label>' +
        '<button type="submit" class="exp-btn">' + esc(t('citySend')) + '</button>' +
      '</form>';
    el.appendChild(city);
    submitForm(city.querySelector('[data-exp-city]'), function (fd) {
      return api(API + '/city-interest', { method: 'POST', body: {
        city: fd.get('city'), phone: fd.get('phone') || undefined,
        interest_type: fd.get('interest_type'), as: fd.get('interest_type')
      } });
    });
  }
  function field(name, label, type, value, attrs) {
    return '<label class="exp-field">' + esc(label) +
      '<input name="' + esc(name) + '" type="' + esc(type) + '" value="' + esc(value) + '" ' + (attrs || '') + '></label>';
  }
  function calcRow(label, value) {
    return '<div class="exp-row-between"><span>' + esc(label) + '</span><b>' + esc(value) + '</b></div>';
  }

  /* ------------------------------ offers ------------------------------ */
  function shareLink() {
    var code = pick(me(), ['referral_code', 'referralCode', 'invite_code']);
    var base = window.location.origin + window.location.pathname;
    return code ? base + '?ref=' + encodeURIComponent(code) : base;
  }
  function renderOffers(el) {
    sectionHead(el, 'offTitle', null);
    statusBox(el);
    var pub = state.pub || {};
    var offers = arrOf(pub, ['offers', 'promos', 'promotions']);
    function offerCard(kindKey, matchers) {
      var found = offers.filter(function (o) {
        var kind = String(pick(o, ['kind', 'type', 'audience', 'code']) || '').toLowerCase();
        return matchers.some(function (m) { return kind.indexOf(m) !== -1; });
      })[0];
      var title = found ? (pick(found, ['title', 'name']) || t(kindKey)) : t(kindKey);
      var body = found
        ? (pick(found, ['body', 'description', 'details']) || '')
        : t('offNone');
      var extra = '';
      if (found) {
        var code = pick(found, ['code', 'coupon_code']);
        var value = priceOf(found) || (found.discount_percent ? found.discount_percent + '%' : '');
        extra = '<p>' + (value ? '<span class="exp-strong">' + esc(value) + '</span> ' : '') +
          (code ? '<span class="exp-badge">' + esc(code) + '</span>' : '') + demoBadge(found) + '</p>';
      }
      return '<article class="exp-card"><h4>' + esc(title) + '</h4><p>' + esc(body) + '</p>' + extra + '</article>';
    }
    var grid = document.createElement('div');
    grid.className = 'exp-grid exp-grid-2';
    grid.innerHTML = offerCard('offFirstRide', ['first', 'rider', 'welcome']) +
      offerCard('offDriver', ['driver']);
    // Any other live offers the API returns, shown as-is (escaped).
    offers.forEach(function (o) {
      var kind = String(pick(o, ['kind', 'type', 'audience', 'code']) || '').toLowerCase();
      if (/first|rider|welcome|driver/.test(kind)) return;
      grid.insertAdjacentHTML('beforeend',
        '<article class="exp-card"><h4>' + esc(pick(o, ['title', 'name']) || t('offTitle')) + demoBadge(o) +
        '</h4><p>' + esc(pick(o, ['body', 'description']) || '') + '</p></article>');
    });
    el.appendChild(grid);

    var contest = (pub.contest && typeof pub.contest === 'object') ? pub.contest : {};
    var board = arrOf(pub, ['leaderboard', 'referral_leaderboard', 'contest_leaderboard']);
    if (!board.length && Array.isArray(contest.leaderboard)) board = contest.leaderboard;
    var card = document.createElement('div');
    card.className = 'exp-card';
    card.innerHTML = '<h4>' + esc(pick(contest, ['title', 'name']) || t('offContest')) + demoBadge(contest) + '</h4>' +
      '<p>' + esc(pick(contest, ['body', 'description']) || t('offContestLead')) + '</p>' +
      '<h4>' + esc(t('offLeaderboard')) + '</h4>' +
      (board.length ? board.slice(0, 10).map(function (row, i) {
        var name = pick(row, ['name', 'full_name', 'display_name', 'user_name']) || '—';
        var count = pick(row, ['invites', 'invite_count', 'referrals', 'count', 'points']) || 0;
        return '<div class="exp-rank"><span class="exp-rank-num">' + (i + 1) + '</span>' +
          '<span style="flex:1">' + esc(name) + demoBadge(row) + '</span>' +
          '<b>' + esc(count) + ' ' + esc(t('offInvites')) + '</b></div>';
      }).join('') : '<p>' + esc(t('offNoBoard')) + '</p>');
    el.appendChild(card);

    var url = shareLink();
    var urls = shareUrls(url, t('shareText'));
    var share = document.createElement('div');
    share.className = 'exp-card';
    var shareIcons = {
      whatsapp: '<img class="exp-share-icon whatsapp-share-icon" src="data:image/webp;base64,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" alt="" aria-hidden="true" />',
      facebook: '<svg class="exp-share-icon facebook-brand-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><circle cx="12" cy="12" r="12" fill="#1877F2"/><path fill="#fff" d="M13.5 21v-7h2.35l.35-2.75H13.5V9.5c0-.8.22-1.34 1.37-1.34h1.47V5.7c-.25-.03-1.12-.11-2.13-.11-2.11 0-3.56 1.29-3.56 3.66v2H8.3V14h2.35v7Z"/></svg>',
      telegram: '<svg class="exp-share-icon telegram-brand-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><defs><linearGradient id="telegramGradientExpansion" x1="4" y1="3" x2="20" y2="21" gradientUnits="userSpaceOnUse"><stop stop-color="#37AEE2"/><stop offset="1" stop-color="#1E96C8"/></linearGradient></defs><circle cx="12" cy="12" r="12" fill="url(#telegramGradientExpansion)"/><path fill="#fff" d="M18.55 5.25 4.9 10.48c-.9.35-.87 1.48.05 1.78l3.5 1.12 1.35 4.2c.18.56.92.75 1.37.32l1.95-1.82 3.63 2.68c.52.38 1.27.11 1.42-.53l2.27-11.9c.15-.78-.61-1.38-1.34-1.08Z"/><path fill="#C8E6F5" d="m9.2 13.68 7.72-5.2-6.12 6.08-.25 2.47Z"/></svg>',
      copy: '<svg class="exp-share-icon exp-share-icon-copy link-brand-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><defs><linearGradient id="linkGradientExpansion" x1="4" y1="3" x2="20" y2="21" gradientUnits="userSpaceOnUse"><stop stop-color="#123B73"/><stop offset="1" stop-color="#D90429"/></linearGradient></defs><circle cx="12" cy="12" r="12" fill="url(#linkGradientExpansion)"/><g fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.2 13.8a3.6 3.6 0 0 0 5.1 0l2.2-2.2a3.6 3.6 0 1 0-5.1-5.1l-1.1 1.1"/><path d="M13.8 10.2a3.6 3.6 0 0 0-5.1 0l-2.2 2.2a3.6 3.6 0 1 0 5.1 5.1l1.1-1.1"/></g></svg>'
    };
    share.innerHTML = '<h4>' + esc(t('shareTitle')) + '</h4>' +
      '<div class="exp-share-row">' +
        '<a class="exp-btn" target="_blank" rel="noopener" href="' + esc(urls.whatsapp) + '">' + shareIcons.whatsapp + '<span>WhatsApp</span></a>' +
        '<a class="exp-btn" target="_blank" rel="noopener" href="' + esc(urls.facebook) + '">' + shareIcons.facebook + '<span>Facebook</span></a>' +
        '<a class="exp-btn" target="_blank" rel="noopener" href="' + esc(urls.telegram) + '">' + shareIcons.telegram + '<span>Telegram</span></a>' +
        '<button type="button" class="exp-btn exp-btn-ghost" data-exp-copy>' + shareIcons.copy + '<span>' + esc(t('shareCopy')) + '</span></button>' +
      '</div>';
    el.appendChild(share);
    share.querySelector('[data-exp-copy]').addEventListener('click', function () {
      function done() { toast(t('copied')); }
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(url).then(done).catch(function () { window.prompt(t('shareCopy'), url); });
      } else { window.prompt(t('shareCopy'), url); }
    });
  }

  /* ------------------------------- quick ------------------------------ */
  function placeLabel(p) {
    if (!p) return '';
    if (typeof p === 'string') return p;
    return pick(p, ['label', 'name', 'address', 'dest_label', 'destination']) || '';
  }
  function usePlace(place) {
    var label = placeLabel(place);
    var lat = num(pick(place, ['lat', 'latitude']), NaN);
    var lng = num(pick(place, ['lng', 'lon', 'longitude']), NaN);
    // remember as "last time" locally, whatever route we take
    var places = loadJson(PLACES_KEY, {});
    places.last = { label: label, lat: isFinite(lat) ? lat : undefined, lng: isFinite(lng) ? lng : undefined };
    saveJson(PLACES_KEY, places);
    closePanel();
    // Optional, guarded map hookup: only the app's published SikkaRide API.
    try {
      if (isFinite(lat) && isFinite(lng) && window.SikkaRide &&
          typeof window.SikkaRide.usePlace === 'function') {
        window.SikkaRide.usePlace({ lat: lat, lng: lng, label: label }, 'dest');
        return;
      }
    } catch (_) { /* fall through to the safe path */ }
    goScreen('ride');
    var search = document.getElementById('placeSearch');
    if (search && label) {
      search.value = label;
      search.dispatchEvent(new Event('input', { bubbles: true }));
      search.focus();
    }
  }
  function renderQuick(el) {
    sectionHead(el, 'quickTitle', 'quickLead');
    if (!isAuthed()) requireLogin(el);
    var q = state.quick || {};
    var saved = loadJson(PLACES_KEY, {});
    var last = q.last || q.last_ride || q.last_destination || saved.last;
    var home = q.home || saved.home;
    var work = q.work || saved.work;
    var frequent = arrOf(q, ['frequent', 'frequent_destinations', 'suggestions', 'places', 'destinations']);

    var grid = document.createElement('div');
    grid.className = 'exp-quick-grid';
    function quickCard(key, place, titleKey) {
      return '<button type="button" class="exp-quick" data-exp-quick="' + key + '">' +
        '<b>' + esc(t(titleKey)) + '</b><span>' +
        esc(placeLabel(place) || t('quickNone')) + '</span></button>';
    }
    grid.innerHTML = quickCard('last', last, 'quickLast') +
      quickCard('home', home, 'quickHome') + quickCard('work', work, 'quickWork');
    el.appendChild(grid);
    var byKey = { last: last, home: home, work: work };
    $all('[data-exp-quick]', grid).forEach(function (btn) {
      btn.addEventListener('click', function () {
        var place = byKey[btn.getAttribute('data-exp-quick')];
        if (place && placeLabel(place)) usePlace(place);
        else toast(t('quickNone'));
      });
    });

    // save home/work locally (works even before the API knows them)
    var saveCard = document.createElement('div');
    saveCard.className = 'exp-card';
    saveCard.innerHTML =
      '<form class="exp-form" data-exp-places><div class="exp-form-2">' +
        field('home', t('quickSetHome'), 'text', placeLabel(home), 'maxlength="120"') +
        field('work', t('quickSetWork'), 'text', placeLabel(work), 'maxlength="120"') +
      '</div><button type="submit" class="exp-btn exp-btn-ghost">' + esc(t('save')) + '</button></form>';
    el.appendChild(saveCard);
    saveCard.querySelector('[data-exp-places]').addEventListener('submit', function (e) {
      e.preventDefault();
      var fd = new FormData(e.target);
      var places = loadJson(PLACES_KEY, {});
      places.home = { label: String(fd.get('home') || '').trim() };
      places.work = { label: String(fd.get('work') || '').trim() };
      saveJson(PLACES_KEY, places);
      toast(t('done'));
      renderPanel();
    });

    var freq = document.createElement('div');
    freq.innerHTML = '<h4 style="margin:6px 0 10px">' + esc(t('quickFrequent')) + '</h4>';
    if (!frequent.length) {
      freq.insertAdjacentHTML('beforeend', '<p class="exp-empty">' + esc(t('quickNone')) + '</p>');
    } else {
      frequent.slice(0, 12).forEach(function (place) {
        var count = pick(place, ['count', 'trips', 'times']);
        var row = document.createElement('div');
        row.className = 'exp-card';
        row.innerHTML = '<div class="exp-row-between"><span><b>' + esc(placeLabel(place)) + '</b>' +
          (count ? ' <span class="exp-badge">' + esc(count) + ' ' + esc(t('quickTimes')) + '</span>' : '') +
          demoBadge(place) + '</span>' +
          '<button type="button" class="exp-btn exp-btn-small">' + esc(t('quickUse')) + '</button></div>';
        row.querySelector('button').addEventListener('click', function () { usePlace(place); });
        freq.appendChild(row);
      });
    }
    el.appendChild(freq);
  }

  /* -------------------------------- ads ------------------------------- */
  function adCard(ad) {
    var link = pick(ad, ['link_url', 'url', 'href']);
    var img = pick(ad, ['image_url', 'image']);
    return '<article class="exp-card" data-exp-ad="' + esc(ad.id) + '">' +
      '<p><span class="exp-badge exp-badge-ad">' + esc(t('ad')) + '</span>' + demoBadge(ad) +
      (ad.category ? ' <span class="exp-badge">' + esc(ad.category) + '</span>' : '') +
      (ad.city ? ' <span class="exp-badge">' + esc(ad.city) + '</span>' : '') + '</p>' +
      (isSafeUrl(img) ? '<img class="exp-shop-img" loading="lazy" alt="" src="' + esc(img) + '">' : '') +
      '<h4>' + esc(pick(ad, ['title', 'headline', 'business_name', 'name']) || '') + '</h4>' +
      '<p>' + esc(pick(ad, ['body', 'description', 'text']) || '') + '</p>' +
      (isDemo(ad) ? '<p>' + esc(t('demoNote')) + '</p>' : '') +
      (isSafeUrl(link)
        ? '<a class="exp-btn exp-btn-small" data-exp-ad-link target="_blank" rel="noopener" href="' +
          esc(link) + '">' + esc(t('adsVisit')) + '</a>' : '') +
      '</article>';
  }
  function observeAds() {
    var cards = $all('[data-exp-ad]');
    if (!cards.length) return;
    function impression(card) {
      var id = card.getAttribute('data-exp-ad');
      if (!id || state.seenImpressions[id]) return;
      state.seenImpressions[id] = true;
      api(API + '/ads/' + encodeURIComponent(id) + '/impression', { method: 'POST', body: {} })
        .catch(function () { /* tracking must never break the UI */ });
    }
    cards.forEach(function (card) {
      var link = card.querySelector('[data-exp-ad-link]');
      if (link && !link.dataset.expBound) {
        link.dataset.expBound = '1';
        link.addEventListener('click', function () {
          api(API + '/ads/' + encodeURIComponent(card.getAttribute('data-exp-ad')) + '/click',
            { method: 'POST', body: {} }).catch(function () {});
        });
      }
    });
    if (typeof IntersectionObserver === 'undefined') { cards.forEach(impression); return; }
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (entry.isIntersecting) { impression(entry.target); io.unobserve(entry.target); }
      });
    }, { threshold: 0.4 });
    cards.forEach(function (card) { io.observe(card); });
  }
  function renderAds(el) {
    sectionHead(el, 'adsTitle', 'adsLead');
    statusBox(el);
    var ads = arrOf(state.pub || {}, ['ads', 'advertisements', 'local_ads']);
    var host = document.createElement('div');
    host.innerHTML = ads.length ? ads.map(adCard).join('')
      : '<p class="exp-empty">' + esc(t('adsNone')) + '</p>';
    el.appendChild(host);
    observeAds();

    var req = document.createElement('details');
    req.className = 'exp-disclosure';
    req.innerHTML = '<summary>' + esc(t('adsRequest')) + '</summary><div class="exp-disclosure-body">' +
      '<form class="exp-form" data-exp-ad-form>' +
        '<div class="exp-form-2">' +
          field('business_name', t('adsBusiness'), 'text', '', 'required maxlength="100"') +
          field('title', t('adsHeadline'), 'text', '', 'required maxlength="120"') +
          field('city', t('adsCity'), 'text', '', 'maxlength="80"') +
          field('phone', t('adsPhone'), 'tel', '', 'maxlength="20"') +
          field('category', t('adsCategory'), 'text', '', 'maxlength="60"') +
          field('link_url', t('adsLink'), 'url', '', 'maxlength="300" placeholder="https://"') +
          field('days', t('adsDays'), 'number', '7', 'required min="1" max="90" step="1"') +
          field('budget', t('adsBudget'), 'number', '50', 'required min="5" step="1"') +
        '</div>' +
        '<div class="exp-form-2">' +
          '<label class="exp-field">' + esc(t('adsPlacement')) +
            '<select name="placement"><option value="home">home</option><option value="landing">landing</option><option value="drawer">drawer</option><option value="rider_sheet">rider</option><option value="driver_idle">driver</option></select></label>' +
          '<label class="exp-field">' + esc(t('paymentMethod')) +
            '<select name="payment_method"><option value="wallet">' + esc(t('payWallet')) + '</option><option value="manual">manual</option></select></label>' +
        '</div>' +
        '<label class="exp-field">' + esc(t('adsBody')) +
          '<textarea name="body" rows="3" maxlength="500"></textarea></label>' +
        '<button type="submit" class="exp-btn">' + esc(t('adsSend')) + '</button>' +
      '</form></div>';
    el.appendChild(req);
    requireLogin(req); if (true) { // submit stays bound: unauthenticated submit gets a friendly API error, never a page reload
      submitForm(req.querySelector('[data-exp-ad-form]'), function (fd) {
        if (!window.confirm(t('confirmAd'))) return Promise.reject(new Error('cancelled'));
        return api(API + '/ads', { method: 'POST', body: {
          business_name: fd.get('business_name'), title: fd.get('title'),
          body: fd.get('body'), city: fd.get('city'), phone: fd.get('phone'),
          category: fd.get('category'), link_url: fd.get('link_url') || undefined, days: num(fd.get('days')), budget_cents: Math.round(num(fd.get('budget')) * 100), placement: fd.get('placement'), payment_method: fd.get('payment_method')
        } });
      });
    }
    var mine = arrOf(state.my || {}, ['ads', 'my_ads', 'ad_requests']);
    if (mine.length) {
      var mineEl = document.createElement('div');
      mineEl.innerHTML = '<h4 style="margin:6px 0 10px">' + esc(t('adsMine')) + '</h4>' +
        mine.map(function (ad) {
          return '<article class="exp-card"><div class="exp-row-between"><b>' +
            esc(pick(ad, ['title', 'business_name']) || '') + demoBadge(ad) + '</b>' +
            '<span class="exp-badge">' + esc(t('status')) + ': ' + esc(ad.status || '—') + '</span></div></article>';
        }).join('');
      el.appendChild(mineEl);
    }
  }

  /* ------------------------------- shops ------------------------------ */
  var SHOP_CATS = [
    ['all', 'catAll'], ['food', 'catFood'], ['pharmacy', 'catPharmacy'],
    ['supermarket', 'catMarket'], ['other', 'catOther']
  ];
  function shopCategory(shop) {
    var c = String(pick(shop, ['category', 'type', 'kind']) || '').toLowerCase();
    if (/food|restaurant|مطعم|أكل|اكل/.test(c)) return 'food';
    if (/pharm|صيدل/.test(c)) return 'pharmacy';
    if (/super|market|grocery|سوبر|بقال/.test(c)) return 'supermarket';
    return 'other';
  }
  function cartItems() {
    return Object.keys(state.cart).map(function (k) { return state.cart[k]; })
      .filter(function (it) { return it.qty > 0; });
  }
  function renderShops(el) {
    sectionHead(el, 'shopsTitle', 'shopsLead');
    statusBox(el);
    var shops = arrOf(state.pub || {}, ['shops', 'stores', 'merchants']);
    var chips = document.createElement('div');
    chips.className = 'exp-chips';
    chips.innerHTML = SHOP_CATS.map(function (c) {
      return '<button type="button" class="exp-chip" data-exp-cat="' + c[0] + '"' +
        ' aria-pressed="' + (state.shopCategory === c[0]) + '">' + esc(t(c[1])) + '</button>';
    }).join('');
    el.appendChild(chips);
    $all('[data-exp-cat]', chips).forEach(function (btn) {
      btn.addEventListener('click', function () {
        state.shopCategory = btn.getAttribute('data-exp-cat');
        renderPanel();
      });
    });

    var visible = shops.filter(function (s) {
      return state.shopCategory === 'all' || shopCategory(s) === state.shopCategory;
    });
    var host = document.createElement('div');
    if (!visible.length) {
      host.innerHTML = '<p class="exp-empty">' + esc(t('shopsNone')) + '</p>';
    }
    visible.forEach(function (shop) { host.appendChild(shopCard(shop)); });
    el.appendChild(host);
    el.appendChild(cartCard());
    var ordersCard = myOrdersCard(); ordersCard.setAttribute('data-exp-anchor', 'orders'); el.appendChild(ordersCard);
    el.appendChild(shopOpsCard());
  }
  function shopCard(shop) {
    var card = document.createElement('article');
    card.className = 'exp-card';
    var img = pick(shop, ['image_url', 'image', 'logo_url']);
    var products = arrOf(shop, ['products', 'items', 'menu']);
    var isOpen = String(state.openShopId) === String(shop.id);
    card.innerHTML =
      (isSafeUrl(img) ? '<img class="exp-shop-img" loading="lazy" alt="" src="' + esc(img) + '">' : '') +
      '<h4>' + esc(pick(shop, ['name', 'title']) || '') + demoBadge(shop) + '</h4>' +
      '<p>' + esc(pick(shop, ['description', 'body', 'address', 'city']) || '') + '</p>' +
      (isDemo(shop) ? '<p>' + esc(t('demoNote')) + '</p>' : '') +
      '<button type="button" class="exp-btn exp-btn-small" data-exp-shop-toggle>' +
        esc(t('shopOpen')) + '</button>' +
      '<div data-exp-shop-body ' + (isOpen ? '' : 'hidden') + '></div>';
    card.querySelector('[data-exp-shop-toggle]').addEventListener('click', function () {
      state.openShopId = isOpen ? null : shop.id;
      renderPanel();
    });
    if (isOpen) {
      var body = card.querySelector('[data-exp-shop-body]');
      if (products.length) {
        products.forEach(function (product) { body.appendChild(productRow(shop, product)); });
      } else {
        body.insertAdjacentHTML('beforeend', '<p>' + esc(t('shopNoProducts')) + '</p>');
      }
      var custom = document.createElement('form');
      custom.className = 'exp-row';
      custom.style.marginTop = '10px';
      custom.innerHTML =
        '<label class="exp-field" style="flex:1">' + esc(t('shopCustomName')) +
          '<input name="item" maxlength="100" required></label>' +
        '<button type="submit" class="exp-btn exp-btn-ghost">' + esc(t('shopAdd')) + '</button>';
      custom.addEventListener('submit', function (e) {
        e.preventDefault();
        var name = String(new FormData(custom).get('item') || '').trim();
        if (!name) return;
        addToCart(shop, { id: 'custom:' + name, name: name, price_cents: 0 });
        renderPanel();
      });
      // الطلبات بالمنتجات المسجلة فقط حتى تُحسب الأسعار من قاعدة البيانات بأمان.
    }
    return card;
  }
  function productRow(shop, product) {
    var row = document.createElement('div');
    row.className = 'exp-product';
    var key = String(shop.id) + ':' + String(product.id !== undefined ? product.id : product.name);
    var qty = state.cart[key] ? state.cart[key].qty : 0;
    row.innerHTML =
      '<div class="exp-product-info"><b>' + esc(pick(product, ['name', 'title']) || '') + demoBadge(product) + '</b>' +
      '<span>' + esc(pick(product, ['description', 'unit']) || '') +
      (priceOf(product) ? ' · ' + esc(priceOf(product)) : '') + '</span></div>' +
      '<span class="exp-qty"><button type="button" data-exp-dec aria-label="−">−</button>' +
      '<output>' + qty + '</output>' +
      '<button type="button" data-exp-inc aria-label="+">+</button></span>';
    row.querySelector('[data-exp-inc]').addEventListener('click', function () {
      addToCart(shop, product); renderPanel();
    });
    row.querySelector('[data-exp-dec]').addEventListener('click', function () {
      if (state.cart[key]) {
        state.cart[key].qty = Math.max(0, state.cart[key].qty - 1);
        if (!state.cart[key].qty) delete state.cart[key];
      }
      renderPanel();
    });
    return row;
  }
  function addToCart(shop, product) {
    // One shop per order: switching shops starts a fresh cart.
    if (state.cartShop && String(state.cartShop.id) !== String(shop.id)) state.cart = {};
    state.cartShop = shop;
    var key = String(shop.id) + ':' + String(product.id !== undefined ? product.id : product.name);
    var priceCents = product.price_cents !== undefined && product.price_cents !== null
      ? Math.round(num(product.price_cents))
      : Math.round(num(product.price) * 100);
    if (!state.cart[key]) {
      state.cart[key] = {
        product_id: product.id !== undefined && String(product.id).indexOf('custom:') !== 0 ? product.id : undefined,
        name: pick(product, ['name', 'title']) || '', price_cents: priceCents, qty: 0
      };
    }
    state.cart[key].qty += 1;
  }
  function cartCard() {
    var wrap = document.createElement('div');
    // طلب المحل فعل راكب: السائق ما يشوفش سلة ولا نموذج طلب.
    if (me() && me().role !== 'rider') return wrap;
    var items = cartItems();
    if (!items.length) return wrap;
    var total = cartTotalCents(items);
    var card = document.createElement('div');
    card.className = 'exp-cart-bar';
    card.innerHTML = '<h4 style="margin:0 0 8px">' + esc(t('cart')) +
      (state.cartShop ? ' — ' + esc(pick(state.cartShop, ['name', 'title']) || '') : '') + '</h4>' +
      items.map(function (it) {
        return '<div class="exp-row-between"><span>' + esc(it.name) + ' × ' + it.qty + '</span>' +
          '<b>' + (it.price_cents ? esc(money(it.price_cents * it.qty)) : '—') + '</b></div>';
      }).join('') +
      '<div class="exp-row-between" style="margin-top:8px"><span>' + esc(t('cartTotal')) + '</span>' +
      '<b>' + esc(money(total)) + '</b></div>' +
      '<form class="exp-form" data-exp-checkout style="margin-top:12px">' +
        field('address', t('checkoutAddress'), 'text', '', 'required maxlength="200"') +
        '<div class="exp-form-2">' +
          field('phone', t('checkoutPhone'), 'tel', me().phone || '', 'required maxlength="20"') +
          field('notes', t('checkoutNotes'), 'text', '', 'maxlength="300"') +
        '</div>' +
        '<label class="exp-field">' + esc(t('paymentMethod')) +
          '<select name="payment_method"><option value="cash">' + esc(t('payCash')) +
          '</option><option value="wallet">' + esc(t('payWallet')) + '</option></select></label>' +
        '<button type="submit" class="exp-btn exp-btn-full">' + esc(t('checkoutSend')) + '</button>' +
      '</form>';
    wrap.appendChild(card);
    requireLogin(card); if (true) { // submit stays bound: unauthenticated submit gets a friendly API error, never a page reload
      submitForm(card.querySelector('[data-exp-checkout]'), function (fd) {
        if (!window.confirm(t('confirmShop'))) return Promise.reject(new Error('cancelled'));
        return api(API + '/shop-orders', { method: 'POST', body: {
          shop_id: state.cartShop && state.cartShop.id,
          items: items.map(function (it) {
            return { product_id: it.product_id, name: it.name, qty: it.qty,
              quantity: it.qty, price_cents: it.price_cents };
          }),
          address: fd.get('address'), delivery_address: fd.get('address'),
          phone: fd.get('phone'), note: fd.get('notes') || undefined, payment_method: fd.get('payment_method') || 'cash',
          total_cents: total
        } }).then(function (res) {
          state.cart = {}; state.cartShop = null;
          toast(t('orderSent'));
          return res;
        });
      });
    }
    return wrap;
  }
  var ORDER_FLOW = ['pending', 'confirmed', 'preparing', 'on_the_way', 'delivered'];
  function orderStatusKey(status) {
    var s = String(status || '').toLowerCase();
    if (/cancel/.test(s)) return 'stCancelled';
    if (/receiv/.test(s)) return 'stReceived';
    if (/deliver|done|complete/.test(s)) return 'stDelivered';
    if (/way|shipping|out/.test(s)) return 'stOnWay';
    if (/prepar/.test(s)) return 'stPreparing';
    if (/confirm|accept/.test(s)) return 'stConfirmed';
    return 'stPending';
  }
  function orderFlowIndex(status) {
    var s = String(status || '').toLowerCase();
    if (/receiv|deliver|done|complete/.test(s)) return 4;
    if (/way|shipping|out/.test(s)) return 3;
    if (/prepar/.test(s)) return 2;
    if (/confirm|accept/.test(s)) return 1;
    return 0;
  }
  function myOrdersCard() {
    var wrap = document.createElement('div');
    var orders = arrOf(state.my || {}, ['orders', 'shop_orders', 'my_orders']);
    wrap.innerHTML = '<h4 style="margin:14px 0 10px">' + esc(t('myOrders')) + '</h4>';
    if (!orders.length) {
      wrap.insertAdjacentHTML('beforeend', '<p class="exp-empty">' + esc(t('ordersNone')) + '</p>');
      return wrap;
    }
    orders.forEach(function (order) {
      var card = document.createElement('article');
      card.className = 'exp-card';
      var cancelled = /cancel/.test(String(order.status || '').toLowerCase());
      var idx = orderFlowIndex(order.status);
      var steps = cancelled ? '' : '<div class="exp-steps">' + ORDER_FLOW.map(function (s, i) {
        var cls = i < idx ? 'done' : (i === idx ? 'now' : '');
        return '<span class="exp-step ' + cls + '">' + esc(t(orderStatusKey(s))) + '</span>';
      }).join('') + '</div>';
      var items = arrOf(order, ['items', 'order_items']);
      card.innerHTML =
        '<div class="exp-row-between"><b>#' + esc(order.id) + demoBadge(order) + '</b>' +
        '<span class="exp-badge ' + (cancelled ? 'exp-badge-warn' : 'exp-badge-ok') + '">' +
          esc(t(orderStatusKey(order.status))) + '</span></div>' +
        (items.length ? '<p>' + items.map(function (it) {
            return esc(pick(it, ['name', 'title']) || '') + ' × ' + esc(it.qty || it.quantity || 1);
          }).join('، ') + '</p>' : '') +
        (priceOf(order) || order.total_cents !== undefined
          ? '<p>' + esc(t('cartTotal')) + ': <span class="exp-strong">' +
            esc(order.total_cents !== undefined ? money(order.total_cents) : priceOf(order)) + '</span></p>' : '') +
        steps +
        '<div class="exp-row" style="margin-top:10px"></div>';
      var actions = card.querySelector('.exp-row');
      function transition(action, labelKey, ghost) {
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'exp-btn exp-btn-small' + (ghost ? ' exp-btn-ghost' : '');
        btn.textContent = t(labelKey);
        btn.addEventListener('click', function () {
          btn.disabled = true;
          api(API + '/shop-orders/' + encodeURIComponent(order.id) + '/' + action,
            { method: 'POST', body: {} })
            .then(function () { toast(t('done')); refresh(); })
            .catch(function (err) { btn.disabled = false; toast(friendlyError(err)); });
        });
        actions.appendChild(btn);
      }
      if (!cancelled && idx <= 1) transition('cancel', 'orderCancel', true);
      // تأكيد التسليم للسواق المسند من قسم طلبات التوصيل، والعميل يتابع الحالة هنا.
      wrap.appendChild(card);
    });
    return wrap;
  }


  function shopOpsCard() {
    var wrap = document.createElement('div');
    var incoming = arrOf(state.my || {}, ['incoming_orders']);
    var available = arrOf(state.my || {}, ['available_orders']);
    var mine = arrOf(state.my || {}, ['orders']);
    var assigned = mine.concat(incoming).filter(function (o) {
      return o && o.driver_id && String(o.driver_id) === String(me().id) &&
        ['accepted_driver','picked_up'].indexOf(o.status) >= 0;
    });
    if (!incoming.length && !available.length && !assigned.length) return wrap;
    wrap.innerHTML = '<h4 style="margin:14px 0 10px">' + esc(t('shopOps')) + '</h4>';
    function addOrder(order, actions) {
      var card = document.createElement('article'); card.className = 'exp-card';
      card.innerHTML = '<div class="exp-row-between"><b>#' + esc(order.id) + '</b>' +
        '<span class="exp-badge">' + esc(order.status || '') + '</span></div>' +
        '<p>' + esc(order.address_label || order.address || '') + '</p>' +
        '<p>' + esc(t('cartTotal')) + ': <b>' + esc(money(order.total_cents || 0)) + '</b></p>' +
        '<div class="exp-row"></div>';
      var row = card.querySelector('.exp-row');
      actions.forEach(function (a) {
        var btn = document.createElement('button'); btn.type='button';
        btn.className='exp-btn exp-btn-small'; btn.textContent=t(a[1]);
        btn.addEventListener('click', function(){ btn.disabled=true;
          api(API+'/shop-orders/'+encodeURIComponent(order.id)+'/'+a[0],{method:'POST',body:{}})
            .then(function(){toast(t('done'));refresh();})
            .catch(function(e){btn.disabled=false;toast(friendlyError(e));});
        }); row.appendChild(btn);
      });
      wrap.appendChild(card);
    }
    incoming.forEach(function(o){
      if(o.status==='pending_shop') addOrder(o,[['shop-accept','shopAccept'],['shop-reject','shopReject']]);
      else if(o.status==='accepted_shop') addOrder(o,[['request-driver','requestDriver']]);
    });
    available.forEach(function(o){ addOrder(o,[['driver-accept','driverAccept']]); });
    assigned.forEach(function(o){
      if(o.status==='accepted_driver') addOrder(o,[['picked-up','pickedUp'],['driver-withdraw','driverWithdraw']]);
      else if(o.status==='picked_up') addOrder(o,[['delivered','delivered']]);
    });
    return wrap;
  }

  /* ----------------------------- recurring ---------------------------- */
  function kindLabel(kind) {
    var k = String(kind || '').toLowerCase();
    if (/airport|مطار/.test(k)) return t('recAirport');
    if (/univers|جامعة/.test(k)) return t('recUniversity');
    if (/school|مدرسة/.test(k)) return t('recSchool');
    return t('recOther');
  }
  function daysLabel(days) {
    if (!Array.isArray(days) || !days.length) return '';
    return days.map(function (d) {
      var n = typeof d === 'number' ? d : ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']
        .indexOf(String(d).slice(0, 3).toLowerCase());
      return n >= 0 && n <= 6 ? t('day' + n) : String(d);
    }).join('، ');
  }
  function renderRecurring(el) {
    sectionHead(el, 'recTitle', 'recLead');
    var formCard = document.createElement('details');
    formCard.className = 'exp-disclosure';
    formCard.innerHTML = '<summary>' + esc(t('newRecurring')) + '</summary><div class="exp-disclosure-body">' +
      '<form class="exp-form" data-exp-rec-form>' +
        '<label class="exp-field">' + esc(t('recKind')) +
          '<select name="kind">' +
            '<option value="airport">' + esc(t('recAirport')) + '</option>' +
            '<option value="university">' + esc(t('recUniversity')) + '</option>' +
            '<option value="school">' + esc(t('recSchool')) + '</option>' +
            '<option value="other">' + esc(t('recOther')) + '</option>' +
          '</select></label>' +
        '<div class="exp-form-2">' +
          field('pickup_label', t('recPickup'), 'text', '', 'required maxlength="160"') +
          field('dest_label', t('recDest'), 'text', '', 'required maxlength="160"') +
          field('time', t('recTime'), 'time', '08:00', 'required') +
          field('start_date', t('recStart'), 'date', '', '') +
          field('pickup_coords', t('recPickupCoords'), 'text', '', 'required placeholder="27.18,31.18"') +
          field('dest_coords', t('recDestCoords'), 'text', '', 'required placeholder="27.20,31.20"') +
        '</div><p>' + esc(t('recCoordsHint')) + '</p>' +
        '<div><span style="font-size:13px;font-weight:700">' + esc(t('recDays')) + '</span>' +
          '<div class="exp-chips" style="margin-top:8px" data-exp-days>' +
            [0, 1, 2, 3, 4, 5, 6].map(function (d) {
              var on = d >= 1 && d <= 5;
              return '<button type="button" class="exp-chip" data-exp-day="' + d + '"' +
                ' aria-pressed="' + on + '">' + esc(t('day' + d)) + '</button>';
            }).join('') +
          '</div></div>' +
        field('notes', t('recNotes'), 'text', '', 'maxlength="300"') +
        '<button type="submit" class="exp-btn">' + esc(t('recCreate')) + '</button>' +
      '</form></div>';
    el.appendChild(formCard);
    $all('[data-exp-day]', formCard).forEach(function (chip) {
      chip.addEventListener('click', function () {
        chip.setAttribute('aria-pressed', chip.getAttribute('aria-pressed') !== 'true');
      });
    });
    requireLogin(formCard); if (true) { // submit stays bound: unauthenticated submit gets a friendly API error, never a page reload
      submitForm(formCard.querySelector('[data-exp-rec-form]'), function (fd) {
        var days = $all('[data-exp-day][aria-pressed="true"]', formCard)
          .map(function (c) { return Number(c.getAttribute('data-exp-day')); });
        var pc = String(fd.get('pickup_coords') || '').split(',').map(Number);
        var dc = String(fd.get('dest_coords') || '').split(',').map(Number);
        return api(API + '/recurring', { method: 'POST', body: {
          pickup_lat: pc[0], pickup_lng: pc[1], dest_lat: dc[0], dest_lng: dc[1],
          kind: fd.get('kind'), type: fd.get('kind'),
          pickup_label: fd.get('pickup_label'), dest_label: fd.get('dest_label'),
          destination_label: fd.get('dest_label'),
          time: fd.get('time'), time_of_day: fd.get('time'),
          days: days, days_of_week: days, weekdays: days,
          start_date: fd.get('start_date') || undefined,
          notes: fd.get('notes') || undefined
        } });
      });
    }

    var mine = arrOf(state.my || {}, ['recurring', 'recurring_rides', 'my_recurring']);
    var host = document.createElement('div');
    host.innerHTML = '<h4 style="margin:6px 0 10px">' + esc(t('recMine')) + '</h4>';
    if (!mine.length) {
      host.insertAdjacentHTML('beforeend', '<p class="exp-empty">' + esc(t('recNone')) + '</p>');
    }
    mine.forEach(function (rec) {
      var active = rec.is_active !== false && rec.active !== false &&
        !/paus|inactiv|stopped/.test(String(rec.status || '').toLowerCase());
      var card = document.createElement('article');
      card.className = 'exp-card';
      card.innerHTML =
        '<div class="exp-row-between"><b>' + esc(kindLabel(pick(rec, ['kind', 'type']))) + demoBadge(rec) + '</b>' +
        '<span class="exp-badge ' + (active ? 'exp-badge-ok' : 'exp-badge-warn') + '">' +
          esc(active ? t('recActive') : t('recPaused')) + '</span></div>' +
        '<p>' + esc(pick(rec, ['pickup_label', 'pickup']) || '') + ' ← ' +
          esc(pick(rec, ['dest_label', 'destination_label', 'dest']) || '') + '</p>' +
        '<p>' + esc(pick(rec, ['time', 'time_of_day']) || '') +
          (daysLabel(pick(rec, ['days', 'days_of_week', 'weekdays']))
            ? ' · ' + esc(daysLabel(pick(rec, ['days', 'days_of_week', 'weekdays']))) : '') + '</p>' +
        '<div class="exp-row"></div>';
      var actions = card.querySelector('.exp-row');
      function actionBtn(labelKey, ghost, fn) {
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'exp-btn exp-btn-small' + (ghost ? ' exp-btn-ghost' : '');
        btn.textContent = t(labelKey);
        btn.addEventListener('click', function () {
          btn.disabled = true;
          Promise.resolve().then(fn)
            .then(function () { toast(t('done')); refresh(); })
            .catch(function (err) { btn.disabled = false; toast(friendlyError(err)); });
        });
        actions.appendChild(btn);
      }
      actionBtn('recMaterialize', false, function () {
        return api(API + '/recurring/' + encodeURIComponent(rec.id) + '/materialize',
          { method: 'POST', body: {} });
      });
      actionBtn(active ? 'recPause' : 'recResume', true, function () {
        return api(API + '/recurring/' + encodeURIComponent(rec.id),
          { method: 'PATCH', body: { is_active: !active, active: !active } });
      });
      actionBtn('recDelete', true, function () {
        return api(API + '/recurring/' + encodeURIComponent(rec.id), { method: 'DELETE' });
      });
      host.appendChild(card);
    });
    el.appendChild(host);
  }

  /* ------------------------------ rentals ----------------------------- */
  function rentalCard(rental, mine) {
    var card = document.createElement('article');
    card.className = 'exp-card';
    var offers = arrOf(rental, ['offers', 'rental_offers']);
    var status = String(rental.status || '').toLowerCase();
    var closed = /cancel|complete|done|finished/.test(status);
    var accepted = pick(rental, ['accepted_offer_id', 'offer_id']);
    card.innerHTML =
      '<div class="exp-row-between"><b>#' + esc(rental.id) + demoBadge(rental) + '</b>' +
      '<span class="exp-badge">' + esc(t('rentStatus')) + ': ' + esc(rental.status || '—') + '</span></div>' +
      '<p>' + esc(pick(rental, ['pickup_label', 'pickup', 'location']) || '') +
        (pick(rental, ['dest_label', 'destination', 'route'])
          ? ' ← ' + esc(pick(rental, ['dest_label', 'destination', 'route'])) : '') + '</p>' +
      '<p>' + esc(pick(rental, ['starts_at', 'date', 'start_at']) || '') +
        (pick(rental, ['hours', 'duration_hours'])
          ? ' · ' + esc(pick(rental, ['hours', 'duration_hours'])) + ' ' + esc(t('rentHoursUnit')) : '') +
        (pick(rental, ['car_type', 'vehicle_type'])
          ? ' · ' + esc(pick(rental, ['car_type', 'vehicle_type'])) : '') +
        (priceOf(rental) ? ' · ' + esc(priceOf(rental)) : '') + '</p>' +
      (pick(rental, ['notes', 'details']) ? '<p>' + esc(pick(rental, ['notes', 'details'])) + '</p>' : '') +
      (accepted ? '<p><span class="exp-badge exp-badge-ok">' + esc(t('rentAccepted')) + '</span></p>' : '') +
      '<div data-exp-rental-offers></div><div class="exp-row" data-exp-rental-actions></div>';

    var offersHost = card.querySelector('[data-exp-rental-offers]');
    if (offers.length) {
      offersHost.innerHTML = '<h4 style="margin:8px 0">' + esc(t('rentOffers')) + '</h4>' +
        offers.map(function (offer) {
          var isAccepted = accepted && String(accepted) === String(offer.id);
          return '<div class="exp-rank"><span style="flex:1">' +
            esc(pick(offer, ['driver_name', 'name']) || '') +
            (pick(offer, ['message', 'note']) ? ' — ' + esc(pick(offer, ['message', 'note'])) : '') +
            demoBadge(offer) + '</span><b>' + esc(priceOf(offer)) + '</b>' +
            (mine && !closed && !accepted
              ? ' <button type="button" class="exp-btn exp-btn-small" data-exp-accept="' +
                esc(offer.id) + '">' + esc(t('rentAccept')) + '</button>' : '') +
            (isAccepted ? ' <span class="exp-badge exp-badge-ok">✓</span>' : '') +
            '</div>';
        }).join('');
      $all('[data-exp-accept]', offersHost).forEach(function (btn) {
        btn.addEventListener('click', function () {
          if (!window.confirm(t('confirmRental'))) return;
          btn.disabled = true;
          api(API + '/rentals/' + encodeURIComponent(rental.id) + '/offers/' +
            encodeURIComponent(btn.getAttribute('data-exp-accept')) + '/accept',
            { method: 'POST', body: {} })
            .then(function () { toast(t('done')); refresh(); })
            .catch(function (err) { btn.disabled = false; toast(friendlyError(err)); });
        });
      });
    }

    var actions = card.querySelector('[data-exp-rental-actions]');
    if (!mine && !closed) {
      var form = document.createElement('form');
      form.className = 'exp-form';
      form.style.width = '100%';
      form.innerHTML = '<div class="exp-form-2">' +
          field('price', t('rentOfferPrice'), 'number', '', 'required min="1" step="1"') +
          field('message', t('rentOfferMsg'), 'text', '', 'maxlength="200"') +
        '</div><button type="submit" class="exp-btn exp-btn-small">' + esc(t('rentOfferSend')) + '</button>';
      actions.appendChild(form);
      requireLogin(form); if (true) { // submit stays bound: unauthenticated submit gets a friendly API error, never a page reload
        submitForm(form, function (fd) {
          var price = num(fd.get('price'));
          return api(API + '/rentals/' + encodeURIComponent(rental.id) + '/offers',
            { method: 'POST', body: {
              price: price, price_cents: Math.round(price * 100),
              message: fd.get('message') || undefined
            } });
        });
      }
    }
    if (mine && !closed) {
      [['cancel', 'rentCancelReq'], ['complete', 'rentComplete']].forEach(function (pair) {
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'exp-btn exp-btn-small exp-btn-ghost';
        btn.textContent = t(pair[1]);
        btn.addEventListener('click', function () {
          if (!window.confirm(t('confirmRental'))) return;
          btn.disabled = true;
          api(API + '/rentals/' + encodeURIComponent(rental.id) + '/' + pair[0],
            { method: 'POST', body: {} })
            .then(function () { toast(t('done')); refresh(); })
            .catch(function (err) { btn.disabled = false; toast(friendlyError(err)); });
        });
        actions.appendChild(btn);
      });
    }
    return card;
  }
  function renderRentals(el) {
    sectionHead(el, 'rentTitle', 'rentLead');
    statusBox(el);
    var formCard = document.createElement('details');
    formCard.className = 'exp-disclosure';
    formCard.innerHTML = '<summary>' + esc(t('newRental')) + '</summary><div class="exp-disclosure-body">' +
      '<form class="exp-form" data-exp-rent-form>' +
        '<div class="exp-form-2">' +
          field('city', t('rentCity'), 'text', '', 'required maxlength="60"') +
          field('pickup_label', t('rentPickup'), 'text', '', 'required maxlength="160"') +
          field('dest_label', t('rentDest'), 'text', '', 'maxlength="160"') +
          field('starts_at', t('rentDate'), 'datetime-local', '', 'required') +
          field('hours', t('rentHours'), 'number', '3', 'required min="1" max="72" step="1"') +
          field('car_type', t('rentCar'), 'text', '', 'maxlength="80"') +
          field('budget', t('rentBudget'), 'number', '', 'required min="1" step="1"') +
        '</div>' +
        field('notes', t('rentNotes'), 'text', '', 'maxlength="300"') +
        '<label class="exp-field">' + esc(t('paymentMethod')) +
          '<select name="payment_method"><option value="cash">' + esc(t('payCash')) + '</option><option value="wallet">' + esc(t('payWallet')) + '</option></select></label>' +
        '<button type="submit" class="exp-btn">' + esc(t('rentCreate')) + '</button>' +
      '</form></div>';
    if (!me() || me().role === 'rider') el.appendChild(formCard);
    requireLogin(formCard); if (true) { // submit stays bound: unauthenticated submit gets a friendly API error, never a page reload
      submitForm(formCard.querySelector('[data-exp-rent-form]'), function (fd) {
        var budget = fd.get('budget') ? num(fd.get('budget')) : undefined;
        return api(API + '/rentals', { method: 'POST', body: {
          pickup_label: fd.get('pickup_label'),
          dest_label: fd.get('dest_label') || undefined,
          starts_at: fd.get('starts_at'), date: fd.get('starts_at'),
          hours: num(fd.get('hours')), duration_hours: num(fd.get('hours')),
          car_type: fd.get('car_type') || undefined,
          city: fd.get('city'), offer_cents: Math.round((budget || 0) * 100), payment_method: fd.get('payment_method') || 'cash',
          notes: fd.get('notes') || undefined
        } });
      });
    }
    var myRentals = arrOf(state.my || {}, ['rentals', 'my_rentals', 'rental_requests']);
    var myOffers = arrOf(state.my || {}, ['offers', 'rental_offers', 'my_offers']);
    var mineHost = document.createElement('div');
    mineHost.innerHTML = '<h4 style="margin:6px 0 10px">' + esc(t('rentMine')) + '</h4>';
    if (!myRentals.length && !myOffers.length) {
      mineHost.insertAdjacentHTML('beforeend', '<p class="exp-empty">' + esc(t('rentNone')) + '</p>');
    }
    myRentals.forEach(function (r) { mineHost.appendChild(rentalCard(r, true)); });
    if (myOffers.length) {
      mineHost.insertAdjacentHTML('beforeend',
        '<h4 style="margin:10px 0">' + esc(t('rentOffers')) + '</h4>' +
        myOffers.map(function (offer) {
          return '<article class="exp-card"><div class="exp-row-between"><span>#' +
            esc(pick(offer, ['rental_id', 'request_id']) || offer.id) + demoBadge(offer) + '</span>' +
            '<b>' + esc(priceOf(offer)) + '</b>' +
            '<span class="exp-badge">' + esc(offer.status || '—') + '</span></div></article>';
        }).join(''));
    }
    el.appendChild(mineHost);

    var open = arrOf(state.my || {}, ['open_rentals']);
    var myIds = {};
    myRentals.forEach(function (r) { myIds[String(r.id)] = true; });
    open = open.filter(function (r) { return !myIds[String(r.id)]; });
    if (open.length && me() && me().role === 'driver') {
      var openHost = document.createElement('div');
      openHost.setAttribute('data-exp-anchor', 'open-rentals'); openHost.innerHTML = '<h4 style="margin:6px 0 10px">' + esc(t('rentOpen')) + '</h4>';
      open.forEach(function (r) { openHost.appendChild(rentalCard(r, false)); });
      el.appendChild(openHost);
    }
  }

  /* ------------------------------ settings ----------------------------- */
  function segmented(labelKey, options, current, onPick) {
    var wrap = document.createElement('div');
    wrap.className = 'exp-card';
    wrap.innerHTML = '<div class="exp-row-between"><b>' + esc(t(labelKey)) + '</b>' +
      '<span class="exp-segmented" role="group" aria-label="' + esc(t(labelKey)) + '">' +
      options.map(function (o) {
        return '<button type="button" data-exp-set="' + esc(o[0]) + '"' +
          ' aria-pressed="' + (current === o[0]) + '">' + esc(o[1]) + '</button>';
      }).join('') + '</span></div>';
    $all('[data-exp-set]', wrap).forEach(function (btn) {
      btn.addEventListener('click', function () { onPick(btn.getAttribute('data-exp-set')); });
    });
    return wrap;
  }

  function adminCard() {
    var wrap=document.createElement('div');
    if(!me() || me().role!=='admin') return wrap;
    wrap.innerHTML='<h4 style="margin:16px 0 10px">'+esc(t('adminTitle'))+'</h4>';
    function form(title, fields, submit){
      var card=document.createElement('div');card.className='exp-card';
      card.innerHTML='<h4>'+esc(title)+'</h4><form class="exp-form">'+fields+
        '<button type="submit" class="exp-btn">'+esc(t('save'))+'</button></form>';
      submitForm(card.querySelector('form'),submit);wrap.appendChild(card);
    }
    form(t('adminWelcome'),
      field('title','Title','text','','required maxlength="120"')+
      '<label class="exp-field">Audience<select name="audience"><option value="rider">rider</option><option value="driver">driver</option></select></label>'+
      field('discount','Discount EGP','number','20','min="0" step="1"')+
      field('bonus','Bonus EGP','number','0','min="0" step="1"')+
      field('code','Code','text','','maxlength="40"'),
      function(fd){return api(API+'/admin/welcome-offers',{method:'POST',body:{title:fd.get('title'),audience:fd.get('audience'),discount_cents:Math.round(num(fd.get('discount'))*100),bonus_cents:Math.round(num(fd.get('bonus'))*100),code:fd.get('code')||undefined,is_active:true}});});
    form(t('adminContest'),
      field('title','Title','text','','required maxlength="120"')+
      field('prize','Prize EGP','number','100','required min="1" step="1"'),
      function(fd){return api(API+'/admin/contests',{method:'POST',body:{title:fd.get('title'),prize_cents:Math.round(num(fd.get('prize'))*100),metric:'referrals',is_active:true}});});
    form(t('adminAward'),
      field('contest_id','Contest ID','number','','required min="1" step="1"')+
      field('user_id','Winner user ID','number','','required min="1" step="1"'),
      function(fd){return api(API+'/admin/contests/'+encodeURIComponent(fd.get('contest_id'))+'/award',{method:'POST',body:{user_id:num(fd.get('user_id'))}});});
    form(t('adminShop'),
      field('name','Name','text','','required maxlength="120"')+
      '<label class="exp-field">Category<select name="category"><option value="food">food</option><option value="pharmacy">pharmacy</option><option value="grocery">grocery</option></select></label>'+
      field('city','City','text','','maxlength="60"')+
      field('owner','Owner user ID','number','','min="1" step="1"')+
      field('fee','Delivery fee EGP','number','15','min="0" step="1"')+
      '<label class="exp-field">Demo<select name="is_demo"><option value="false">real</option><option value="true">demo</option></select></label>',
      function(fd){return api(API+'/admin/shops',{method:'POST',body:{name:fd.get('name'),category:fd.get('category'),city:fd.get('city')||undefined,owner_user_id:fd.get('owner')?num(fd.get('owner')):undefined,delivery_fee_cents:Math.round(num(fd.get('fee'))*100),is_demo:fd.get('is_demo')==='true',is_active:true,is_approved:true}});});
    form(t('adminProduct'),
      field('shop_id','Shop ID','number','','required min="1" step="1"')+
      field('name','Name','text','','required maxlength="120"')+
      field('price','Price EGP','number','','required min="1" step="1"'),
      function(fd){return api(API+'/admin/shops/'+encodeURIComponent(fd.get('shop_id'))+'/products',{method:'POST',body:{name:fd.get('name'),price_cents:Math.round(num(fd.get('price'))*100),is_active:true}});});
    var adsCard=document.createElement('div');adsCard.className='exp-card';
    adsCard.innerHTML='<h4>'+esc(t('adminAds'))+'</h4><p>'+esc(t('loading'))+'</p>';wrap.appendChild(adsCard);
    api(API+'/admin/ads?status=pending').then(function(d){
      var ads=unwrap(d).ads||[];
      adsCard.innerHTML='<h4>'+esc(t('adminAds'))+'</h4>'+(ads.length?'':'<p>'+esc(t('empty'))+'</p>');
      ads.forEach(function(ad){
        var row=document.createElement('div');row.className='exp-row-between';
        row.innerHTML='<span>#'+esc(ad.id)+' '+esc(ad.title||'')+'</span>';
        ['approve','reject'].forEach(function(action){
          var b=document.createElement('button');b.type='button';b.className='exp-btn exp-btn-small';b.textContent=action;
          b.addEventListener('click',function(){b.disabled=true;api(API+'/admin/ads/'+ad.id+'/'+action,{method:'POST',body:{}}).then(function(){toast(t('done'));refresh();}).catch(function(e){b.disabled=false;toast(friendlyError(e));});});
          row.appendChild(b);
        });adsCard.appendChild(row);
      });
    }).catch(function(){adsCard.innerHTML='<h4>'+esc(t('adminAds'))+'</h4><p>'+esc(t('loadError'))+'</p>';});
    return wrap;
  }
  function renderSettings(el) {
    if (state.settingsView === 'admin' && me() && me().role === 'admin') {
      sectionHead(el, 'adminTools', 'adminToolsSub');
      el.appendChild(adminCard());
      return;
    }
    sectionHead(el, 'displayPrefs', 'displayPrefsSub');
    el.appendChild(segmented('setLang', [['ar', 'العربية'], ['en', 'English']], settings.lang,
      function (v) { settings.lang = v; applySettings(true); }));
    el.appendChild(segmented('setTheme', [['light', t('setLight')], ['dark', t('setDark')]], settings.theme,
      function (v) { settings.theme = v; applySettings(true); }));
    el.appendChild(segmented('setFont', [['normal', t('setNormal')], ['large', t('setLarge')]], settings.font,
      function (v) { settings.font = v; applySettings(true); }));
    var note = document.createElement('p');
    note.className = 'exp-note';
    note.textContent = t('setNote');
    el.appendChild(note);
  }

  /* --------------------------- promo spaces ---------------------------- */
  function dismissed(id) {
    var map = loadJson(DISMISS_KEY, {});
    return map[id] && (Date.now() - map[id] < 7 * 24 * 3600 * 1000);
  }
  function dismiss(id) {
    var map = loadJson(DISMISS_KEY, {});
    map[id] = Date.now();
    saveJson(DISMISS_KEY, map);
  }
  function renderPromoInto(host, placement) {
    if (!host) return;
    var id = 'promo-' + placement;
    host.innerHTML = '';
    if (dismissed(id)) { host.hidden = true; return; }
    host.hidden = false;
    var driver = placement === 'panel';
    var card = document.createElement('div');
    card.className = 'exp-promo';
    card.innerHTML =
      '<button type="button" class="exp-dismiss" aria-label="' + esc(t('close')) + '">✕</button>' +
      '<h4>' + esc(t(driver ? 'promoDriverT' : 'promoShopsT')) + '</h4>' +
      '<p>' + esc(t(driver ? 'promoDriverB' : 'promoShopsB')) + '</p>' +
      '<button type="button" class="exp-btn exp-btn-small">' + esc(t('discover')) + '</button>';
    card.querySelector('.exp-dismiss').addEventListener('click', function () {
      dismiss(id); host.hidden = true; host.innerHTML = '';
    });
    card.querySelector('.exp-btn').addEventListener('click', function () {
      openPanel(driver ? 'driver' : 'shops');
    });
    host.appendChild(card);
  }
  function renderPromoSlots() {
    // Explicit slots the coordinator may add, plus one gentle landing card.
    $all('[data-expansion-slot]').forEach(function (host) {
      if (host.closest('#expansionRoot .exp-body')) return; // panel renders its own
      renderPromoInto(host, host.getAttribute('data-expansion-slot') || 'slot');
    });
  }

  /* --------------------- smooth car motion + ETA ----------------------- */
  function markerLatLng(marker) {
    try {
      if (marker && typeof marker.getLatLng === 'function') {
        var ll = marker.getLatLng();
        if (ll) return [ll.lat, ll.lng];
      }
      if (marker && Array.isArray(marker.latlng)) return marker.latlng;
    } catch (_) { /* unknown marker shape: ignore */ }
    return null;
  }
  /* Glide a Leaflet-like marker to a new position instead of jumping.
     Only used when a real marker object is reachable; never guesses APIs. */
  function animateMarker(marker, to, durationMs) {
    var from = markerLatLng(marker);
    if (!from || !to || typeof marker.setLatLng !== 'function') return false;
    var reduced = false;
    try { reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (_) {}
    if (reduced || !window.requestAnimationFrame) {
      try { marker.setLatLng(to); } catch (_) { return false; }
      return true;
    }
    if (marker.__expAnim) cancelAnimationFrame(marker.__expAnim);
    var start = null, dur = durationMs || 900;
    function step(ts) {
      if (!start) start = ts;
      var t01 = clamp((ts - start) / dur, 0, 1);
      var eased = t01 * (2 - t01); // ease-out
      try { marker.setLatLng(interpolatePoint(from, to, eased)); } catch (_) { return; }
      if (t01 < 1) marker.__expAnim = requestAnimationFrame(step);
      else marker.__expAnim = null;
    }
    marker.__expAnim = requestAnimationFrame(step);
    return true;
  }
  function findDriverMarker() {
    var candidates = [
      window.SikkaMap && window.SikkaMap.driverMarker,
      window.SikkaMap && window.SikkaMap.marker,
      window.driverMarker, window.sikkaDriverMarker
    ];
    for (var i = 0; i < candidates.length; i++) {
      if (candidates[i] && typeof candidates[i].setLatLng === 'function') return candidates[i];
    }
    return null;
  }
  function wrapMarker(marker) {
    if (!marker || marker.__expWrapped || typeof marker.setLatLng !== 'function') return;
    var original = marker.setLatLng.bind(marker);
    marker.__expWrapped = true;
    function smoothSetLatLng(latlng) {
      var to = Array.isArray(latlng) ? latlng
        : (latlng && latlng.lat !== undefined ? [latlng.lat, latlng.lng] : null);
      var from = markerLatLng(marker);
      // Small hops glide; big jumps (new ride / recenter) apply instantly.
      if (to && from && haversineKm(from, to) < 2) {
        marker.setLatLng = original;
        var ok = animateMarker(marker, to, 900);
        marker.setLatLng = smoothSetLatLng;
        if (ok) return marker;
      }
      return original(latlng);
    }
    marker.setLatLng = smoothSetLatLng;
  }
  function updateEtaLabel() {
    var mapEl = document.getElementById('map');
    if (!mapEl) return;
    var label = mapEl.parentElement && mapEl.parentElement.querySelector('.exp-eta');
    var marker = findDriverMarker();
    if (marker) wrapMarker(marker);
    var dest = null;
    try {
      if (window.SikkaRide && typeof window.SikkaRide.points === 'function') {
        dest = window.SikkaRide.points().dest;
      }
    } catch (_) { dest = null; }
    var from = markerLatLng(marker);
    var minutes = (from && dest) ? estimateEtaMinutes(from, dest) : null;
    if (minutes === null) { if (label) label.hidden = true; return; }
    if (!label) {
      label = document.createElement('div');
      label.className = 'exp-eta';
      label.setAttribute('aria-live', 'polite');
      var parent = mapEl.parentElement;
      if (getComputedStyle(parent).position === 'static') parent.style.position = 'relative';
      parent.appendChild(label);
    }
    label.hidden = false;
    label.textContent = t('etaApprox') + ' ' + minutes + ' ' + t('etaMin') +
      ' (' + t('etaNote') + ')';
  }

  /* -------------------------------- init ------------------------------- */
  function init() {
    ensureRoot();
    ensureFab();
    applySettings(false);
    watchStaticTranslation();
    renderPromoSlots();
    // Light-touch: keep ETA/marker smoothing in sync if the app exposes them.
    setInterval(updateEtaLabel, 3000);
    updateEtaLabel();
  }
  window.SikkaExpansion = {
    open: openPanel, close: closePanel, refresh: refresh,
    animateMarker: animateMarker,
    settings: function () { return Object.assign({}, settings); },
    setLanguage: function (lang) {
      settings.lang = lang === 'en' ? 'en' : 'ar';
      applySettings(true);
    }
  };
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
