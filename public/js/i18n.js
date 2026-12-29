export const DICT = {
  ar: {
    brand: 'مون كافيه', lang_toggle: 'English', open_now: 'مفتوح الآن', closed_now: 'مغلق الآن', setup_notice: 'نظام الطلبات قيد التجهيز. يمكنك تصفح القائمة الآن.',
    opens_at: 'نفتح {day} الساعة {time}', closes_in: 'نغلق بعد {time}', order_now: 'اطلب الآن', menu_title: 'القائمة', loading: 'جاري التحميل…', load_failed: 'تعذّر تحميل القائمة. تحقق من الاتصال ثم أعد المحاولة.', retry: 'إعادة المحاولة',
    price_soon: 'السعر قريباً', sold_out: 'غير متوفر حالياً', add_to_tray: 'أضف إلى الصينية', closed_label: 'مغلق', from: 'يبدأ من',
    choose_size: 'اختر الحجم', required: 'مطلوب', optional: 'اختياري', pick_one: 'اختر واحداً', pick_up_to: 'حتى {n}', extras: 'إضافات', notes_label: 'ملاحظات خاصة', notes_placeholder: 'مثال: بدون سكر',
    quantity: 'الكمية', add_for: 'أضف إلى الصينية · {total}', pick_required: 'يرجى اختيار: {group}', close: 'إغلاق', increase: 'زيادة', decrease: 'إنقاص',
    tray_title: 'صينيتك', tray_empty: 'الصينية فارغة. اختر مشروباً ليطير إليها.', tray_open: 'فتح الصينية', subtotal: 'المجموع', delivery_fee: 'رسوم التوصيل', total: 'الإجمالي', checkout: 'إتمام الطلب', remove: 'حذف', clear_tray: 'تفريغ الصينية', items_count: '{n} مشروب',
    checkout_title: 'بيانات الطلب', order_type: 'نوع الطلب', pickup: 'استلام', delivery: 'توصيل', full_name: 'الاسم الكامل', phone: 'رقم الهاتف', address: 'العنوان', address_hint: 'المنطقة، الشارع، المبنى', use_location: 'استخدم موقعي', location_set: 'تم تحديد موقعك', location_failed: 'تعذّر تحديد الموقع. اكتب العنوان بدقة.',
    notes: 'ملاحظات (اختياري)', place_order: 'أرسل الطلب عبر واتساب', sending: 'جاري الإرسال…', back: 'رجوع', min_order: 'الحد الأدنى للطلب {amount}', delivery_off: 'التوصيل غير متاح حالياً', pickup_off: 'الاستلام غير متاح حالياً',
    sent_title: 'طلبك جاهز للإرسال', sent_text: 'اضغط الزر لفتح واتساب وإرسال الرسالة إلى مون كافيه. الطلب لا يُعتبر مؤكداً حتى نرد عليك.', open_whatsapp: 'افتح واتساب', new_order: 'طلب جديد', order_code: 'رقم الطلب',
    err_closed: 'المقهى مغلق الآن ولا يمكن إرسال الطلب.', err_generic: 'حدث خطأ. حاول مرة أخرى.', err_network: 'لا يوجد اتصال بالإنترنت.', err_validation: 'يرجى مراجعة الحقول المعلّمة.', err_items: 'بعض المنتجات في الصينية لم تعد متاحة وتم تحديثها. راجع الصينية.',
    err_not_ready: 'الطلب غير متاح بعد.', err_ordering_disabled: 'الطلب عبر واتساب متوقف مؤقتاً.', err_required: 'هذا الحقل مطلوب', err_phone: 'رقم الهاتف غير صحيح', err_too_short: 'قصير جداً',
    loy_wallet_note: 'تظهر البطاقة في Google Wallet ويتحدّث رصيدها تلقائياً. قد يقترح عليك Google عرضها قرب المحل إذا فعّلت الإشعارات والموقع الدقيق في Wallet.', loy_wallet_error: 'تعذّر إنشاء البطاقة الآن، حاول مرة ثانية بعد قليل.', loy_view_only: 'هذه الصفحة مفتوحة من البطاقة للعرض فقط. لاستبدال المكافآت افتح رابط تتبع أحد طلباتك.', loy_wallet_adding: 'جاري تجهيز البطاقة…',
    loy_offers_title: 'عروض Moon Cafe', loy_offers_text: 'للاشتراك بعروض Moon Cafe على واتساب أرسل كلمة «اشتراك» من نفس رقمك إلى رقم المحل. نسجّل اشتراكك بعد وصول رسالتك، ويمكنك إيقاف العروض في أي وقت بإرسال كلمة «إيقاف». الطلب وحده لا يعني الاشتراك.', loy_offers_btn: 'أرسل «اشتراك» عبر واتساب', loy_offers_word: 'اشتراك',
    my_points: 'نقاطي', loy_title: 'نقاط الولاء', loy_balance: 'رصيدك', loy_points: 'نقطة', loy_rate: 'كل {amount} من المشتريات (بدون التوصيل) = {points} نقطة', loy_how: 'تُضاف النقاط تلقائياً بعد أن يصلك طلبك ويُسجَّل «تم التسليم». الطلبات الملغاة لا تعطي نقاطاً.',
    loy_rewards: 'المكافآت', loy_redeem: 'استبدال', loy_confirm: 'تأكيد الاستبدال', loy_cancel: 'إلغاء', loy_cost: '{n} نقطة', loy_need_more: 'ينقصك {n} نقطة', loy_history: 'سجل النقاط', loy_none: 'لا توجد حركات بعد. اطلب أول طلب لتبدأ بجمع النقاط!',
    loy_earn: 'نقاط من الطلب #{n}', loy_earn_plain: 'نقاط من طلب', loy_redeem_row: 'استبدال: {name}', loy_adjust: 'تعديل من المحل', loy_refund: 'إرجاع نقاط: {name}',
    loy_unverified: 'رقمك غير مؤكد بعد. لاستبدال المكافآت تواصل مع المحل عبر واتساب ليؤكدوا رقمك.', loy_verified: 'رقمك مؤكد ✓',
    loy_code_title: 'تم الاستبدال! أرِ هذا الرمز للمحل:', loy_my_redemptions: 'استبدالاتي', loy_status_pending: 'بانتظار التسليم', loy_status_fulfilled: 'تم التسليم', loy_status_cancelled: 'أُلغي وأُعيدت النقاط',
    loy_err_unverified: 'رقمك غير مؤكد بعد. تواصل مع المحل عبر واتساب لتأكيده ثم أعد المحاولة.', loy_err_insufficient: 'نقاطك لا تكفي لهذه المكافأة.', loy_err_generic: 'تعذّر تنفيذ الطلب، حاول مرة ثانية.', loy_err_disabled: 'برنامج الولاء غير متاح حالياً.',
    loy_need_order: 'لعرض نقاطك افتح رابط تتبع أحد طلباتك، أو الصق الرابط هنا:', loy_paste: 'الصق رابط التتبع هنا', loy_show: 'عرض نقاطي', loy_bad_link: 'الرابط غير صحيح.', loy_off: 'برنامج الولاء غير متاح حالياً.', loy_account: 'رقم الهاتف', loy_back: 'رجوع للقائمة',
    trk_help: 'تحتاج مساعدة؟', trk_whatsapp: 'تواصل معنا عبر واتساب', trk_call: 'اتصل بنا',
    order_word: 'طلب', order_date: 'التاريخ', order_time: 'الوقت', track_order: 'تتبّع طلبك', tracking_link: 'رابط التتبع', copy_link: 'نسخ الرابط', copied: 'تم النسخ',
    trk_title: 'تتبّع طلبك', trk_type: 'نوع الطلب', trk_status: 'الحالة الحالية', trk_items: 'تفاصيل الطلب', trk_last_update: 'آخر تحديث', trk_not_found: 'رابط التتبع غير صحيح.', trk_error: 'تعذّر تحميل حالة الطلب، سنحاول مرة ثانية تلقائياً.', trk_auto: 'تتحدث الصفحة تلقائياً.', trk_cancelled: 'تم إلغاء هذا الطلب. إذا عندك أي سؤال تواصل معنا.', trk_waiting: 'بانتظار',
    thanks_title: 'يعطيك العافية يا غالي!', thanks_text: 'نورتنا بمون كافيه. بتمنى تكون الطلبية عجبتك والقهوة عالمزاج. كيف كانت تجربتك؟', rate_label: 'قيّم تجربتك', rate_thanks: 'يسلمو! رأيك بيهمنا كتير.', rate_error: 'ما قدرنا نسجّل التقييم، جرّب مرة ثانية.', review_cta: 'قيّمنا على خرائط غوغل', star: 'نجمة',
    search_placeholder: 'ابحث عن مشروبك…', no_results: 'لا توجد نتائج مطابقة', your_order: 'طلبك', tray_empty_title: 'صينيتك فاضية حالياً', tray_empty_hint: 'اختر من المنيو وأضف منتجاتك لصينيتك', contact_whatsapp: 'تواصل معنا عبر واتساب', info: 'معلومات', cart_total: 'المجموع',
    contact: 'تواصل معنا', follow_us: 'تابعنا', address_label: 'العنوان', working_hours: 'ساعات العمل', closed_day: 'مغلق', promotions: 'عروض',
    days: { sun: 'الأحد', mon: 'الاثنين', tue: 'الثلاثاء', wed: 'الأربعاء', thu: 'الخميس', fri: 'الجمعة', sat: 'السبت' },
  },
  en: {
    brand: 'Moon Cafe', lang_toggle: 'العربية', open_now: 'Open now', closed_now: 'Closed now', setup_notice: 'Ordering is being set up. You can browse the menu for now.',
    opens_at: 'We open {day} at {time}', closes_in: 'Closing in {time}', order_now: 'Order now', menu_title: 'Menu', loading: 'Loading…', load_failed: 'The menu could not be loaded. Check your connection and try again.', retry: 'Try again',
    price_soon: 'Price coming soon', sold_out: 'Not available right now', add_to_tray: 'Add to tray', closed_label: 'Closed', from: 'From',
    choose_size: 'Choose a size', required: 'Required', optional: 'Optional', pick_one: 'Pick one', pick_up_to: 'Up to {n}', extras: 'Extras', notes_label: 'Special instructions', notes_placeholder: 'For example: no sugar',
    quantity: 'Quantity', add_for: 'Add to tray · {total}', pick_required: 'Please choose: {group}', close: 'Close', increase: 'Increase', decrease: 'Decrease',
    tray_title: 'Your tray', tray_empty: 'The tray is empty. Pick a drink and it will fly in.', tray_open: 'Open tray', subtotal: 'Subtotal', delivery_fee: 'Delivery fee', total: 'Total', checkout: 'Checkout', remove: 'Remove', clear_tray: 'Empty the tray', items_count: '{n} drinks',
    checkout_title: 'Order details', order_type: 'Order type', pickup: 'Pickup', delivery: 'Delivery', full_name: 'Full name', phone: 'Phone number', address: 'Address', address_hint: 'Area, street, building', use_location: 'Use my location', location_set: 'Your location is set', location_failed: 'Could not get your location. Please type your address.',
    notes: 'Notes (optional)', place_order: 'Send order on WhatsApp', sending: 'Sending…', back: 'Back', min_order: 'Minimum order is {amount}', delivery_off: 'Delivery is not available right now', pickup_off: 'Pickup is not available right now',
    sent_title: 'Your order is ready to send', sent_text: 'Tap the button to open WhatsApp and send the message to Moon Cafe. The order is not confirmed until we reply.', open_whatsapp: 'Open WhatsApp', new_order: 'New order', order_code: 'Order',
    err_closed: 'The cafe is closed right now, so the order cannot be sent.', err_generic: 'Something went wrong. Please try again.', err_network: 'No internet connection.', err_validation: 'Please check the highlighted fields.', err_items: 'Some items in your tray are no longer available and were updated. Please review the tray.',
    err_not_ready: 'Ordering is not available yet.', err_ordering_disabled: 'Ordering on WhatsApp is paused for now.', err_required: 'This field is required', err_phone: 'This phone number is not valid', err_too_short: 'Too short',
    loy_wallet_note: 'The card appears in Google Wallet and its balance updates by itself. Google may suggest it when you are near the cafe if notifications and precise location are enabled for Wallet.', loy_wallet_error: 'The card could not be created right now, please try again in a moment.', loy_view_only: 'This page was opened from your card, for viewing only. To redeem rewards open the tracking link of one of your orders.', loy_wallet_adding: 'Preparing your card…',
    loy_offers_title: 'Moon Cafe offers', loy_offers_text: 'To receive Moon Cafe offers on WhatsApp, send the word "Subscribe" from your own number to the cafe number. We record your subscription once your message arrives, and you can stop the offers at any time by sending "Stop". Placing an order alone does not subscribe you.', loy_offers_btn: 'Send "Subscribe" on WhatsApp', loy_offers_word: 'Subscribe',
    my_points: 'My points', loy_title: 'Loyalty points', loy_balance: 'Your balance', loy_points: 'points', loy_rate: 'Every {amount} of purchases (delivery not included) = {points} point(s)', loy_how: 'Points are added automatically once your order is marked Delivered. Cancelled orders do not earn points.',
    loy_rewards: 'Rewards', loy_redeem: 'Redeem', loy_confirm: 'Confirm', loy_cancel: 'Cancel', loy_cost: '{n} points', loy_need_more: '{n} more points needed', loy_history: 'Points history', loy_none: 'No activity yet. Place your first order to start collecting points!',
    loy_earn: 'Points from order #{n}', loy_earn_plain: 'Points from an order', loy_redeem_row: 'Redeemed: {name}', loy_adjust: 'Adjustment by the cafe', loy_refund: 'Points returned: {name}',
    loy_unverified: 'Your phone number is not confirmed yet. To redeem rewards, message the cafe on WhatsApp so they can confirm it.', loy_verified: 'Your number is confirmed ✓',
    loy_code_title: 'Redeemed! Show this code to the cafe:', loy_my_redemptions: 'My redemptions', loy_status_pending: 'Waiting to be handed over', loy_status_fulfilled: 'Handed over', loy_status_cancelled: 'Cancelled, points returned',
    loy_err_unverified: 'Your number is not confirmed yet. Message the cafe on WhatsApp to confirm it, then try again.', loy_err_insufficient: 'You do not have enough points for this reward.', loy_err_generic: 'Could not complete the request, please try again.', loy_err_disabled: 'The loyalty program is not available right now.',
    loy_need_order: 'To see your points open the tracking link of one of your orders, or paste the link here:', loy_paste: 'Paste your tracking link here', loy_show: 'Show my points', loy_bad_link: 'This link is not valid.', loy_off: 'The loyalty program is not available right now.', loy_account: 'Phone', loy_back: 'Back to the menu',
    trk_help: 'Need help?', trk_whatsapp: 'Chat with us on WhatsApp', trk_call: 'Call us',
    order_word: 'Order', order_date: 'Date', order_time: 'Time', track_order: 'Track your order', tracking_link: 'Tracking link', copy_link: 'Copy link', copied: 'Copied',
    trk_title: 'Track your order', trk_type: 'Order type', trk_status: 'Current status', trk_items: 'Order details', trk_last_update: 'Last update', trk_not_found: 'This tracking link is not valid.', trk_error: 'Could not load the order status, trying again automatically.', trk_auto: 'This page updates by itself.', trk_cancelled: 'This order was cancelled. Contact us if you have any question.', trk_waiting: 'Waiting',
    thanks_title: 'Thank you!', thanks_text: 'We hope you enjoyed your order. How was your experience?', rate_label: 'Rate your experience', rate_thanks: 'Thank you! Your opinion matters to us.', rate_error: 'We could not save your rating, please try again.', review_cta: 'Review us on Google Maps', star: 'star',
    search_placeholder: 'Search your drink…', no_results: 'No matching drinks', your_order: 'Your order', tray_empty_title: 'Your tray is empty', tray_empty_hint: 'Pick from the menu and add drinks to your tray', contact_whatsapp: 'Chat with us on WhatsApp', info: 'Info', cart_total: 'Total',
    contact: 'Contact', follow_us: 'Follow us', address_label: 'Address', working_hours: 'Opening hours', closed_day: 'Closed', promotions: 'Offers',
    days: { sun: 'Sunday', mon: 'Monday', tue: 'Tuesday', wed: 'Wednesday', thu: 'Thursday', fri: 'Friday', sat: 'Saturday' },
  },
};

export function createI18n(initial = 'ar') {
  let lang = initial === 'en' ? 'en' : 'ar';
  let overrides = {};
  let currency = { ar: 'ل.ل.', en: 'LBP' };
  const api = {
    get lang() { return lang; },
    get dir() { return lang === 'ar' ? 'rtl' : 'ltr'; },
    setLang(l) { lang = l === 'en' ? 'en' : 'ar'; },
    setOverrides(o) { overrides = o || {}; },
    setCurrency(c) { currency = { ...currency, ...c }; },
    t(key, vars = {}) {
      const o = overrides[key] && overrides[key][lang];
      const raw = o || DICT[lang][key] || DICT.en[key] || key;
      return typeof raw === 'string' ? raw.replace(/\{(\w+)\}/g, (_, k) => (vars[k] === undefined ? '' : String(vars[k]))) : raw;
    },
    // pick name_ar / name_en (falls back to the other language when empty)
    name(obj, field = 'name') { return obj[`${field}_${lang}`] || obj[`${field}_${lang === 'ar' ? 'en' : 'ar'}`] || ''; },
    num(n) { return Number(n).toLocaleString('en-US'); },
    money(n) { return `${Number(n).toLocaleString('en-US')} ${currency[lang]}`; },
    day(code) { return DICT[lang].days[code] || code; },
    nextOpen(next) { return next ? api.t('opens_at', { day: api.day(next.day), time: next.time }) : ''; },
    duration(minutes) {
      const h = Math.floor(minutes / 60); const m = minutes % 60;
      return lang === 'ar' ? `${h ? `${h} س ` : ''}${m} د` : `${h ? `${h}h ` : ''}${m}m`;
    },
  };
  return api;
}
