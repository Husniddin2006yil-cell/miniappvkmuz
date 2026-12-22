-- Compatibility bridge from this repository's original 0002_music_platform schema
-- to the v2 integer-ID music schema. Existing tables are renamed, not deleted;
-- Stars tables are not altered. All original music rows remain in legacy_* tables.

ALTER TABLE tracks RENAME TO legacy_tracks_v1;
ALTER TABLE favorites RENAME TO legacy_favorites_v1;
ALTER TABLE playlists RENAME TO legacy_playlists_v1;
ALTER TABLE playlist_tracks RENAME TO legacy_playlist_tracks_v1;

CREATE TABLE IF NOT EXISTS tracks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  file_unique_id TEXT NOT NULL UNIQUE,
  file_id TEXT NOT NULL,
  title TEXT NOT NULL,
  performer TEXT NOT NULL DEFAULT '',
  duration INTEGER NOT NULL DEFAULT 0,
  file_size INTEGER,
  mime_type TEXT,
  search_text TEXT NOT NULL,
  channel_id TEXT,
  message_id INTEGER,
  added_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tracks_added ON tracks (added_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS track_covers (
  track_id INTEGER PRIMARY KEY,
  thumb_file_id TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS favorites (
  tg_user_id TEXT NOT NULL,
  track_id INTEGER NOT NULL,
  added_at INTEGER NOT NULL,
  PRIMARY KEY (tg_user_id, track_id)
);
CREATE INDEX IF NOT EXISTS idx_favorites_user_added ON favorites (tg_user_id, added_at DESC);

CREATE TABLE IF NOT EXISTS playlists (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tg_user_id TEXT NOT NULL,
  name TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_playlists_user ON playlists (tg_user_id, id DESC);

CREATE TABLE IF NOT EXISTS playlist_tracks (
  playlist_id INTEGER NOT NULL,
  track_id INTEGER NOT NULL,
  added_at INTEGER NOT NULL,
  PRIMARY KEY (playlist_id, track_id)
);

CREATE TABLE IF NOT EXISTS user_settings (
  tg_user_id TEXT PRIMARY KEY,
  lang TEXT NOT NULL CHECK (lang IN ('ru', 'en', 'uz')),
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS play_log (
  tg_user_id TEXT NOT NULL,
  day INTEGER NOT NULL,
  track_id INTEGER NOT NULL,
  PRIMARY KEY (tg_user_id, day, track_id)
);
CREATE INDEX IF NOT EXISTS idx_play_log_day ON play_log (day);

CREATE TABLE IF NOT EXISTS music_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tg_user_id TEXT NOT NULL,
  query TEXT NOT NULL,
  norm_query TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done')),
  track_id INTEGER,
  created_at INTEGER NOT NULL,
  fulfilled_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_requests_user_created ON music_requests (tg_user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_requests_status ON music_requests (status, id DESC);

CREATE TABLE IF NOT EXISTS audio_submissions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tg_user_id TEXT NOT NULL,
  chat_id TEXT NOT NULL,
  file_id TEXT NOT NULL,
  file_unique_id TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  performer TEXT NOT NULL DEFAULT '',
  duration INTEGER NOT NULL DEFAULT 0,
  file_size INTEGER,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  track_id INTEGER,
  decided_by TEXT,
  created_at INTEGER NOT NULL,
  decided_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_submissions_user_created ON audio_submissions (tg_user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_submissions_unique ON audio_submissions (file_unique_id, status);

-- Only approved tracks enter the public v2 catalog. All rows, including pending or
-- rejected tracks, remain untouched in legacy_tracks_v1 for recovery/audit.
INSERT INTO tracks (file_unique_id, file_id, title, performer, duration, file_size, mime_type, search_text, channel_id, message_id, added_at)
SELECT file_unique_id, file_id, title, artist, COALESCE(duration, 0), file_size, mime_type,
       CASE WHEN trim(search_norm) <> '' THEN lower(replace(search_norm, 'ё', 'е'))
            ELSE lower(replace(trim(COALESCE(artist, '') || ' ' || title || ' ' || COALESCE(album, '')), 'ё', 'е')) END,
       NULL, channel_message_id, COALESCE(approved_at, created_at)
FROM legacy_tracks_v1
WHERE status = 'approved'
ORDER BY created_at, id;

CREATE TABLE IF NOT EXISTS legacy_track_map_v1 (
  legacy_track_id TEXT PRIMARY KEY,
  track_id INTEGER NOT NULL UNIQUE
);
INSERT INTO legacy_track_map_v1 (legacy_track_id, track_id)
SELECT old.id, current.id
FROM legacy_tracks_v1 old
JOIN tracks current ON current.file_unique_id = old.file_unique_id
WHERE old.status = 'approved';

-- Move old favorites to their corresponding v2 track IDs; source rows stay archived.
INSERT OR IGNORE INTO favorites (tg_user_id, track_id, added_at)
SELECT old.user_id, map.track_id, old.created_at
FROM legacy_favorites_v1 old
JOIN legacy_track_map_v1 map ON map.legacy_track_id = old.track_id;

-- Preserve old playlist IDs in a mapping table, then copy playlist contents.
CREATE TABLE IF NOT EXISTS legacy_playlist_map_v1 (
  legacy_playlist_id TEXT PRIMARY KEY,
  playlist_id INTEGER NOT NULL UNIQUE
);
INSERT INTO legacy_playlist_map_v1 (legacy_playlist_id, playlist_id)
SELECT id, ROW_NUMBER() OVER (ORDER BY created_at, id)
FROM legacy_playlists_v1;
INSERT INTO playlists (id, tg_user_id, name, created_at)
SELECT map.playlist_id, old.user_id, old.title, old.created_at
FROM legacy_playlists_v1 old
JOIN legacy_playlist_map_v1 map ON map.legacy_playlist_id = old.id;
INSERT OR IGNORE INTO playlist_tracks (playlist_id, track_id, added_at)
SELECT pm.playlist_id, tm.track_id, old.created_at
FROM legacy_playlist_tracks_v1 old
JOIN legacy_playlist_map_v1 pm ON pm.legacy_playlist_id = old.playlist_id
JOIN legacy_track_map_v1 tm ON tm.legacy_track_id = old.track_id;

-- Carry open and completed old song requests into the v2 request list.
INSERT INTO music_requests (tg_user_id, query, norm_query, status, created_at, fulfilled_at)
SELECT user_id, query, lower(replace(trim(query), 'ё', 'е')),
       CASE WHEN status = 'open' THEN 'open' ELSE 'done' END,
       created_at, CASE WHEN status = 'fulfilled' THEN created_at ELSE NULL END
FROM search_requests;

-- The v2 free-listening counter stores unique tracks per UTC day.
INSERT OR IGNORE INTO play_log (tg_user_id, day, track_id)
SELECT old.user_id, CAST(old.played_at / 86400 AS INTEGER), map.track_id
FROM play_events old
JOIN legacy_track_map_v1 map ON map.legacy_track_id = old.track_id;
