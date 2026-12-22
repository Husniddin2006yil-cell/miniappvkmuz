// Тексты бота и ответов API на трёх языках: ru, en, uz (латиница).
// Язык выбирается так: сохранённый выбор пользователя → язык Telegram → русский.

export const LANGS = ["ru", "en", "uz"];
export const LOCALES = { ru: "ru-RU", en: "en-GB", uz: "uz-UZ" };

// Языки, для которых по умолчанию показываем русский, а не английский.
const RUSSIAN_FAMILY = new Set(["ru", "be", "uk", "kk", "ky", "tg", "tk", "az", "hy", "ka", "mo"]);

export function normalizeLang(code) {
  const base = String(code || "").toLowerCase().split(/[-_]/)[0];
  if (!base) return "ru";
  if (base === "uz") return "uz";
  if (RUSSIAN_FAMILY.has(base)) return "ru";
  return "en";
}

export const BOT_TEXT = {
  ru: {
    "terms": "VKMuzPremium — условия цифровой подписки.\n\nPRO: ⭐99 за 30 дней. PREMIUM: ⭐299 за 30 дней.\n\nПодписка в Telegram Stars автоматически продлевается каждые 30 дней. Чтобы отключить следующие списания, отправьте /cancel; доступ сохранится до конца оплаченного периода.\n\nДоступ включается только после подтверждения оплаты Telegram. Поддержка: @Husnijan_Axi или команда /paysupport.",
    "support": "Поддержка VKMuzPremium: @Husnijan_Axi. Укажите проблему и сведения о платеже; никогда не отправляйте токен бота или платёжные данные.",

    "invoice.title": "VKMUSICX {plan}",
    "invoice.desc": "Подписка {plan} — автоматическое продление каждые 30 дней. Для отмены отправьте /cancel.",
    "invoice.label": "{plan} / 30 дней",
    "invoice.existing": "У вас уже действует подписка {plan} до {date}.",
    "invoice.toomany": "Слишком много запросов на создание счёта. Попробуйте позже.",
    "invoice.unknown": "Неизвестный тариф.",
    "invoice.failed": "Не удалось создать счёт. Попробуйте позже или напишите /paysupport.",
    "invoice.invalid": "Счёт недействителен или устарел. Создайте новый счёт в Mini App.",

    "sub.none": "Активная подписка не найдена.",
    "sub.nocharge": "Не найден идентификатор платежа подписки. Обратитесь в поддержку: /paysupport.",
    "sub.cancelled": "Автопродление отключено. Подписка {plan} действует до {date}.",
    "plan.active": "Подписка {plan} действует до {date}. Автопродление: {renew}.",
    "plan.none": "Активной подписки сейчас нет.",
    "renew.on": "включено",
    "renew.off": "отключено",
    "pay.unmatched": "Не удалось автоматически найти платёж. {support}",
    "pay.ok": "Оплата подтверждена. Подписка {plan} действует до {date}. Для отключения автопродления отправьте /cancel.",

    "start.buy": "{plan}: ⭐{stars} за 30 дней. Подписка продлевается автоматически каждые 30 дней. Отмена: /cancel.",
    "start.pay": "Оплатить — ⭐{stars}",
    "start.open": "Открыть Mini App",
    "start.text": "VKMuzPremium: ищите и слушайте музыку в Mini App. Нет нужного трека — нажмите «Запросить трек», и мы добавим его в библиотеку.\n\nПодписки: PRO ⭐99 или PREMIUM ⭐299 за 30 дней. /terms — условия, /support — помощь.",

    "admin.only": "Команда доступна только администраторам.",
    "admin.request": "🎵 Запрос на трек{id}{priority}\n«{query}»\nОт: {who}\n\nОтправьте аудиофайл в этот чат — бот опубликует его в канале и сообщит пользователю.",
    "admin.priority": " ⭐ PREMIUM",
    "admin.nochannel": "Канал не настроен: задайте CHANNEL_ID в wrangler.toml и сделайте бота администратором канала.",
    "admin.exists": "Этот трек уже есть в библиотеке.",
    "admin.added": "✅ Добавлено в канал и библиотеку: {track}",
    "admin.published": "Трек опубликован в канале.",
    "admin.requests": "Открытые запросы ({n}):",
    "admin.norequests": "Открытых запросов нет.",
    "req.fulfilled": "🎵 Ваш запрос «{query}» выполнен: «{track}» уже в библиотеке. Откройте Mini App и найдите трек.",
    "song.received": "✅ Спасибо! Трек отправлен администратору на проверку. Когда его одобрят, он появится в библиотеке, и мы напишем вам.",
    "song.too_big": "Файл слишком большой: Telegram разрешает боту работать с файлами до 20 МБ.",
    "song.exists": "Этот трек уже есть в библиотеке — просто найдите его в Mini App.",
    "song.pending": "Этот трек уже ждёт проверки администратора.",
    "song.limit": "Лимит исчерпан: можно отправить до {n} треков в сутки. Попробуйте завтра.",
    "song.unavailable": "Приём треков пока не настроен. Попробуйте позже.",
    "song.use_audio": "Пришлите трек как музыку (аудио), а не как документ.",
    "song.admin_caption": "🎧 Новый трек на проверку #{id}\n{track}\nОт: {who}\n\nОпубликовать в канале и добавить в каталог?",
    "song.btn_ok": "✅ Одобрить",
    "song.btn_no": "❌ Отклонить",
    "song.done_ok": "✅ Одобрено и добавлено в каталог: {track}",
    "song.done_no": "❌ Отклонено: {track}",
    "song.already": "Это решение уже принято.",
    "song.fail": "Не удалось опубликовать трек в канале. Проверьте, что бот — администратор канала. Заявка осталась на рассмотрении.",
    "song.approved": "🎉 Ваш трек «{track}» одобрен и уже в библиотеке. Откройте Mini App и найдите его.",
    "song.rejected": "К сожалению, трек «{track}» не прошёл проверку и не будет добавлен.",

    "api.not_configured": "Сервис ещё не настроен.",
    "api.bad_session": "Сеанс Telegram недействителен. Повторно откройте Mini App в Telegram.",
    "api.generic": "Временная ошибка сервиса. Попробуйте позже.",
    "api.not_found": "Страница не найдена",
    "api.track_not_found": "Трек не найден.",
    "api.query_short": "Введите название трека или исполнителя.",
    "api.req_limit": "Лимит запросов на вашем тарифе — {n} в сутки. Попробуйте завтра или выберите тариф выше.",
    "api.play_limit": "Дневной лимит прослушиваний ({n}) исчерпан. Оформите PRO — слушайте без ограничений.",
    "api.premium_required": "Эта функция доступна в тарифе PREMIUM.",
    "api.fav_limit": "Достигнут лимит избранного на вашем тарифе: {n}.",
    "api.pl_limit": "Можно создать не более {n} плейлистов.",
    "api.pl_tracks_limit": "В плейлисте не может быть больше {n} треков.",
    "api.pl_name": "Введите название плейлиста.",
    "api.pl_not_found": "Плейлист не найден."
  },

  en: {
    "terms": "VKMuzPremium — digital subscription terms.\n\nPRO: ⭐99 per 30 days. PREMIUM: ⭐299 per 30 days.\n\nA Telegram Stars subscription renews automatically every 30 days. To stop future charges, send /cancel; access stays active until the end of the paid period.\n\nAccess is enabled only after Telegram confirms the payment. Support: @Husnijan_Axi or the /paysupport command.",
    "support": "VKMuzPremium support: @Husnijan_Axi. Describe the problem and the payment details; never send your bot token or payment data.",

    "invoice.title": "VKMUSICX {plan}",
    "invoice.desc": "{plan} subscription — renews automatically every 30 days. Send /cancel to stop it.",
    "invoice.label": "{plan} / 30 days",
    "invoice.existing": "You already have an active {plan} subscription until {date}.",
    "invoice.toomany": "Too many invoice requests. Please try again later.",
    "invoice.unknown": "Unknown plan.",
    "invoice.failed": "Could not create the invoice. Please try later or send /paysupport.",
    "invoice.invalid": "The invoice is invalid or has expired. Create a new one in the Mini App.",

    "sub.none": "No active subscription found.",
    "sub.nocharge": "The subscription payment ID was not found. Please contact support: /paysupport.",
    "sub.cancelled": "Auto-renewal is turned off. Your {plan} subscription stays active until {date}.",
    "plan.active": "{plan} subscription is active until {date}. Auto-renewal: {renew}.",
    "plan.none": "You have no active subscription right now.",
    "renew.on": "on",
    "renew.off": "off",
    "pay.unmatched": "We could not match your payment automatically. {support}",
    "pay.ok": "Payment confirmed. Your {plan} subscription is active until {date}. Send /cancel to turn off auto-renewal.",

    "start.buy": "{plan}: ⭐{stars} per 30 days. The subscription renews automatically every 30 days. Cancel with /cancel.",
    "start.pay": "Pay — ⭐{stars}",
    "start.open": "Open Mini App",
    "start.text": "VKMuzPremium: search and listen to music in the Mini App. Can't find a track? Tap “Request a track” and we will add it to the library.\n\nSubscriptions: PRO ⭐99 or PREMIUM ⭐299 per 30 days. /terms — terms, /support — help.",

    "admin.only": "This command is for administrators only.",
    "admin.request": "🎵 Track request{id}{priority}\n“{query}”\nFrom: {who}\n\nSend an audio file to this chat — the bot will publish it to the channel and notify the user.",
    "admin.priority": " ⭐ PREMIUM",
    "admin.nochannel": "The channel is not configured: set CHANNEL_ID in wrangler.toml and make the bot a channel administrator.",
    "admin.exists": "This track is already in the library.",
    "admin.added": "✅ Added to the channel and the library: {track}",
    "admin.published": "The track was published to the channel.",
    "admin.requests": "Open requests ({n}):",
    "admin.norequests": "There are no open requests.",
    "req.fulfilled": "🎵 Your request “{query}” is done: “{track}” is now in the library. Open the Mini App and find it.",
    "song.received": "✅ Thanks! Your track was sent to the administrator for review. Once approved it will appear in the library and we will message you.",
    "song.too_big": "The file is too large: Telegram lets the bot handle files up to 20 MB.",
    "song.exists": "This track is already in the library — just find it in the Mini App.",
    "song.pending": "This track is already waiting for administrator review.",
    "song.limit": "Limit reached: you can send up to {n} tracks per day. Try again tomorrow.",
    "song.unavailable": "Track submissions are not set up yet. Please try later.",
    "song.use_audio": "Please send the track as music (audio), not as a document.",
    "song.admin_caption": "🎧 New track for review #{id}\n{track}\nFrom: {who}\n\nPublish to the channel and add to the catalog?",
    "song.btn_ok": "✅ Approve",
    "song.btn_no": "❌ Reject",
    "song.done_ok": "✅ Approved and added to the catalog: {track}",
    "song.done_no": "❌ Rejected: {track}",
    "song.already": "This decision has already been made.",
    "song.fail": "Could not publish the track to the channel. Check that the bot is a channel administrator. The submission stays pending.",
    "song.approved": "🎉 Your track “{track}” was approved and is now in the library. Open the Mini App and find it.",
    "song.rejected": "Unfortunately the track “{track}” did not pass review and will not be added.",

    "api.not_configured": "The service is not configured yet.",
    "api.bad_session": "Your Telegram session is invalid. Please reopen the Mini App in Telegram.",
    "api.generic": "Temporary service error. Please try again later.",
    "api.not_found": "Page not found",
    "api.track_not_found": "Track not found.",
    "api.query_short": "Enter a track or artist name.",
    "api.req_limit": "Your plan allows {n} requests per day. Try again tomorrow or choose a higher plan.",
    "api.play_limit": "You have reached the daily listening limit ({n}). Get PRO to listen without limits.",
    "api.premium_required": "This feature is available with PREMIUM.",
    "api.fav_limit": "You have reached the favorites limit for your plan: {n}.",
    "api.pl_limit": "You can create up to {n} playlists.",
    "api.pl_tracks_limit": "A playlist cannot hold more than {n} tracks.",
    "api.pl_name": "Enter a playlist name.",
    "api.pl_not_found": "Playlist not found."
  },

  uz: {
    "terms": "VKMuzPremium — raqamli obuna shartlari.\n\nPRO: 30 kun uchun ⭐99. PREMIUM: 30 kun uchun ⭐299.\n\nTelegram Stars obunasi har 30 kunda avtomatik yangilanadi. Keyingi to'lovlarni o'chirish uchun /cancel yuboring; kirish to'langan davr oxirigacha saqlanadi.\n\nKirish faqat Telegram to'lovni tasdiqlagandan keyin yoqiladi. Yordam: @Husnijan_Axi yoki /paysupport buyrug'i.",
    "support": "VKMuzPremium yordam xizmati: @Husnijan_Axi. Muammo va to'lov tafsilotlarini yozing; bot tokenini yoki to'lov ma'lumotlarini hech qachon yubormang.",

    "invoice.title": "VKMUSICX {plan}",
    "invoice.desc": "{plan} obunasi — har 30 kunda avtomatik yangilanadi. Bekor qilish uchun /cancel yuboring.",
    "invoice.label": "{plan} / 30 kun",
    "invoice.existing": "Sizda {plan} obunasi allaqachon {date} gacha faol.",
    "invoice.toomany": "Hisob yaratish so'rovlari juda ko'p. Keyinroq urinib ko'ring.",
    "invoice.unknown": "Noma'lum tarif.",
    "invoice.failed": "Hisobni yaratib bo'lmadi. Keyinroq urinib ko'ring yoki /paysupport yuboring.",
    "invoice.invalid": "Hisob yaroqsiz yoki eskirgan. Mini App'da yangisini yarating.",

    "sub.none": "Faol obuna topilmadi.",
    "sub.nocharge": "Obuna to'lovi identifikatori topilmadi. Yordam xizmatiga murojaat qiling: /paysupport.",
    "sub.cancelled": "Avtomatik yangilanish o'chirildi. {plan} obunasi {date} gacha amal qiladi.",
    "plan.active": "{plan} obunasi {date} gacha amal qiladi. Avtomatik yangilanish: {renew}.",
    "plan.none": "Hozir faol obunangiz yo'q.",
    "renew.on": "yoqilgan",
    "renew.off": "o'chirilgan",
    "pay.unmatched": "To'lovni avtomatik topib bo'lmadi. {support}",
    "pay.ok": "To'lov tasdiqlandi. {plan} obunasi {date} gacha amal qiladi. Avtomatik yangilanishni o'chirish uchun /cancel yuboring.",

    "start.buy": "{plan}: 30 kun uchun ⭐{stars}. Obuna har 30 kunda avtomatik yangilanadi. Bekor qilish: /cancel.",
    "start.pay": "To'lash — ⭐{stars}",
    "start.open": "Mini App'ni ochish",
    "start.text": "VKMuzPremium: musiqani Mini App'da qidiring va tinglang. Kerakli trek yo'qmi — «Trek so'rash» tugmasini bosing, biz uni kutubxonaga qo'shamiz.\n\nObunalar: 30 kun uchun PRO ⭐99 yoki PREMIUM ⭐299. /terms — shartlar, /support — yordam.",

    "admin.only": "Bu buyruq faqat administratorlar uchun.",
    "admin.request": "🎵 Trek so'rovi{id}{priority}\n«{query}»\nKimdan: {who}\n\nBu chatga audio fayl yuboring — bot uni kanalga joylab, foydalanuvchiga xabar beradi.",
    "admin.priority": " ⭐ PREMIUM",
    "admin.nochannel": "Kanal sozlanmagan: wrangler.toml'da CHANNEL_ID ni kiriting va botni kanal administratori qiling.",
    "admin.exists": "Bu trek kutubxonada allaqachon bor.",
    "admin.added": "✅ Kanalga va kutubxonaga qo'shildi: {track}",
    "admin.published": "Trek kanalga joylandi.",
    "admin.requests": "Ochiq so'rovlar ({n}):",
    "admin.norequests": "Ochiq so'rovlar yo'q.",
    "req.fulfilled": "🎵 «{query}» so'rovingiz bajarildi: «{track}» endi kutubxonada. Mini App'ni ochib, trekni toping.",
    "song.received": "✅ Rahmat! Trekingiz administratorga tekshiruv uchun yuborildi. Tasdiqlansa, kutubxonada paydo bo'ladi va sizga xabar beramiz.",
    "song.too_big": "Fayl juda katta: Telegram bot uchun 20 MB gacha fayllarga ruxsat beradi.",
    "song.exists": "Bu trek kutubxonada allaqachon bor — Mini App'dan toping.",
    "song.pending": "Bu trek administrator tekshiruvini kutmoqda.",
    "song.limit": "Limit tugadi: kuniga {n} tagacha trek yuborish mumkin. Ertaga urinib ko'ring.",
    "song.unavailable": "Trek qabul qilish hali sozlanmagan. Keyinroq urinib ko'ring.",
    "song.use_audio": "Trekni hujjat sifatida emas, musiqa (audio) sifatida yuboring.",
    "song.admin_caption": "🎧 Tekshiruv uchun yangi trek #{id}\n{track}\nKimdan: {who}\n\nKanalga joylab, katalogga qo'shaymi?",
    "song.btn_ok": "✅ Tasdiqlash",
    "song.btn_no": "❌ Rad etish",
    "song.done_ok": "✅ Tasdiqlandi va katalogga qo'shildi: {track}",
    "song.done_no": "❌ Rad etildi: {track}",
    "song.already": "Bu qaror allaqachon qabul qilingan.",
    "song.fail": "Trekni kanalga joylab bo'lmadi. Bot kanal administratori ekanini tekshiring. Ariza ko'rib chiqilmay qoldi.",
    "song.approved": "🎉 «{track}» trekingiz tasdiqlandi va kutubxonada. Mini App'ni ochib, toping.",
    "song.rejected": "Afsuski, «{track}» trek tekshiruvdan o'tmadi va qo'shilmaydi.",

    "api.not_configured": "Xizmat hali sozlanmagan.",
    "api.bad_session": "Telegram seansi yaroqsiz. Mini App'ni Telegram'da qayta oching.",
    "api.generic": "Xizmatda vaqtinchalik xatolik. Keyinroq urinib ko'ring.",
    "api.not_found": "Sahifa topilmadi",
    "api.track_not_found": "Trek topilmadi.",
    "api.query_short": "Trek yoki ijrochi nomini kiriting.",
    "api.req_limit": "Tarifingizda kuniga {n} ta so'rov mumkin. Ertaga urinib ko'ring yoki yuqoriroq tarifni tanlang.",
    "api.play_limit": "Kunlik tinglash limiti ({n}) tugadi. Cheklovsiz tinglash uchun PRO'ni oling.",
    "api.premium_required": "Bu funksiya PREMIUM tarifida mavjud.",
    "api.fav_limit": "Tarifingizdagi sevimlilar limitiga yetdingiz: {n}.",
    "api.pl_limit": "Eng ko'pi bilan {n} ta pleylist yaratish mumkin.",
    "api.pl_tracks_limit": "Pleylistda {n} tadan ortiq trek bo'lishi mumkin emas.",
    "api.pl_name": "Pleylist nomini kiriting.",
    "api.pl_not_found": "Pleylist topilmadi."
  }
};

export function botText(lang, key, vars = {}) {
  const dictionary = BOT_TEXT[lang] || BOT_TEXT.ru;
  const template = dictionary[key] ?? BOT_TEXT.ru[key] ?? key;
  return template.replace(/\{(\w+)\}/g, (match, name) => (name in vars ? String(vars[name]) : match));
}
