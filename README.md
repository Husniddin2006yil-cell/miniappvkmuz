# MINIAPPVKMUZ — Telegram musiqa platformasi

Bu loyiha mavjud VKMuzPremium Telegram Mini App va Telegram Stars backend’i asosida kengaytirilmoqda. Mavjud to‘lov marshrutlari saqlanadi; yangi katalog, Telegram kanalida saqlash, admin tasdig‘i, qidiruv, sevimlilar, playlistlar, huquq shikoyatlari va HTML5 audio player qo‘shilgan. Musiqa fayllari R2 yoki server diskiga ko‘chirilmaydi.

## Arxitektura

- **Frontend:** statik, mobil-first Telegram Mini App (`index.html`, `style.css`, `app.js`), Cloudflare Pages uchun tayyor.
- **API va bot:** Cloudflare Worker (`payments-worker/worker.js`, `payments-worker/music.js`); mavjud Stars to‘lov API’lari saqlanadi.
- **Ma’lumotlar:** mavjud `vkmuzpremium_stars` D1 bazasi; versioned migration’lar eski to‘lov sxemasini saqlab, musiqa jadvallarini qo‘shadi.
- **Fayllar:** Telegram `file_id` faqat backend/D1’da saqlanadi. Huquq egasining tasdig‘i va admin ruxsatidan keyin bot trekni shaxsiy kanalga joylaydi. Katalogda faqat tasdiqlangan treklar ko‘rinadi. Frontend Telegram `file_id` olmaydi.
- **Audio oqimi:** Worker faqat tasdiqlangan trekka 10 daqiqalik imzolangan URL beradi; tokenni Worker ichida saqlab, Telegram’dan oqimni uzatadi va `Range` sarlavhasini upstream’ga yuboradi.

## Telegram fayl cheklovi

Telegram’ning standart Bot API hujjatlarida `getFile` orqali yuklab olish limiti 20 MB deb ko‘rsatilgan. 20 MB dan katta trek Telegram kanalida saqlanishi mumkin, biroq ushbu standart Worker proxy orqali tinglanmasligi mumkin. Bunday holatda API 413 bilan aniq xabar qaytaradi; trek R2’ga ko‘chirilmaydi. Kattaroq fayllarni oqimlash uchun alohida boshqariladigan Local Bot API server yoki boshqa ruxsatli manba/streaming yechimi kerak. Telegram file gateway’ning Range/seek xulqi production’da hali tekshirilmagan; barcha treklar uchun seek kafolatlanmaydi.

## Telegram va Cloudflare sozlash

1. Telegram’da xususiy kanal yarating. Botga kanalga post qo‘yish va o‘chirish huquqini bering. Foydalanuvchilarga kanal havolasini bermang.
2. Cloudflare Worker Secrets’da `BOT_TOKEN` (mavjud), `CHANNEL_ID`, `ADMIN_IDS` (vergul bilan ajratilgan Telegram raqamli ID’lari) va tasodifiy `STREAM_SECRET` kiriting. Maxfiy qiymatlarni GitHub’ga commit qilmang.
3. `payments-worker/migrations` ichidagi migration’larni amaldagi D1 bazaga qo‘llang:

   ```sh
   cd payments-worker
   npx wrangler d1 migrations apply vkmuzpremium_stars --remote
   ```

   Avval to‘g‘ri Cloudflare akkaunti va D1 bazasini tasdiqlang. Joriy `wrangler.toml` dagi D1 ID (`f8a289d5-0e8f-442f-8d89-25b142270e5f`) hozirgi CLI akkauntida topilmadi (API 7404). Shu akkauntda `vkmuzpremium_stars` nomli boshqa ID ko‘rindi; production Worker qaysi D1’ga ulanganligi tasdiqlanmagan, shuning uchun ID’ni taxminan almashtirib migration qo‘llamang. Avval to‘g‘ri Cloudflare credential va Worker binding’ini aniqlang. Migration-ууд additive бөгөөд өмнөх Stars schema-г хадгалах зорилготой.
4. `GET /health?check=telegram` orqali Worker, D1 va botni faqat o‘qish rejimida tekshiring. Joriy production diagnostikasida `webhookMatches: false` qaytdi. Webhook boshqa serverga ko‘rsatayotgan bo‘lishi mumkin; eski bot funksiyalariga ta’sirini tekshirmasdan uni almashtirmang. Zarurat va ruxsat aniq bo‘lgach, mavjud `/setup` sahifasida avval webhook’ni ko‘rib, so‘ng alohida tasdiqlash talab qilinadi. Yangi webhook `callback_query` yangilanishlarini qabul qilishi lozim.
5. Frontend’ni `miniappvkmuz` nomli Cloudflare Pages loyihasiga ulang yoki deploy qiling (root `/`, build command bo‘sh yoki `exit 0`, output directory `.`). `app.js` dagi API manzili mavjud `vkmuzpremium-stars-payments.shamsiddinov07xz.workers.dev` Worker’iga moslangan.
6. Pages URL’ini Telegram BotFather’da Mini App URL sifatida ko‘rsating.

## Bot va moderation oqimi

Foydalanuvchi botga Telegram audio yoki MP3 fayl yuboradi. Bot `file_unique_id` orqali dublikatni tekshiradi va faylni D1’da `awaiting_rights` holatida saqlaydi. Foydalanuvchi inline tugma bilan tarqatish huquqini tasdiqlashi kerak; shundan so‘ng adminlarga tasdiqlash/rad etish tugmalari bor xabar yuboriladi. Admin ID serverdagi Worker konfiguratsiyasi bilan tekshiriladi. Tasdiqlash vaqtida bot mavjud Telegram `file_id`’ni xususiy kanalga yuboradi va kanal message ID’sini D1’da qayd qiladi.

Web admin paneli moderatsiya navbati, qo‘shiq so‘rovlari, mualliflik huquqi shikoyatlari va statistikani ko‘rsatadi. Oddiy foydalanuvchi admin API’dan 403 oladi. Trekni olib tashlashda Worker katalogdan yashiradi va kanal postini o‘chirishga urinadi.

## Mahalliy tekshiruv

`payments-worker` katalogida:

```sh
npm test
npx wrangler deploy --dry-run
```

Avtomatik testlar mavjud Stars to‘lov regressiyalarini, Telegram `initData` imzosini, katalogdan Telegram file ID’lari sizib chiqmasligini, admin himoyasini, transliteratsiyali qidiruvni va 20 MB dan katta oqimni aniq rad etishni tekshiradi. Haqiqiy bot upload’i, kanal, webhook, secrets, Pages deployment va iOS/Android WebView playback’ni live tasdiqlash uchun tegishli Telegram hamda Cloudflare sozlamalari talab qilinadi.

## Hozirgi tekshiruv holati

- Mavjud PRO/PREMIUM Stars API, D1 subscription ma’lumotlari va to‘lov marshrutlari saqlangan.
- Worker music routelari, frontend va mock regression testlari yozilgan.
- Production Worker hamda sahifa hozircha eski versiyani ko‘rsatmoqda; Cloudflare write/deploy qilinmagan: mavjud CLI credential bir akkauntga kiradi, lekin Wrangler’dagi D1 ID u akkauntda topilmadi; Pages ro‘yxati ham bo‘sh chiqdi. To‘g‘ri binding tasdiqlanmaguncha production deploy yoki migration qilinmaydi.
- Production `webhookMatches` false. Uni ko‘r-ko‘rona o‘zgartirish eski bot funksiyalarini uzishi mumkin.
- Audio oqimi va Range/seek, background playback real Telegram WebView’da hali live sinovdan o‘tmagan.
- Pages `miniappvkmuz` resursi va Worker Secrets’ni yaratish/sozlash Cloudflare’da to‘g‘ri account/D1 binding va Pages resource aniqlanishi, shuningdek `CHANNEL_ID` hamda `ADMIN_IDS` secret’lari talab qilinadi. `CLOUDFLARE_API_TOKEN` mavjud, ammo loyiha uchun alohida VKMuz token bu shell’da mavjud emas.
