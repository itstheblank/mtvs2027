// API công khai: lịch giải, chi tiết giải, bảng Điểm Mùa Giải. Không cần đăng nhập.
// Chỉ trả về dữ liệu được phép công khai: KHÔNG có discord_name, TR/RD hay đơn chưa duyệt.
import { Router } from 'express';
import { query } from '../db.js';
import { HttpError } from '../errors.js';

export const publicRoutes = Router();

// Giải còn ở bản nháp vẫn hiện tên và ruleset, nhưng giấu ngày giờ cho tới khi admin công bố.
const TOURNAMENT = `
    t.id, t.slug, t.name, t.kind, t.status, r.name AS ruleset,
    CASE WHEN t.status <> 'draft' THEN t.reg_opens_at END AS reg_opens_at,
    CASE WHEN t.status <> 'draft' THEN t.reg_closes_at END AS reg_closes_at,
    CASE WHEN t.status <> 'draft' THEN t.starts_at END AS starts_at`;

publicRoutes.get('/tournaments', async (req, res) => {
    const { rows } = await query(
        `SELECT ${TOURNAMENT} FROM tournaments t LEFT JOIN rulesets r ON r.code = t.ruleset_code
     WHERE t.season_id = (SELECT max(id) FROM seasons) ORDER BY t.id`
    );
    res.json(rows);
});

publicRoutes.get('/tournaments/:slug', async (req, res) => {
    const { rows: [tournament] } = await query(
        `SELECT ${TOURNAMENT},
            t.status IN ('checkin','running','finished')
              OR (t.status = 'registration' AND now() >= t.reg_closes_at) AS players_public
     FROM tournaments t LEFT JOIN rulesets r ON r.code = t.ruleset_code WHERE t.slug = $1`,
        [req.params.slug]
    );
    if (!tournament) throw new HttpError(404, 'Không tìm thấy giải đấu.');

    const points = await query(
        'SELECT rank_from, rank_to, points FROM point_rules WHERE tournament_id = $1 ORDER BY rank_from',
        [tournament.id]
    );
    // Điều 6.2: danh sách người chơi được thông báo sau khi đóng đăng ký.
    const players = tournament.players_public
        ? await query(
            `SELECT game_name, status = 'checked_in' AS checked_in FROM registrations
         WHERE tournament_id = $1 AND status IN ('approved','checked_in') ORDER BY lower(game_name)`,
            [tournament.id]
        )
        : { rows: [] };
    res.json({ ...tournament, points: points.rows, players: players.rows });
});

publicRoutes.get('/standings', async (req, res) => {
    const { rows } = await query(
        `SELECT s.rank::int, p.game_name, s.points::int, s.best_rank, s.cup_titles::int
     FROM season_standings s JOIN players p ON p.id = s.player_id
     WHERE s.season_id = (SELECT max(id) FROM seasons)
     ORDER BY s.rank, s.best_rank, lower(p.game_name)`
    );
    res.json(rows);
});
