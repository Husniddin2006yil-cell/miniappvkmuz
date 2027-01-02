// Статистика для админа и данные вкладки «Семья» (серия дней). Только агрегаты, без личных данных.
const DAY = 86_400;
export const STREAK_DAYS = 7;
export const STREAK_REWARD_DAYS = 2;
const EVENTS = new Set(["premium_view", "premium_sheet", "premium_plan_click", "invite_share", "family_view", "search_miss", "year_open", "client_error", "onboard_done", "onboard_skip", "a2hs_shown", "a2hs_click"]);

export const dayNumber = (seconds = Math.floor(Date.now() / 1000)) => Math.floor(seconds / DAY);

export async function recordActivity(env, userId) {
  await env.DB.prepare("INSERT OR IGNORE INTO user_activity (day, tg_user_id) VALUES (?, ?)").bind(dayNumber(), String(userId)).run();
}

const cleanQuery = value => String(value || "").toLowerCase().replace(/\s+/g, " ").trim().slice(0, 60);

export async function trackEvent(env, userId, body) {
  const name = String(body?.event || "");
  if (!EVENTS.has(name)) return { ok: false };
  const day = dayNumber();
  if (name === "search_miss") {
    const query = cleanQuery(body.query);
    if (query.length < 2) return { ok: false };
    await env.DB.prepare("INSERT INTO missed_queries (day, query, n) VALUES (?, ?, 1) ON CONFLICT(day, query) DO UPDATE SET n = n + 1").bind(day, query).run();
    return { ok: true };
  }
  await env.DB.prepare("INSERT INTO event_counts (day, name, n) VALUES (?, ?, 1) ON CONFLICT(day, name) DO UPDATE SET n = n + 1").bind(day, name).run();
  return { ok: true };
}

export async function adminTrends(env, days = 14) {
  const today = dayNumber();
  const from = today - days + 1;
  const since7 = today - 6;
  const sinceSec = Math.floor(Date.now() / 1000) - 7 * DAY;
  const [active, fresh, tracks, artists, events, missed, paid] = await Promise.all([
    env.DB.prepare("SELECT day AS d, COUNT(*) AS n FROM user_activity WHERE day >= ? GROUP BY day").bind(from).all(),
    env.DB.prepare("SELECT CAST(first_seen / 86400 AS INTEGER) AS d, COUNT(*) AS n FROM app_users WHERE first_seen >= ? GROUP BY d").bind(from * DAY).all(),
    env.DB.prepare("SELECT t.id AS id, t.title AS title, t.performer AS performer, COUNT(*) AS n FROM listen_events e JOIN tracks t ON t.id = e.track_id WHERE e.played_at > ? AND t.hidden = 0 GROUP BY t.id ORDER BY n DESC, t.id LIMIT 10").bind(sinceSec).all(),
    env.DB.prepare("SELECT t.performer AS name, COUNT(*) AS n FROM listen_events e JOIN tracks t ON t.id = e.track_id WHERE e.played_at > ? AND t.performer <> '' AND t.hidden = 0 GROUP BY t.performer ORDER BY n DESC, t.performer LIMIT 10").bind(sinceSec).all(),
    env.DB.prepare("SELECT name, SUM(n) AS n FROM event_counts WHERE day >= ? GROUP BY name").bind(since7).all(),
    env.DB.prepare("SELECT query, SUM(n) AS n FROM missed_queries WHERE day >= ? GROUP BY query ORDER BY n DESC, query LIMIT 15").bind(since7).all(),
    env.DB.prepare("SELECT (SELECT COUNT(*) FROM pack_payments WHERE paid_at > ?1) + (SELECT COUNT(*) FROM payments WHERE paid_at > ?1) AS n").bind(sinceSec).first(),
  ]);
  const byDay = rows => new Map((rows.results || []).map(row => [Number(row.d), Number(row.n)]));
  const activeMap = byDay(active);
  const freshMap = byDay(fresh);
  const series = [];
  for (let d = from; d <= today; d++) series.push({ day: d, active: activeMap.get(d) || 0, fresh: freshMap.get(d) || 0 });
  const retention = {};
  for (const k of [1, 7, 30]) {
    const row = await env.DB.prepare(
      `SELECT COUNT(*) AS n, COALESCE(SUM(EXISTS(SELECT 1 FROM user_activity a WHERE a.tg_user_id = u.tg_user_id AND a.day = CAST(u.first_seen / 86400 AS INTEGER) + ?1)), 0) AS kept
       FROM app_users u WHERE CAST(u.first_seen / 86400 AS INTEGER) BETWEEN ?2 AND ?3`
    ).bind(k, today - k - 13, today - k).first();
    const n = Number(row?.n || 0);
    const kept = Number(row?.kept || 0);
    retention[`d${k}`] = { n, kept, rate: n ? Math.round((kept / n) * 100) : null };
  }
  const funnel = Object.fromEntries((events.results || []).map(row => [row.name, Number(row.n)]));
  return {
    series,
    retention,
    topTracks: (tracks.results || []).map(r => ({ id: Number(r.id), title: r.title, performer: r.performer, plays: Number(r.n) })),
    topArtists: (artists.results || []).map(r => ({ name: r.name, plays: Number(r.n) })),
    funnel: {
      premiumView: funnel.premium_view || 0,
      premiumSheet: funnel.premium_sheet || 0,
      planClick: funnel.premium_plan_click || 0,
      paid: Number(paid?.n || 0),
      inviteShare: funnel.invite_share || 0,
      familyView: funnel.family_view || 0,
      clientErrors: funnel.client_error || 0,
      onboardDone: funnel.onboard_done || 0,
      onboardSkip: funnel.onboard_skip || 0,
    },
    missed: (missed.results || []).map(r => ({ query: r.query, count: Number(r.n) })),
  };
}

export async function streakInfo(env, userId) {
  const today = dayNumber();
  const rows = await env.DB.prepare("SELECT day FROM user_activity WHERE tg_user_id = ? AND day > ? ORDER BY day DESC").bind(String(userId), today - 400).all();
  const days = new Set((rows.results || []).map(r => Number(r.day)));
  let cursor = days.has(today) ? today : days.has(today - 1) ? today - 1 : null;
  let current = 0;
  const end = cursor;
  while (cursor !== null && days.has(cursor)) { current++; cursor--; }
  const milestone = Math.floor(current / STREAK_DAYS);
  const startDay = end === null ? null : end - current + 1;
  let canClaim = false;
  if (milestone >= 1) {
    const claimed = await env.DB.prepare("SELECT 1 AS ok FROM premium_grants WHERE source = 'pack' AND ref = ?").bind(`streak:${userId}:${startDay}:${milestone}`).first();
    canClaim = !claimed;
  }
  return { current, milestone, startDay, canClaim, goal: STREAK_DAYS, rewardDays: STREAK_REWARD_DAYS, intoWeek: current % STREAK_DAYS };
}

export async function claimStreak(env, userId, grantPremiumDays) {
  const info = await streakInfo(env, userId);
  if (!info.canClaim) return { granted: false, ...info };
  const granted = await grantPremiumDays(env, String(userId), STREAK_REWARD_DAYS, "pack", `streak:${userId}:${info.startDay}:${info.milestone}`);
  return { ...(await streakInfo(env, userId)), granted, days: granted ? STREAK_REWARD_DAYS : 0 };
}
