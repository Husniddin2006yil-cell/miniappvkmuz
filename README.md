# MINIAPPVKMUZ — Telegram musiqa platformasi

Loyiha mavjud VKMuzPremium bot/Mini App va Telegram Stars to‘lov tizimi yoniga musiqa katalogi hamda tinglash imkoniyatlarini qo‘shadi. Foydalanuvchi yuborgan trek avval tarqatish huquqini tasdiqlash va admin moderatsiyasidan o‘tadi; tasdiqlangach bot uni bitta xususiy Telegram kanalga joylaydi. Musiqa fayllari Telegram’da saqlanadi — Cloudflare R2 yoki boshqa pullik fayl ombori ishlatilmaydi.

Mini App interfeysi rus tilida. Loyiha kodi mavjud GitHub repozitoriysining `feature/miniappvkmuz-music-platform` branchida.

## Tarkibi

- **Frontend:** `index.html`, `style.css`, `app.js` — mobilga mos Telegram Mini App: qidiruv, pleyer, navbat, oldingi/keyingi trek, progress, sevimlilar, playlistlar, oxirgi tinglanganlar, musiqa so‘rovi va admin bo‘limlari.
- **Worker:** `payments-worker/worker.js` hamda `payments-worker/music.js` — mavjud Stars/to‘lov marshrutlari bilan bir Worker’da ishlaydigan musiqa API’si, bot xabarlari va moderatsiya handlerlari.
- **D1:** `payments-worker/migrations/0001_existing_stars.sql` va `0002_music_platform.sql` — mavjud to‘lov jadvallarini saqlagan holda musiqa, foydalanuvchi, sevimli, playlist, tarix, so‘rov va shikoyat jadvallarini qo‘shadi.
- **Fayllar:** D1’da Telegram `file_id` va metama’lumot saqlanadi; audio fayl Telegram kanalidan tashqariga ko‘chirilmaydi. Frontend’ga Telegram `file_id` berilmaydi.

## Muhim texnik cheklovlar

Telegram’ning standart Bot API `getFile` yuklab olish limiti 20 MB. 20 MB’dan katta trek Telegram kanalida saqlanishi mumkin, ammo joriy Worker oqimi orqali tinglanmaydi va aniq xato qaytaradi. Bu limitni chetlab o‘tish uchun Telegram Local Bot API serveri yoki alohida ruxsatli streaming manbasi kerak bo‘ladi; R2 ishlatilmaydi. Telegram fayl gateway’ida `Range`/seek xatti-harakati va Telegram WebView’dagi background playback hali haqiqiy telefonda tasdiqlanmagan.

## Hozir tasdiqlangan holat

- Cloudflare Pages loyihasi `miniappvkmuz` joylangan: `https://miniappvkmuz.pages.dev`.
- Cloudflare production Worker nomi `vkmuzpremium-stars-payments`; D1 binding `DB` aynan `vkmuzpremium_stars` bazasiga (`f8a289d5-0e8f-442f-8d89-25b142270e5f`) ulangan.
- Production D1’da musiqiy migration’lar qo‘llangan. Avvalgi `orders` (89 yozuv) va `webhook_updates` (53 yozuv) qatorlari migration’dan keyin saqlangan.
- Cloudflare Worker’da `BOT_TOKEN`, `CHANNEL_ID`, `ADMIN_IDS`, `STREAM_SECRET` secret nomlari mavjud. Ularning qiymatlarini kodga, GitHub’ga yoki chatga yozmang.
- Yangi Worker music bundle production’ga hali joylanmagan. GitHub source va Pages mavjudligi production API yangilangan degani emas.
- Production webhook URL’i Worker’ga mos emas (`webhookMatches: false`). Uni hozircha almashtirmang: eski botning repoda bo‘lmagan boshqa funksiyalari to‘xtashi mumkin. Ushbu repoda mavjud Stars/to‘lov mantiqi saqlangan, biroq tashqi eski serverdagi noma’lum handlerlar haqida kod yo‘q.

## Wrangler orqali Worker’ni deploy qilish

Bu buyruqlarni Node.js va Git o‘rnatilgan kompyuterda, Cloudflare hisobiga kirish imkoningiz bo‘lganda bajaring. Repozitoriy allaqachon clone qilingan bo‘lsa:

```sh
git checkout feature/miniappvkmuz-music-platform
git pull --ff-only origin feature/miniappvkmuz-music-platform
cd payments-worker
npx wrangler login
export CLOUDFLARE_ACCOUNT_ID=fb6fa05c6af66d8cd00be94d13206674
npx wrangler whoami
npx wrangler secret list --name vkmuzpremium-stars-payments
npm test
npx wrangler deploy --dry-run
npx wrangler deploy
```

Windows PowerShell’da akkaunt ID’sini quyidagicha belgilang:

```powershell
$env:CLOUDFLARE_ACCOUNT_ID = "fb6fa05c6af66d8cd00be94d13206674"
```

Davom etishdan oldin `wrangler whoami` kerakli Cloudflare hisobini ko‘rsatishini tasdiqlang. `secret list` faqat nomlarni chiqaradi; unda `BOT_TOKEN`, `CHANNEL_ID`, `ADMIN_IDS`, `STREAM_SECRET` bo‘lishi kerak. Dry-run’da `DB` bindingi `vkmuzpremium_stars` bazasiga, `MINI_APP_URL` esa `https://miniappvkmuz.pages.dev` manziliga qarashini tekshiring. Hisob, binding yoki secret nomlari kutilgandek bo‘lmasa, deployni to‘xtating. Secret qiymatlarini terminal natijasi, GitHub yoki chatga ko‘chirmang. Ushbu deploy uchun D1 migration’ni qayta qo‘llash shart emas.

Deploydan keyin secret nomlarini yana tekshirib, quyidagi read-only diagnostikani bajaring:

```sh
npx wrangler secret list --name vkmuzpremium-stars-payments
curl -fsS 'https://vkmuzpremium-stars-payments.shamsiddinov07xz.workers.dev/health?check=telegram'
curl -i -X POST 'https://vkmuzpremium-stars-payments.shamsiddinov07xz.workers.dev/api/music/catalog' \
  -H 'Content-Type: application/json' --data '{"initData":"invalid"}'
```

Oxirgi so‘rov `401` qaytarishi kutiladi: musiqa API javob beryapti va noto‘g‘ri Telegram sessiyasini rad etyapti. `/health?check=telegram` webhook manzilini ham o‘qib tekshiradi, lekin uni o‘zgartirmaydi.

## Webhook va haqiqiy Telegram sinovi

Foydalanuvchi botga audio yuborganda musiqa moderatsiyasi ishlashi uchun `message` va `callback_query` yangilanishlari Worker handleriga yetib kelishi kerak. Hozirgi production webhook boshqa manzilga yo‘nalgan. **Webhook’ni ko‘r-ko‘rona o‘zgartirmang.** Avval eski bot serverining barcha funksiyalari aniqlanib, Worker’da saqlangani yoki muqobil ravishda birga ishlashi isbotlansin; keyin webhook o‘zgarishi alohida tekshiriladi.

Production sinovlar ketma-ketligi: Mini App’ni Telegram’da ochish; qidiruv va pleyerni tekshirish; test audio yuborib huquq tasdig‘ini berish; admin sifatida tasdiqlab kanalga joylash; katalogda ko‘rinishini tekshirish; sevimli/playlist/tarix/so‘rovlarni tekshirish. Bular haqiqiy bot, admin hisobi va telefon orqali bajarilishi kerak. Mock testlar yoki brauzerdagi ko‘rinish haqiqiy Telegram sinovining o‘rnini bosmaydi.

## Lokal testlar

`payments-worker` ichida:

```sh
npm test
node --check worker.js
node --check music.js
node --check ../app.js
npx wrangler deploy --dry-run
```

Hozirgi avtomatik testlar: **11 ta o‘tdi**. Ular Mini App initData tekshiruvi, to‘lov regressiyasi, takroriy payment yangilanishi, katalogdagi maxfiy file ID’lar, admin huquqi, qidiruv transliteratsiyasi va 20 MB’dan katta audio cheklovini qamrab oladi. Haqiqiy Telegram webhook, audio oqimi, kanalga post, iOS/Android seek va background playback sinovi alohida talab qilinadi.
