const BOT_API = "https://api.telegram.org/bot";
const FILE_API = "https://api.telegram.org/file/bot";
const MAX_BOT_DOWNLOAD = 20 * 1024 * 1024;
const INIT_DATA_MAX_AGE = 21_600;
const encoder = new TextEncoder();

function cors(request) {
  const origin = request.headers.get("Origin") || "*";
  return { "Access-Control-Allow-Origin": origin, "Access-Control-Allow-Methods": "GET, POST, OPTIONS", "Access-Control-Allow-Headers": "Content-Type", "Access-Control-Max-Age": "86400", "Vary": "Origin" };
}
function json(request, data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { ...cors(request), "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
}
function text(body, status, headers = {}) { return new Response(body, { status, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", ...headers } }); }
function safeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let diff = 0; for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i); return diff === 0;
}
function hex(bytes) { return Array.from(new Uint8Array(bytes), x => x.toString(16).padStart(2, "0")).join(""); }
function b64url(bytes) { let raw = ""; for (const b of new Uint8Array(bytes)) raw += String.fromCharCode(b); return btoa(raw).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/g, ""); }
async function hmac(keyBytes, data) {
  const key = await crypto.subtle.importKey("raw", keyBytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(data)));
}
async function verifyInitData(initData, botToken) {
  if (typeof initData !== "string" || initData.length < 20 || initData.length > 12_000) return null;
  const params = new URLSearchParams(initData); const received = params.get("hash");
  if (!received || !/^[a-f0-9]{64}$/i.test(received)) return null;
  const check = Array.from(params.entries()).filter(([k]) => k !== "hash").sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([k, v]) => `${k}=${v}`).join("\n");
  const secret = await hmac(encoder.encode("WebAppData"), botToken);
  if (!safeEqual(hex(await hmac(secret, check)).toLowerCase(), received.toLowerCase())) return null;
  const authDate = Number(params.get("auth_date")); const now = Math.floor(Date.now() / 1000);
  if (!Number.isFinite(authDate) || authDate > now + 60 || now - authDate > INIT_DATA_MAX_AGE) return null;
  let user; try { user = JSON.parse(params.get("user") || "null"); } catch { return null; }
  if (!user || !Number.isSafeInteger(Number(user.id)) || Number(user.id) <= 0) return null;
  return { user, userId: String(user.id) };
}
async function authenticate(request, env) {
  if (!env.BOT_TOKEN) return null;
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") return null;
  const auth = await verifyInitData(body.initData, env.BOT_TOKEN);
  if (!auth) return null;
  await touchUser(env.DB, auth.user);
  return { ...auth, body };
}
async function touchUser(db, user) {
  const now = Math.floor(Date.now() / 1000);
  await db.prepare("INSERT INTO users (telegram_id, username, first_name, joined_at, last_seen_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(telegram_id) DO UPDATE SET username=excluded.username, first_name=excluded.first_name, last_seen_at=excluded.last_seen_at")
    .bind(String(user.id), user.username || null, user.first_name || "", now, now).run();
}
function admins(env) { return String(env.ADMIN_IDS || env.ADMIN_TELEGRAM_IDS || "").split(/[\s,;]+/).filter(Boolean); }
function isAdmin(env, userId) { return admins(env).includes(String(userId)); }
async function botCall(env, method, body) {
  if (!env.BOT_TOKEN) throw new Error("BOT_TOKEN is not configured");
  const response = await fetch(`${BOT_API}${env.BOT_TOKEN}/${method}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data?.ok) throw new Error(data?.description || `Telegram API ${method} failed (${response.status})`);
  return data.result;
}
async function rateLimit(db, key, max, seconds) {
  const now = Math.floor(Date.now() / 1000); const bucket = Math.floor(now / seconds) * seconds;
  await db.prepare("INSERT INTO api_rate_limits(rate_key, window_start, count) VALUES(?,?,1) ON CONFLICT(rate_key) DO UPDATE SET count=CASE WHEN window_start < excluded.window_start THEN 1 ELSE count+1 END, window_start=excluded.window_start")
    .bind(key, bucket).run();
  const row = await db.prepare("SELECT count FROM api_rate_limits WHERE rate_key=? AND window_start=?").bind(key, bucket).first();
  return Number(row?.count || 0) <= max;
}
function normalize(value) { return String(value || "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase().replace(/[ъь]/g, "").replace(/ё/g, "е").replace(/[^\p{L}\p{N}]+/gu, " ").trim(); }
function toLatin(s) {
  const map = { а:"a",б:"b",в:"v",г:"g",д:"d",е:"e",ё:"yo",ж:"zh",з:"z",и:"i",й:"y",к:"k",л:"l",м:"m",н:"n",о:"o",п:"p",р:"r",с:"s",т:"t",у:"u",ф:"f",х:"x",ц:"ts",ч:"ch",ш:"sh",щ:"shch",ы:"y",э:"e",ю:"yu",я:"ya",ў:"o",қ:"q",ғ:"g",ҳ:"h",ь:"",ъ:"" };
  return [...String(s).toLocaleLowerCase()].map(c => map[c] ?? c).join("");
}
function toCyrillic(s) {
  return String(s).toLocaleLowerCase().replace(/shch/g,"щ").replace(/yo/g,"ё").replace(/zh/g,"ж").replace(/ch/g,"ч").replace(/sh/g,"ш").replace(/ts/g,"ц").replace(/yu/g,"ю").replace(/ya/g,"я").replace(/o'/g,"ў").replace(/g'/g,"ғ").replace(/a/g,"а").replace(/b/g,"б").replace(/v/g,"в").replace(/g/g,"г").replace(/d/g,"д").replace(/e/g,"е").replace(/z/g,"з").replace(/i/g,"и").replace(/y/g,"й").replace(/k/g,"к").replace(/l/g,"л").replace(/m/g,"м").replace(/n/g,"н").replace(/o/g,"о").replace(/p/g,"п").replace(/r/g,"р").replace(/s/g,"с").replace(/t/g,"т").replace(/u/g,"у").replace(/f/g,"ф").replace(/x/g,"х").replace(/q/g,"қ").replace(/h/g,"ҳ");
}
function searchNorm(title, artist, album) { const original = normalize(`${title} ${artist} ${album}`); return normalize(`${original} ${toLatin(original)} ${toCyrillic(original)}`); }
function parseTrackFile(message) {
  if (message.audio) return { audio: message.audio, kind: "audio", title: message.audio.title || message.audio.file_name || "Nomsiz trek", artist: message.audio.performer || "", album: message.audio.title ? (message.audio.performer || "") : "", duration: message.audio.duration || null, mime: message.audio.mime_type || "audio/mpeg" };
  const doc = message.document;
  if (!doc || !(String(doc.mime_type || "").startsWith("audio/") || /\.(mp3|m4a|aac|ogg|opus|flac|wav)$/i.test(doc.file_name || ""))) return null;
  const ext = String(doc.file_name || "").split(".").pop().toLowerCase();
  const mimeByExt = { mp3: "audio/mpeg", m4a: "audio/mp4", aac: "audio/aac", ogg: "audio/ogg", opus: "audio/ogg", flac: "audio/flac", wav: "audio/wav" };
  return { audio: doc, kind: "document", title: doc.file_name || "Nomsiz trek", artist: "", album: "", duration: null, mime: String(doc.mime_type || "").startsWith("audio/") ? doc.mime_type : (mimeByExt[ext] || "application/octet-stream") };
}
async function notifyAdmins(env, track, userId) {
  for (const adminId of admins(env)) {
    const caption = `Yangi trek tasdiqlash uchun\n${track.title}\nIjrochi: ${track.artist || "ko‘rsatilmagan"}\nYuklovchi ID: ${userId}`;
    await botCall(env, "sendMessage", { chat_id: adminId, text: caption, reply_markup: { inline_keyboard: [[{ text: "Tasdiqlash", callback_data: `approve:${track.id}` }, { text: "Rad etish", callback_data: `reject:${track.id}` }]] } }).catch(() => {});
  }
}
async function handleUpload(env, message) {
  const media = parseTrackFile(message); if (!media) return false;
  const userId = String(message.from.id); const now = Math.floor(Date.now() / 1000);
  const existing = await env.DB.prepare("SELECT id,status FROM tracks WHERE file_unique_id=?").bind(media.audio.file_unique_id).first();
  if (existing) { await botCall(env, "sendMessage", { chat_id: message.chat.id, text: "Bu fayl katalogda yoki ko‘rib chiqish navbatida allaqachon bor." }); return true; }
  const id = crypto.randomUUID(); const norm = searchNorm(media.title, media.artist, media.album);
  try {
    await env.DB.prepare("INSERT INTO tracks(id,title,artist,album,duration,file_id,file_unique_id,file_size,mime_type,media_kind,search_norm,uploader_id,rights_confirmed,status,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,0,'awaiting_rights',?)")
      .bind(id, media.title.slice(0,250), media.artist.slice(0,250), media.album.slice(0,250), media.duration, media.audio.file_id, media.audio.file_unique_id, media.audio.file_size || null, media.mime, media.kind, norm, userId, now).run();
  } catch (e) {
    if (/unique|constraint/i.test(String(e?.message))) { await botCall(env, "sendMessage", { chat_id: message.chat.id, text: "Bu trek oldin yuborilgan. Rahmat!" }); return true; }
    throw e;
  }
  await botCall(env, "sendMessage", { chat_id: message.chat.id, text: `“${media.title}” trekini yubordingiz. Uni ko‘rib chiqishga yuborishdan oldin tarqatish huquqi sizda ekanini tasdiqlang.`, reply_markup: { inline_keyboard: [[{ text: "Huquq menda — tasdiqlayman", callback_data: `rights:${id}` }]] } });
  return true;
}
async function approveTrack(env, trackId, adminId) {
  if (!env.CHANNEL_ID) throw new Error("CHANNEL_ID secret is not configured");
  const track = await env.DB.prepare("SELECT * FROM tracks WHERE id=? AND status='pending'").bind(trackId).first();
  if (!track) return { ok: false, message: "Trek topilmadi yoki allaqachon ko‘rib chiqilgan." };
  const method = track.media_kind === "document" ? "sendDocument" : "sendAudio";
  const mediaField = track.media_kind === "document" ? "document" : "audio";
  const posted = await botCall(env, method, { chat_id: env.CHANNEL_ID, [mediaField]: track.file_id, ...(track.media_kind === "document" ? {} : { title: track.title, performer: track.artist || undefined }), caption: `MINIAPPVKMUZ • ${track.title}` });
  const channelAudio = posted.audio || posted.document || {};
  const newId = channelAudio.file_id || track.file_id;
  await env.DB.prepare("UPDATE tracks SET file_id=?, file_unique_id=?, channel_message_id=?, status='approved', approved_at=? WHERE id=? AND status='pending'")
    .bind(newId, channelAudio.file_unique_id || track.file_unique_id, posted.message_id, Math.floor(Date.now()/1000), trackId).run();
  await botCall(env, "sendMessage", { chat_id: track.uploader_id, text: `“${track.title}” trek tasdiqlandi va katalogga qo‘shildi.` }).catch(() => {});
  return { ok: true, message: "Trek tasdiqlandi va kanalga joylandi." };
}
async function rejectTrack(env, trackId) {
  const track = await env.DB.prepare("SELECT title,uploader_id FROM tracks WHERE id=? AND status IN ('pending','awaiting_rights')").bind(trackId).first();
  if (!track) return { ok: false, message: "Trek topilmadi yoki allaqachon ko‘rib chiqilgan." };
  await env.DB.prepare("UPDATE tracks SET status='rejected' WHERE id=?").bind(trackId).run();
  await botCall(env, "sendMessage", { chat_id: track.uploader_id, text: `“${track.title}” treki katalogga qabul qilinmadi.` }).catch(() => {});
  return { ok: true, message: "Trek rad etildi." };
}
export async function handleMusicUpdate(env, update) {
  if (update?.callback_query) {
    const cb = update.callback_query; const [action, id] = String(cb.data || "").split(":");
    if (!["rights","approve","reject"].includes(action) || !id) return false;
    const userId = String(cb.from?.id || "");
    try {
      if (action === "rights") {
        const changed = await env.DB.prepare("UPDATE tracks SET rights_confirmed=1,status='pending' WHERE id=? AND uploader_id=? AND status='awaiting_rights'").bind(id,userId).run();
        if (Number(changed?.meta?.changes || 0) > 0) {
          const track = await env.DB.prepare("SELECT * FROM tracks WHERE id=?").bind(id).first();
          await notifyAdmins(env, track, userId);
          await botCall(env,"answerCallbackQuery",{callback_query_id:cb.id,text:"Tasdiqlandi. Admin ko‘rib chiqadi."});
        } else await botCall(env,"answerCallbackQuery",{callback_query_id:cb.id,text:"So‘rov topilmadi yoki allaqachon yuborilgan."});
      } else if (!isAdmin(env,userId)) {
        await botCall(env,"answerCallbackQuery",{callback_query_id:cb.id,text:"Bu amal adminlar uchun."});
      } else {
        const result = action === "approve" ? await approveTrack(env,id,userId) : await rejectTrack(env,id);
        await botCall(env,"answerCallbackQuery",{callback_query_id:cb.id,text:result.message.slice(0,180)});
      }
    } catch (e) { await botCall(env,"answerCallbackQuery",{callback_query_id:cb.id,text:"Amal bajarilmadi. Sozlamalarni tekshiring."}).catch(()=>{}); }
    return true;
  }
  if (!update?.message) return false;
  const m = update.message;
  if (m.from?.id) await touchUser(env.DB,m.from);
  return await handleUpload(env,m);
}
function trackPublic(t) { return { id:t.id,title:t.title,artist:t.artist||"",album:t.album||"",duration:t.duration||null,playCount:Number(t.play_count||0),createdAt:Number(t.created_at||0),isFavorite:Boolean(t.is_favorite) }; }
async function listTracks(db, { userId, query="", mode="recent", limit=60, onlyFavorites=false, playlistId=null }={}) {
  let sql = "SELECT t.*, "; const bindings=[];
  if (userId) { sql += "EXISTS(SELECT 1 FROM favorites f WHERE f.track_id=t.id AND f.user_id=?) AS is_favorite "; bindings.push(userId); }
  else sql += "0 AS is_favorite ";
  sql += "FROM tracks t WHERE t.status='approved' ";
  if (onlyFavorites) { sql += "AND EXISTS(SELECT 1 FROM favorites f WHERE f.track_id=t.id AND f.user_id=?) "; bindings.push(userId); }
  if (playlistId) { sql += "AND EXISTS(SELECT 1 FROM playlist_tracks pt WHERE pt.track_id=t.id AND pt.playlist_id=?) "; bindings.push(playlistId); }
  if (query) { const q=normalize(query); const latin=normalize(toLatin(query)); const cyr=normalize(toCyrillic(query)); sql += "AND (t.search_norm LIKE ? OR t.search_norm LIKE ? OR t.search_norm LIKE ?) "; bindings.push(`%${q}%`,`%${latin}%`,`%${cyr}%`); }
  sql += mode === "popular" ? "ORDER BY t.play_count DESC,t.created_at DESC " : mode === "playlist" ? "ORDER BY (SELECT position FROM playlist_tracks pt WHERE pt.track_id=t.id AND pt.playlist_id=?) ASC,t.created_at ASC " : "ORDER BY t.created_at DESC ";
  if (mode === "playlist" && playlistId) bindings.push(playlistId);
  const count=Math.max(1,Math.min(Number(limit)||60,100)); sql += `LIMIT ${count}`;
  const result=await db.prepare(sql).bind(...bindings).all(); return (result.results||[]).map(trackPublic);
}
async function signedStreamUrl(request, env, trackId, userId) {
  const expiry=Math.floor(Date.now()/1000)+600; const payload=`${trackId}.${userId}.${expiry}`; const key=encoder.encode(env.STREAM_SECRET||env.BOT_TOKEN);
  const sig=b64url(await hmac(key,payload)); return `${new URL(request.url).origin}/api/music/stream/${encodeURIComponent(trackId)}?u=${encodeURIComponent(userId)}&e=${expiry}&s=${sig}`;
}
async function addPlay(db,userId,trackId) {
  const now=Math.floor(Date.now()/1000);
  await db.batch([db.prepare("INSERT INTO play_events(user_id,track_id,played_at) VALUES(?,?,?)").bind(userId,trackId,now),db.prepare("UPDATE tracks SET play_count=play_count+1 WHERE id=? AND status='approved'").bind(trackId)]);
}
async function adminApi(request, env, auth, action) {
  if (!isAdmin(env,auth.userId)) return json(request,{error:"Admin huquqi talab qilinadi."},403);
  if (action === "pending") {
    const r=await env.DB.prepare("SELECT id,title,artist,album,duration,uploader_id,created_at,file_size FROM tracks WHERE status='pending' ORDER BY created_at ASC LIMIT 100").all(); return json(request,{items:r.results||[]});
  }
  if (action === "requests") { const r=await env.DB.prepare("SELECT s.*,u.username FROM search_requests s LEFT JOIN users u ON u.telegram_id=s.user_id WHERE s.status='open' ORDER BY s.created_at DESC LIMIT 100").all(); return json(request,{items:r.results||[]}); }
  if (action === "reports") { const r=await env.DB.prepare("SELECT r.*,t.title,t.artist FROM reports r JOIN tracks t ON t.id=r.track_id WHERE r.status='open' ORDER BY r.created_at DESC LIMIT 100").all(); return json(request,{items:r.results||[]}); }
  if (action === "stats") {
    const [tracks,users,pending,plays,popular,active]=await Promise.all([
      env.DB.prepare("SELECT COUNT(*) AS n FROM tracks WHERE status='approved'").first(),env.DB.prepare("SELECT COUNT(*) AS n FROM users").first(),env.DB.prepare("SELECT COUNT(*) AS n FROM tracks WHERE status='pending'").first(),env.DB.prepare("SELECT COUNT(*) AS n FROM play_events").first(),env.DB.prepare("SELECT id,title,artist,play_count FROM tracks WHERE status='approved' ORDER BY play_count DESC LIMIT 10").all(),env.DB.prepare("SELECT u.telegram_id,u.username,u.first_name,COUNT(p.id) AS plays FROM users u LEFT JOIN play_events p ON p.user_id=u.telegram_id GROUP BY u.telegram_id ORDER BY plays DESC LIMIT 10").all()
    ]); return json(request,{tracks:tracks?.n||0,users:users?.n||0,pending:pending?.n||0,plays:plays?.n||0,popular:popular.results||[],active:active.results||[]});
  }
  const b=auth.body;
  if (action === "approve") { if(!await rateLimit(env.DB,`admin:${auth.userId}`,60,60))return json(request,{error:"Juda ko‘p so‘rov."},429); try{return json(request,await approveTrack(env,String(b.trackId||""),auth.userId));}catch(e){return json(request,{error:e.message||"Tasdiqlash xatosi."},502);} }
  if (action === "reject") return json(request,await rejectTrack(env,String(b.trackId||"")));
  if (action === "remove") { const id=String(b.trackId||""); const t=await env.DB.prepare("SELECT channel_message_id,title FROM tracks WHERE id=? AND status='approved'").bind(id).first(); if(!t)return json(request,{error:"Trek topilmadi."},404); if(env.CHANNEL_ID&&t.channel_message_id)await botCall(env,"deleteMessage",{chat_id:env.CHANNEL_ID,message_id:t.channel_message_id}).catch(()=>{}); await env.DB.prepare("UPDATE tracks SET status='removed' WHERE id=?").bind(id).run(); return json(request,{ok:true}); }
  if (action === "close-request") { await env.DB.prepare("UPDATE search_requests SET status='closed' WHERE id=?").bind(String(b.id||"")).run(); return json(request,{ok:true}); }
  if (action === "resolve-report") {
    const report=await env.DB.prepare("SELECT r.track_id,t.channel_message_id FROM reports r JOIN tracks t ON t.id=r.track_id WHERE r.id=?").bind(String(b.id||"")).first();
    const status=b.removeTrack?"removed":"dismissed";
    await env.DB.prepare("UPDATE reports SET status=? WHERE id=?").bind(status,String(b.id||"")).run();
    if(b.removeTrack&&report){if(env.CHANNEL_ID&&report.channel_message_id)await botCall(env,"deleteMessage",{chat_id:env.CHANNEL_ID,message_id:report.channel_message_id}).catch(()=>{});await env.DB.prepare("UPDATE tracks SET status='removed' WHERE id=?").bind(report.track_id).run();}
    return json(request,{ok:true});
  }
  return json(request,{error:"Not found"},404);
}
export async function handleMusicApi(request, env, url) {
  if (url.pathname.startsWith("/api/music/stream/")) return streamResponse(request,env,url);
  if (!url.pathname.startsWith("/api/music/")) return null;
  if (request.method === "OPTIONS") return new Response(null,{status:204,headers:cors(request)});
  if (request.method !== "POST") return json(request,{error:"Method not allowed"},405);
  const auth=await authenticate(request,env); if(!auth)return json(request,{error:"Telegram sessiyasi yaroqsiz. Mini App’ni qayta oching."},401);
  const action=url.pathname.slice("/api/music/".length);
  if (action.startsWith("admin/")) return adminApi(request,env,auth,action.slice(6));
  if (!await rateLimit(env.DB,`api:${auth.userId}`,120,60)) return json(request,{error:"So‘rovlar limiti oshdi."},429);
  const b=auth.body;
  if (action === "me") return json(request,{user:{id:auth.userId,username:auth.user.username||null,firstName:auth.user.first_name||""},isAdmin:isAdmin(env,auth.userId)});
  if (action === "catalog") {
    const q=String(b.query||"").trim().slice(0,100); if(q&&!await rateLimit(env.DB,`search:${auth.userId}`,30,60))return json(request,{error:"Qidiruv limiti oshdi."},429);
    const items=await listTracks(env.DB,{userId:auth.userId,query:q,mode:b.mode||"recent",limit:b.limit||60});
    return json(request,{items});
  }
  if (action === "stream-url") {
    const trackId=String(b.trackId||""); const track=await env.DB.prepare("SELECT id,file_size FROM tracks WHERE id=? AND status='approved'").bind(trackId).first(); if(!track)return json(request,{error:"Trek topilmadi."},404);
    if(!await rateLimit(env.DB,`listen:${auth.userId}`,300,3600))return json(request,{error:"Tinglash limiti oshdi."},429);
    await addPlay(env.DB,auth.userId,trackId); return json(request,{url:await signedStreamUrl(request,env,trackId,auth.userId),maxDownloadBytes:MAX_BOT_DOWNLOAD,sourceSize:track.file_size||null});
  }
  if (action === "favorites") {
    const items=await listTracks(env.DB,{userId:auth.userId,onlyFavorites:true,limit:100}); return json(request,{items});
  }
  if (action === "recently-played") {
    const result=await env.DB.prepare("SELECT t.*, EXISTS(SELECT 1 FROM favorites f WHERE f.track_id=t.id AND f.user_id=?) AS is_favorite FROM tracks t JOIN (SELECT track_id,MAX(played_at) AS last_played FROM play_events WHERE user_id=? GROUP BY track_id) p ON p.track_id=t.id WHERE t.status='approved' ORDER BY p.last_played DESC LIMIT 12").bind(auth.userId,auth.userId).all();
    return json(request,{items:(result.results||[]).map(trackPublic)});
  }
  if (action === "recommendations") {
    const result=await env.DB.prepare("SELECT t.*, EXISTS(SELECT 1 FROM favorites f WHERE f.track_id=t.id AND f.user_id=?) AS is_favorite FROM tracks t WHERE t.status='approved' AND NOT EXISTS(SELECT 1 FROM play_events p WHERE p.track_id=t.id AND p.user_id=?) ORDER BY t.play_count DESC,t.created_at DESC LIMIT 8").bind(auth.userId,auth.userId).all();
    const fresh=(result.results||[]).map(trackPublic);
    return json(request,{items:fresh.length?fresh:await listTracks(env.DB,{userId:auth.userId,mode:"popular",limit:8})});
  }
  if (action === "favorite-toggle") {
    const id=String(b.trackId||""); const track=await env.DB.prepare("SELECT id FROM tracks WHERE id=? AND status='approved'").bind(id).first(); if(!track)return json(request,{error:"Trek topilmadi."},404);
    const old=await env.DB.prepare("SELECT 1 AS yes FROM favorites WHERE user_id=? AND track_id=?").bind(auth.userId,id).first();
    if(old)await env.DB.prepare("DELETE FROM favorites WHERE user_id=? AND track_id=?").bind(auth.userId,id).run(); else await env.DB.prepare("INSERT OR IGNORE INTO favorites(user_id,track_id,created_at) VALUES(?,?,?)").bind(auth.userId,id,Math.floor(Date.now()/1000)).run();
    return json(request,{favorite:!old});
  }
  if (action === "playlists") {
    const op=String(b.op||"list");
    if(op==="list"){const r=await env.DB.prepare("SELECT p.id,p.title,p.created_at,COUNT(pt.track_id) AS track_count FROM playlists p LEFT JOIN playlist_tracks pt ON pt.playlist_id=p.id WHERE p.user_id=? GROUP BY p.id ORDER BY p.created_at DESC").bind(auth.userId).all();return json(request,{items:r.results||[]});}
    if(op==="create"){const title=String(b.title||"").trim().slice(0,60);if(!title)return json(request,{error:"Playlist nomini kiriting."},400);const id=crypto.randomUUID();await env.DB.prepare("INSERT INTO playlists(id,user_id,title,created_at) VALUES(?,?,?,?)").bind(id,auth.userId,title,Math.floor(Date.now()/1000)).run();return json(request,{id,title});}
    if(op==="tracks"){const id=String(b.playlistId||"");const own=await env.DB.prepare("SELECT id FROM playlists WHERE id=? AND user_id=?").bind(id,auth.userId).first();if(!own)return json(request,{error:"Playlist topilmadi."},404);return json(request,{items:await listTracks(env.DB,{userId:auth.userId,playlistId:id,mode:"playlist",limit:100})});}
    if(op==="add"||op==="remove"){const playlistId=String(b.playlistId||""),trackId=String(b.trackId||"");const own=await env.DB.prepare("SELECT id FROM playlists WHERE id=? AND user_id=?").bind(playlistId,auth.userId).first();if(!own)return json(request,{error:"Playlist topilmadi."},404);if(op==="add"){const mx=await env.DB.prepare("SELECT COALESCE(MAX(position),-1)+1 AS p FROM playlist_tracks WHERE playlist_id=?").bind(playlistId).first();await env.DB.prepare("INSERT OR IGNORE INTO playlist_tracks(playlist_id,track_id,position,created_at) SELECT ?,id,?,? FROM tracks WHERE id=? AND status='approved'").bind(playlistId,mx?.p||0,Math.floor(Date.now()/1000),trackId).run();}else await env.DB.prepare("DELETE FROM playlist_tracks WHERE playlist_id=? AND track_id=?").bind(playlistId,trackId).run();return json(request,{ok:true});}
    if(op==="delete"){await env.DB.prepare("DELETE FROM playlists WHERE id=? AND user_id=?").bind(String(b.playlistId||""),auth.userId).run();return json(request,{ok:true});}
  }
  if (action === "search-request") {
    const query=String(b.query||"").trim().slice(0,160);if(query.length<2)return json(request,{error:"Kamida 2 ta belgi kiriting."},400);if(!await rateLimit(env.DB,`request:${auth.userId}`,5,3600))return json(request,{error:"Bir soatda 5 ta so‘rov yuborish mumkin."},429);const id=crypto.randomUUID();await env.DB.prepare("INSERT INTO search_requests(id,user_id,query,status,created_at) VALUES(?,?,?,'open',?)").bind(id,auth.userId,query,Math.floor(Date.now()/1000)).run();return json(request,{ok:true});
  }
  if (action === "report") {
    const trackId=String(b.trackId||""),reason=String(b.reason||"").trim().slice(0,500);if(!reason)return json(request,{error:"Shikoyat sababini kiriting."},400);if(!await rateLimit(env.DB,`report:${auth.userId}`,5,86400))return json(request,{error:"Kunlik shikoyat limiti oshdi."},429);const id=crypto.randomUUID();const r=await env.DB.prepare("INSERT INTO reports(id,user_id,track_id,reason,status,created_at) SELECT ?,?,?,?,'open',? WHERE EXISTS(SELECT 1 FROM tracks WHERE id=? AND status='approved')").bind(id,auth.userId,trackId,reason,Math.floor(Date.now()/1000),trackId).run();if(!Number(r?.meta?.changes||0))return json(request,{error:"Trek topilmadi."},404);return json(request,{ok:true});
  }
  return json(request,{error:"Not found"},404);
}
async function streamResponse(request,env,url) {
  const match=url.pathname.match(/^\/api\/music\/stream\/([\w-]+)$/);if(!match)return text("Not found",404);
  const trackId=decodeURIComponent(match[1]),userId=url.searchParams.get("u")||"",expiry=Number(url.searchParams.get("e")),sig=url.searchParams.get("s")||"";const now=Math.floor(Date.now()/1000);
  if(!env.BOT_TOKEN||!userId||!Number.isSafeInteger(expiry)||expiry<now||expiry>now+660)return text("Playback authorization expired",401);
  const expected=b64url(await hmac(encoder.encode(env.STREAM_SECRET||env.BOT_TOKEN),`${trackId}.${userId}.${expiry}`));if(!safeEqual(sig,expected))return text("Playback authorization invalid",401);
  const track=await env.DB.prepare("SELECT file_id,file_size,mime_type,title FROM tracks WHERE id=? AND status='approved'").bind(trackId).first();if(!track)return text("Track not found",404);
  try {
    const meta=await botCall(env,"getFile",{file_id:track.file_id});const size=Number(meta.file_size||track.file_size||0);
    if(size>MAX_BOT_DOWNLOAD)return text("Telegram’s standard Bot API download is limited to 20 MB. This track is stored in Telegram but cannot be streamed through this Worker configuration. Use a local Bot API server or a different authorized streaming source.",413,{"Content-Type":"text/plain; charset=utf-8","Access-Control-Allow-Origin":"*"});
    const upstreamHeaders=new Headers();const range=request.headers.get("Range");if(range)upstreamHeaders.set("Range",range);
    const upstream=await fetch(`${FILE_API}${env.BOT_TOKEN}/${meta.file_path}`,{headers:upstreamHeaders,redirect:"follow"});
    if(!upstream.ok)return text("Telegram could not provide this audio file.",upstream.status,{"Access-Control-Allow-Origin":"*"});
    const headers=new Headers({"Content-Type":track.mime_type||upstream.headers.get("Content-Type")||"audio/mpeg","Cache-Control":"private, no-store","Accept-Ranges":upstream.headers.get("Accept-Ranges")||"bytes","Access-Control-Allow-Origin":"*","Access-Control-Expose-Headers":"Content-Length, Content-Range, Accept-Ranges","X-Content-Type-Options":"nosniff","Content-Disposition":"inline"});
    for(const h of ["Content-Length","Content-Range"])if(upstream.headers.has(h))headers.set(h,upstream.headers.get(h));
    if(!upstream.headers.has("Content-Type")&&track.mime_type)headers.set("Content-Type",track.mime_type);
    return new Response(upstream.body,{status:upstream.status,headers});
  } catch(e){return text("Audio stream is temporarily unavailable.",502,{"Access-Control-Allow-Origin":"*"});}
}
