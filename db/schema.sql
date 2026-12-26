-- MTVS 2027 - schema PostgreSQL
-- Thuật ngữ theo Điều lệ 2.1: Set đấu (sets) > Trận đấu (matches) > Ván đấu (tỉ số trong matches)
-- Mọi mốc giờ dùng TIMESTAMPTZ; hiển thị theo Asia/Ho_Chi_Minh.

-- 1. TÀI KHOẢN BAN TỔ CHỨC & NGƯỜI CHƠI
-- Chỉ staff/admin có tài khoản. Admin thêm discord_id vào đây trước, người đó mới đăng nhập được.
-- Người chơi KHÔNG có tài khoản; mọi dữ liệu của họ do Ban Tổ chức nhập.
-- Danh tính và độ tuổi do team kiểm tra bên ngoài; database không lưu họ tên thật, ngày sinh, giấy tờ.
CREATE TABLE users (
  id           INT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  discord_id   TEXT NOT NULL UNIQUE,
  discord_name TEXT NOT NULL,
  role         TEXT NOT NULL CHECK (role IN ('staff','admin')),
  is_active    BOOLEAN NOT NULL DEFAULT true,  -- tắt khi rời Ban Tổ chức, giữ lại nhật ký
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,              -- chỉ lưu bản băm của cookie
  user_id    INT NOT NULL REFERENCES users ON DELETE CASCADE,
  expires_at TIMESTAMPTZ NOT NULL
);
CREATE TABLE players (                      -- hồ sơ thi đấu
  id          INT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id     INT UNIQUE REFERENCES users ON DELETE SET NULL, -- chỉ điền nếu người chơi cũng là staff/admin
  discord_name TEXT,                        -- để liên hệ; không hiện công khai
  game_name   TEXT NOT NULL,
  tetrio_id   TEXT UNIQUE,                  -- id cố định, không đổi khi đổi username
  tetrio_name TEXT,
  jstris_name TEXT
);
CREATE UNIQUE INDEX players_game_name_uq ON players (lower(game_name));

-- 2. MÙA GIẢI & GIẢI ĐẤU
CREATE TABLE seasons (
  id   INT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name TEXT NOT NULL UNIQUE
);
CREATE TABLE rulesets (
  code     TEXT PRIMARY KEY,
  name     TEXT NOT NULL,
  settings JSONB NOT NULL DEFAULT '{}'
);
CREATE TABLE tournaments (
  id             INT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  season_id      INT NOT NULL REFERENCES seasons,
  slug           TEXT NOT NULL UNIQUE,
  name           TEXT NOT NULL,
  kind           TEXT NOT NULL CHECK (kind IN ('cup','open','final')),
  ruleset_code   TEXT REFERENCES rulesets,  -- NULL ở Chung kết: ruleset do cấm - chọn
  seed_source_id INT REFERENCES tournaments,-- "giải đấu tích điểm kế trước" (Điều 3.1.1)
  published_at   TIMESTAMPTZ,
  reg_opens_at   TIMESTAMPTZ,
  reg_closes_at  TIMESTAMPTZ,
  starts_at      TIMESTAMPTZ,
  status         TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','published','registration','checkin','running','finished','cancelled')),
  CHECK (kind = 'final' OR ruleset_code IS NOT NULL),
  CHECK (reg_opens_at < reg_closes_at AND reg_closes_at <= starts_at),
  CHECK (published_at <= starts_at - INTERVAL '7 days'),                  -- Điều 6.2
  CHECK (kind <> 'open' OR reg_opens_at <= starts_at - INTERVAL '72 hours') -- Điều 3.1.2
);
CREATE TABLE point_rules (                  -- bảng điểm Điều 3.2
  tournament_id INT NOT NULL REFERENCES tournaments ON DELETE CASCADE,
  rank_from     INT NOT NULL CHECK (rank_from > 0),
  rank_to       INT NOT NULL,
  points        INT NOT NULL CHECK (points >= 0),
  PRIMARY KEY (tournament_id, rank_from),
  CHECK (rank_to >= rank_from)
);
CREATE TABLE tournament_staff (
  tournament_id INT NOT NULL REFERENCES tournaments ON DELETE CASCADE,
  user_id       INT NOT NULL REFERENCES users,
  duty          TEXT NOT NULL CHECK (duty IN ('head','referee','caster','stream')),
  PRIMARY KEY (tournament_id, user_id, duty)
);
CREATE TABLE registrations (
  id            INT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tournament_id INT NOT NULL REFERENCES tournaments,
  player_id     INT NOT NULL REFERENCES players,
  game_name     TEXT NOT NULL,              -- chốt tên lúc đăng ký (Điều 5.5)
  status        TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','approved','checked_in','no_show','withdrawn','disqualified')),
  checked_in_at TIMESTAMPTZ,
  tr            NUMERIC(8,2),               -- ảnh chụp TR/RD để xếp seed
  rd            NUMERIC(6,2),
  rating_at     TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tournament_id, player_id)
);

-- 3. THI ĐẤU
CREATE TABLE stages (
  id            INT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tournament_id INT NOT NULL REFERENCES tournaments,
  position      INT NOT NULL,
  name          TEXT NOT NULL,
  format        TEXT NOT NULL CHECK (format IN ('double_elim','single_elim','random_single_elim','swiss')),
  status        TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','running','finished')),
  UNIQUE (tournament_id, position)
);
CREATE TABLE stage_entries (
  id              INT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  stage_id        INT NOT NULL REFERENCES stages ON DELETE CASCADE,
  registration_id INT NOT NULL REFERENCES registrations,
  seed            INT CHECK (seed > 0),
  pool            CHAR(1),                  -- A/B ở Chung kết (Điều 4.1)
  UNIQUE (stage_id, registration_id),
  UNIQUE (stage_id, seed),
  UNIQUE (stage_id, id)                     -- để sets tham chiếu đúng vòng
);
CREATE TABLE sets (
  id              INT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  stage_id        INT NOT NULL REFERENCES stages ON DELETE CASCADE,
  code            TEXT NOT NULL,            -- "MÃ TRẬN ĐẤU" (Điều 6.3)
  bracket         TEXT NOT NULL CHECK (bracket IN ('upper','lower','grand_final','swiss')),
  round           INT NOT NULL,
  entry1_id       INT,
  entry2_id       INT,
  matches_to_win  INT NOT NULL DEFAULT 1,   -- 1 trận, Bo3 = 2, Bo5 = 3
  first_to        INT NOT NULL,             -- FT7, FT11, FT15...
  win_by          INT NOT NULL DEFAULT 1,   -- 2 cho "FT15+2"
  score1          INT NOT NULL DEFAULT 0,
  score2          INT NOT NULL DEFAULT 0,
  winner_id       INT,
  outcome         TEXT CHECK (outcome IN ('played','bye','forfeit','decided')),
  status          TEXT NOT NULL DEFAULT 'waiting'
    CHECK (status IN ('waiting','ready','live','disputed','postponed','confirmed','cancelled')),
  winner_to_set   INT REFERENCES sets, winner_to_slot INT CHECK (winner_to_slot IN (1,2)),
  loser_to_set    INT REFERENCES sets, loser_to_slot  INT CHECK (loser_to_slot IN (1,2)),
  referee_id      INT REFERENCES users,
  scheduled_at    TIMESTAMPTZ,
  confirmed_at    TIMESTAMPTZ,
  confirmed_by    INT REFERENCES users,
  UNIQUE (stage_id, code),
  FOREIGN KEY (stage_id, entry1_id) REFERENCES stage_entries (stage_id, id),
  FOREIGN KEY (stage_id, entry2_id) REFERENCES stage_entries (stage_id, id),
  CHECK (entry1_id <> entry2_id),
  CHECK (winner_id IS NULL OR winner_id IN (entry1_id, entry2_id)),
  CHECK (status <> 'confirmed' OR (winner_id IS NOT NULL AND outcome IS NOT NULL AND confirmed_at IS NOT NULL))
);
CREATE TABLE matches (
  id           INT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  set_id       INT NOT NULL REFERENCES sets ON DELETE CASCADE,
  number       INT NOT NULL,
  ruleset_code TEXT NOT NULL REFERENCES rulesets,
  score1       INT NOT NULL CHECK (score1 >= 0),  -- số Ván thắng
  score2       INT NOT NULL CHECK (score2 >= 0),
  is_void      BOOLEAN NOT NULL DEFAULT false,    -- huỷ và đánh lại (Điều 7.1)
  replay_url   TEXT,
  CHECK (score1 <> score2 OR is_void)
);
CREATE UNIQUE INDEX matches_number_uq ON matches (set_id, number) WHERE NOT is_void;
CREATE TABLE draft_actions (                -- cấm - chọn ruleset (Điều 4.3)
  set_id       INT NOT NULL REFERENCES sets ON DELETE CASCADE,
  step         INT NOT NULL,
  action       TEXT NOT NULL CHECK (action IN ('ban','pick','decider')),
  entry_id     INT REFERENCES stage_entries,
  ruleset_code TEXT NOT NULL REFERENCES rulesets,
  PRIMARY KEY (set_id, step),
  UNIQUE (set_id, ruleset_code)
);
CREATE TABLE disputes (
  id          INT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  set_id      INT NOT NULL REFERENCES sets,
  player_id   INT NOT NULL REFERENCES players, -- người khiếu nại
  recorded_by INT NOT NULL REFERENCES users,   -- staff ghi nhận
  reason      TEXT NOT NULL,
  resolution  TEXT CHECK (resolution IN ('replay','result_stands','decided','rejected')),
  note        TEXT,
  opened_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  resolved_at TIMESTAMPTZ,
  resolved_by INT REFERENCES users
);

-- 4. THỨ HẠNG & ĐIỂM MÙA GIẢI
CREATE TABLE placements (
  tournament_id INT NOT NULL REFERENCES tournaments,
  player_id     INT NOT NULL REFERENCES players,
  rank_from     INT NOT NULL,
  rank_to       INT NOT NULL,
  sets_played   INT NOT NULL DEFAULT 0,     -- không tính bye / bỏ cuộc
  points        INT NOT NULL DEFAULT 0,     -- chép từ point_rules lúc chốt giải
  PRIMARY KEY (tournament_id, player_id),
  CHECK (rank_to >= rank_from)
);
CREATE TABLE point_adjustments (
  id         INT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  season_id  INT NOT NULL REFERENCES seasons,
  player_id  INT NOT NULL REFERENCES players,
  delta      INT NOT NULL,
  reason     TEXT NOT NULL,
  created_by INT NOT NULL REFERENCES users,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE VIEW season_standings AS
WITH base AS (
  SELECT t.season_id, p.player_id, SUM(p.points) AS pts, MIN(p.rank_from) AS best_rank,
         COUNT(*) FILTER (WHERE p.rank_from = 1 AND t.kind = 'cup') AS cup_titles,
         SUM(p.sets_played) AS sets_played
  FROM placements p JOIN tournaments t ON t.id = p.tournament_id
  WHERE t.kind <> 'final' AND t.status = 'finished'
  GROUP BY t.season_id, p.player_id
), adj AS (
  SELECT season_id, player_id, SUM(delta) AS delta FROM point_adjustments GROUP BY season_id, player_id
)
SELECT b.season_id, b.player_id, b.pts + COALESCE(a.delta, 0) AS points, b.best_rank, b.cup_titles,
       RANK() OVER (PARTITION BY b.season_id ORDER BY b.pts + COALESCE(a.delta, 0) DESC) AS rank
FROM base b LEFT JOIN adj a USING (season_id, player_id)
WHERE b.sets_played > 0;                    -- Điều 3.1.1: đã đấu ít nhất 1 trận trong mùa

-- 5. KỶ LUẬT & NHẬT KÝ (đình chỉ, cấm thi đấu do team quản lý bên ngoài)
CREATE TABLE sanctions (
  id            INT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  player_id     INT NOT NULL REFERENCES players,
  season_id     INT NOT NULL REFERENCES seasons,
  tournament_id INT REFERENCES tournaments,
  set_id        INT REFERENCES sets,
  kind          TEXT NOT NULL CHECK (kind IN ('warning','void_result','match_loss','set_loss','prize_cut','disqualified')),
  public_note   TEXT NOT NULL,              -- Điều 8.1: quyết định phải công khai
  decided_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  status        TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','deferred','reduced','revoked')),
  issued_by     INT NOT NULL REFERENCES users
);
CREATE TABLE appeals (                      -- nội dung KHÔNG công khai (Điều 8.4)
  id          INT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  sanction_id INT NOT NULL REFERENCES sanctions,
  statement   TEXT NOT NULL,
  third_party TEXT,
  recorded_by INT NOT NULL REFERENCES users,
  outcome     TEXT CHECK (outcome IN ('increase','uphold','defer','reduce','revoke')),
  opened_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  closed_at   TIMESTAMPTZ
);
CREATE TABLE audit_log (
  id       BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id  INT REFERENCES users,
  action   TEXT NOT NULL,
  target   TEXT NOT NULL,
  detail   JSONB NOT NULL DEFAULT '{}',
  at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX ON registrations (player_id);
CREATE INDEX ON sets (stage_id, status);
CREATE INDEX ON placements (player_id);
CREATE INDEX ON sanctions (player_id, status);

-- 6. DỮ LIỆU KHỞI TẠO MÙA 2027
INSERT INTO seasons (name) VALUES ('2027');
INSERT INTO rulesets (code, name) VALUES
 ('standoff','Standoff'),('surge','Surge'),('bombs','Bombs'),('slam','Slam'),('old_school','Old-school');
INSERT INTO tournaments (season_id, slug, name, kind, ruleset_code) VALUES
 (1,'cup-dong-2027','MTVS 2027 - Cúp Mùa Đông','cup','standoff'),
 (1,'vtf-2027','Vietnam Tetris Festival - Modern Division','open','surge'),
 (1,'cup-xuan-2027','MTVS 2027 - Cúp Mùa Xuân','cup','bombs'),
 (1,'cup-he-2027','MTVS 2027 - Cúp Mùa Hè','cup','slam'),
 (1,'summer-showdown-2027','Summer Showdown - Modern Division','open','old_school'),
 (1,'chung-ket-2027','MTVS 2027 - Chung kết Mùa giải','final',NULL);
INSERT INTO point_rules (tournament_id, rank_from, rank_to, points)
SELECT t.id, r.a, r.b, r.p[t.id]
FROM tournaments t CROSS JOIN (VALUES
  (1,1,  ARRAY[25,30,30,35,35]), (2,2,  ARRAY[20,20,25,30,32]),
  (3,3,  ARRAY[15,14,20,25,24]), (4,4,  ARRAY[10,14,15,20,24]),
  (5,6,  ARRAY[8,6,12,16,16]),   (7,8,  ARRAY[6,6,9,12,16]),
  (9,12, ARRAY[4,4,6,8,8]),      (13,16,ARRAY[2,4,3,6,8])) AS r(a,b,p)
WHERE t.kind <> 'final';