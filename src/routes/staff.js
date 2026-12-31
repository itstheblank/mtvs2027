// API cho Ban Tổ chức. Staff: người chơi, đăng ký, điểm danh. Admin: thêm lịch và trạng thái giải (Điều 1.4).
import { Router } from 'express';
import { query, transaction } from '../db.js';
import { audit } from '../audit.js';
import { requireRole } from '../auth.js';
import { HttpError } from '../errors.js';
import { fetchRating } from '../tetrio.js';

export const staffRoutes = Router();
staffRoutes.use(requireRole('staff', 'admin'));

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

function readId(value) {
    const id = Number(value);
    if (!Number.isInteger(id) || id < 1 || id > 2147483647) throw new HttpError(400, 'Mã không hợp lệ.');
    return id;
}

// 23505 = trùng dữ liệu ở cột UNIQUE.
async function unique(work, message) {
    try {
        return await work;
    } catch (err) {
        if (err.code === '23505') throw new HttpError(409, message);
        throw err;
    }
}

// Khoá dòng giải đấu để trạng thái không đổi giữa chừng.
async function lockTournament(client, id) {
    const { rows: [row] } = await client.query('SELECT * FROM tournaments WHERE id = $1 FOR UPDATE', [id]);
    if (!row) throw new HttpError(404, 'Không tìm thấy giải đấu.');
    return row;
}

// ---------- GIẢI ĐẤU ----------

const TOURNAMENT = `id, slug, name, kind, status, ruleset_code, published_at, reg_opens_at, reg_closes_at, starts_at`;

staffRoutes.get('/tournaments', async (req, res) => {
    const { rows } = await query(
        `SELECT ${TOURNAMENT} FROM tournaments WHERE season_id = (SELECT max(id) FROM seasons) ORDER BY id`
    );
    res.json(rows);
});

function readTime(value, label) {
    if (value === null || value === undefined || value === '') return null;
    // Bắt buộc ghi rõ +07:00 để không bao giờ nhầm múi giờ (Điều 2.1.4).
    if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d\+07:00$/.test(value) || Number.isNaN(Date.parse(value))) {
        throw new HttpError(400, `${label} không hợp lệ.`);
    }
    return new Date(value);
}

function checkSchedule({ kind, status, published_at: published, reg_opens_at: opens, reg_closes_at: closes, starts_at: starts }) {
    if (status !== 'draft' && !(opens && closes && starts)) {
        throw new HttpError(400, 'Cần đủ giờ mở đăng ký, đóng đăng ký và bắt đầu.');
    }
    if (opens && closes && opens >= closes) throw new HttpError(400, 'Giờ mở đăng ký phải trước giờ đóng.');
    if (closes && starts && closes > starts) throw new HttpError(400, 'Đăng ký phải đóng trước hoặc đúng giờ bắt đầu.');
    if (kind === 'open' && opens && starts && starts - opens < 72 * HOUR) {
        throw new HttpError(400, 'Giải Mở rộng phải mở đăng ký ít nhất 72 giờ trước giờ thi đấu (Điều 3.1.2).');
    }
    if (published && starts && starts - published < 7 * DAY) {
        throw new HttpError(400, 'Lịch phải được công bố ít nhất 7 ngày trước ngày thi đấu (Điều 6.2).');
    }
}

staffRoutes.put('/tournaments/:id/schedule', requireRole('admin'), async (req, res) => {
    const id = readId(req.params.id);
    const next = {
        reg_opens_at: readTime(req.body?.reg_opens_at, 'Giờ mở đăng ký'),
        reg_closes_at: readTime(req.body?.reg_closes_at, 'Giờ đóng đăng ký'),
        starts_at: readTime(req.body?.starts_at, 'Giờ bắt đầu'),
    };
    const result = await transaction(async (client) => {
        const before = await lockTournament(client, id);
        if (!['draft', 'published', 'registration', 'checkin'].includes(before.status)) {
            throw new HttpError(409, 'Giải đã chạy, kết thúc hoặc bị huỷ nên không sửa lịch được.');
        }
        checkSchedule({ ...before, ...next });
        const { rows } = await client.query(
            `UPDATE tournaments SET reg_opens_at = $2, reg_closes_at = $3, starts_at = $4
       WHERE id = $1 RETURNING ${TOURNAMENT}`,
            [id, next.reg_opens_at, next.reg_closes_at, next.starts_at]
        );
        const { reg_opens_at, reg_closes_at, starts_at } = before;
        await audit(client, req.user.id, 'tournament.schedule', `tournament:${id}`, {
            before: { reg_opens_at, reg_closes_at, starts_at }, after: next,
        });
        return rows[0];
    });
    res.json(result);
});

// Trạng thái chỉ đi theo các bước này. 'running' và 'finished' thuộc giai đoạn 3 (nhánh đấu).
const NEXT_STATUS = {
    draft: ['published'],
    published: ['registration', 'draft', 'cancelled'],
    registration: ['checkin', 'cancelled'],
    checkin: ['cancelled'],
};

staffRoutes.put('/tournaments/:id/status', requireRole('admin'), async (req, res) => {
    const id = readId(req.params.id);
    const status = req.body?.status;
    const result = await transaction(async (client) => {
        const before = await lockTournament(client, id);
        if (!NEXT_STATUS[before.status]?.includes(status)) {
            throw new HttpError(409, 'Không chuyển được giải sang trạng thái này.');
        }
        const now = Date.now();
        let published = before.published_at;
        if (status === 'draft') published = null;
        if (status === 'published') published = new Date(now);
        checkSchedule({ ...before, status, published_at: published });

        if (status === 'registration' && now < before.reg_opens_at) {
            throw new HttpError(409, 'Chưa tới giờ mở đăng ký đã công bố.');
        }
        if (status === 'checkin') {
            if (now < before.reg_closes_at) throw new HttpError(409, 'Chưa tới giờ đóng đăng ký.');
            if (now < before.starts_at - HOUR) {
                throw new HttpError(409, 'Điểm danh chỉ mở từ 1 giờ trước giờ bắt đầu (Điều 6.2).');
            }
            const { rows: [{ count }] } = await client.query(
                `SELECT count(*)::int FROM registrations WHERE tournament_id = $1 AND status = 'pending'`, [id]
            );
            if (count) throw new HttpError(409, `Còn ${count} đơn chưa duyệt.`);
        }
        const { rows } = await client.query(
            `UPDATE tournaments SET status = $2, published_at = $3 WHERE id = $1 RETURNING ${TOURNAMENT}`,
            [id, status, published]
        );
        await audit(client, req.user.id, 'tournament.status', `tournament:${id}`, { from: before.status, to: status });
        return rows[0];
    });
    res.json(result);
});

// ---------- NGƯỜI CHƠI ----------

const PLAYER = 'id, game_name, tetrio_name, jstris_name, discord_name';

staffRoutes.get('/players', async (req, res) => {
    const search = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase() : '';
    const { rows } = await query(
        `SELECT ${PLAYER} FROM players
     WHERE $1 = '' OR position($1 IN lower(concat_ws(' ', game_name, tetrio_name, jstris_name, discord_name))) > 0
     ORDER BY lower(game_name) LIMIT 50`,
        [search]
    );
    res.json(rows);
});

function readPlayer(body) {
    const text = (key) => String(body?.[key] ?? '').trim() || null;
    const player = {
        game_name: text('game_name'), tetrio_name: text('tetrio_name')?.toLowerCase() ?? null,
        jstris_name: text('jstris_name'), discord_name: text('discord_name'),
    };
    if (!player.game_name || player.game_name.length > 32) {
        throw new HttpError(400, 'Tên Người Chơi phải có từ 1 đến 32 ký tự.');
    }
    if (player.tetrio_name && !/^[a-z0-9_-]{3,24}$/.test(player.tetrio_name)) {
        throw new HttpError(400, 'Tên TETR.IO chỉ gồm chữ không dấu, số, dấu _ và -.');
    }
    if ((player.jstris_name ?? '').length > 50 || (player.discord_name ?? '').length > 50) {
        throw new HttpError(400, 'Tên Jstris và Discord tối đa 50 ký tự.');
    }
    return player;
}
const SAME_NAME = 'Đã có người chơi dùng tên này.';

staffRoutes.post('/players', async (req, res) => {
    const p = readPlayer(req.body);
    const player = await transaction(async (client) => {
        const { rows } = await unique(client.query(
            `INSERT INTO players (game_name, tetrio_name, jstris_name, discord_name)
       VALUES ($1, $2, $3, $4) RETURNING ${PLAYER}`,
            [p.game_name, p.tetrio_name, p.jstris_name, p.discord_name]
        ), SAME_NAME);
        await audit(client, req.user.id, 'player.create', `player:${rows[0].id}`, p);
        return rows[0];
    });
    res.status(201).json(player);
});

// Đổi tên ở đây KHÔNG đổi tên trong các đơn đã duyệt (Điều 5.5).
staffRoutes.put('/players/:id', async (req, res) => {
    const id = readId(req.params.id);
    const p = readPlayer(req.body);
    const player = await transaction(async (client) => {
        const { rows: [before] } = await client.query(`SELECT ${PLAYER} FROM players WHERE id = $1 FOR UPDATE`, [id]);
        if (!before) throw new HttpError(404, 'Không tìm thấy người chơi.');
        const { rows } = await unique(client.query(
            `UPDATE players SET game_name = $2, tetrio_name = $3, jstris_name = $4, discord_name = $5,
         tetrio_id = CASE WHEN tetrio_name IS NOT DISTINCT FROM $3 THEN tetrio_id END
       WHERE id = $1 RETURNING ${PLAYER}`,
            [id, p.game_name, p.tetrio_name, p.jstris_name, p.discord_name]
        ), SAME_NAME);
        await audit(client, req.user.id, 'player.update', `player:${id}`, { before, after: p });
        return rows[0];
    });
    res.json(player);
});

// ---------- ĐĂNG KÝ & ĐIỂM DANH ----------

const REGISTRATION = 'id, player_id, game_name, status, checked_in_at, tr::float, rd::float, rating_at';

staffRoutes.get('/tournaments/:id/registrations', async (req, res) => {
    const { rows } = await query(
        `SELECT ${REGISTRATION} FROM registrations WHERE tournament_id = $1 ORDER BY id`, [readId(req.params.id)]
    );
    res.json(rows);
});

staffRoutes.post('/tournaments/:id/registrations', async (req, res) => {
    const id = readId(req.params.id);
    const playerId = readId(req.body?.player_id);
    const registration = await transaction(async (client) => {
        const tournament = await lockTournament(client, id);
        if (tournament.status !== 'registration') throw new HttpError(409, 'Giải không ở giai đoạn đăng ký.');
        const { rows } = await unique(client.query(
            `INSERT INTO registrations (tournament_id, player_id, game_name)
       SELECT $1, id, game_name FROM players WHERE id = $2 RETURNING ${REGISTRATION}`,
            [id, playerId]
        ), 'Người chơi này đã có đơn trong giải.');
        if (!rows[0]) throw new HttpError(404, 'Không tìm thấy người chơi.');
        await audit(client, req.user.id, 'registration.create', `registration:${rows[0].id}`, {
            tournament_id: id, player_id: playerId,
        });
        return rows[0];
    });
    res.status(201).json(registration);
});

// Việc được phép với một đơn, tuỳ trạng thái giải.
const NEXT_REGISTRATION = {
    registration: {
        pending: ['approved', 'withdrawn'],
        approved: ['pending', 'withdrawn'],
        withdrawn: ['pending'],
    },
    checkin: {
        approved: ['checked_in', 'withdrawn'],
        checked_in: ['approved', 'withdrawn'],
        no_show: ['checked_in'],
    },
};

staffRoutes.put('/registrations/:id/status', async (req, res) => {
    const id = readId(req.params.id);
    const status = req.body?.status;
    const { rows: [found] } = await query('SELECT tournament_id FROM registrations WHERE id = $1', [id]);
    if (!found) throw new HttpError(404, 'Không tìm thấy đơn đăng ký.');

    const registration = await transaction(async (client) => {
        const tournament = await lockTournament(client, found.tournament_id);
        const { rows: [before] } = await client.query('SELECT status FROM registrations WHERE id = $1 FOR UPDATE', [id]);
        if (!NEXT_REGISTRATION[tournament.status]?.[before.status]?.includes(status)) {
            throw new HttpError(409, 'Không đổi được đơn sang trạng thái này lúc này.');
        }
        if (status === 'checked_in' && Date.now() > tournament.starts_at && req.user.role !== 'admin') {
            throw new HttpError(403, 'Đã quá giờ bắt đầu, chỉ admin được điểm danh muộn (Điều 6.2).');
        }
        // Tên được chốt lại đúng lúc duyệt đơn, sau đó giữ nguyên suốt giải (Điều 5.5).
        const { rows } = await client.query(
            `UPDATE registrations r SET status = $2,
         checked_in_at = CASE WHEN $2 = 'checked_in' THEN now() END,
         game_name = CASE WHEN r.status = 'pending' AND $2 = 'approved'
           THEN (SELECT p.game_name FROM players p WHERE p.id = r.player_id) ELSE r.game_name END
       WHERE id = $1 RETURNING ${REGISTRATION}`,
            [id, status]
        );
        await audit(client, req.user.id, 'registration.status', `registration:${id}`, { from: before.status, to: status });
        return rows[0];
    });
    res.json(registration);
});

// Hết giờ điểm danh: mọi đơn đã duyệt mà chưa điểm danh thành "vắng mặt".
staffRoutes.post('/tournaments/:id/no-shows', async (req, res) => {
    const id = readId(req.params.id);
    const count = await transaction(async (client) => {
        const tournament = await lockTournament(client, id);
        if (tournament.status !== 'checkin') throw new HttpError(409, 'Giải không ở giai đoạn điểm danh.');
        if (Date.now() < tournament.starts_at) throw new HttpError(409, 'Người chơi được điểm danh tới đúng giờ bắt đầu.');
        const { rows } = await client.query(
            `UPDATE registrations SET status = 'no_show' WHERE tournament_id = $1 AND status = 'approved' RETURNING id`, [id]
        );
        await audit(client, req.user.id, 'registration.no_shows', `tournament:${id}`, { ids: rows.map((r) => r.id) });
        return rows.length;
    });
    res.json({ count });
});

// Chụp TR/RD hiện tại để xếp hạt giống Cúp Mùa Đông (Điều 3.1.1).
staffRoutes.post('/registrations/:id/rating', async (req, res) => {
    const id = readId(req.params.id);
    const { rows: [found] } = await query(
        `SELECT r.tournament_id, p.id AS player_id, p.tetrio_id, p.tetrio_name
     FROM registrations r JOIN players p ON p.id = r.player_id WHERE r.id = $1`, [id]
    );
    if (!found) throw new HttpError(404, 'Không tìm thấy đơn đăng ký.');
    if (!found.tetrio_id && !found.tetrio_name) throw new HttpError(400, 'Người chơi chưa có tên TETR.IO.');
    const rating = await fetchRating({ id: found.tetrio_id, name: found.tetrio_name });

    const registration = await transaction(async (client) => {
        const tournament = await lockTournament(client, found.tournament_id);
        if (!['registration', 'checkin'].includes(tournament.status)) {
            throw new HttpError(409, 'Chỉ cập nhật TR/RD khi giải đang đăng ký hoặc điểm danh.');
        }
        const linked = await unique(client.query(
            'UPDATE players SET tetrio_id = $2 WHERE id = $1 AND tetrio_name = $3',
            [found.player_id, rating.id, found.tetrio_name]
        ), 'Tài khoản TETR.IO này đã gắn với người chơi khác.');
        if (!linked.rowCount) throw new HttpError(409, 'Tên TETR.IO vừa được sửa, hãy thử lại.');
        const { rows } = await client.query(
            `UPDATE registrations SET tr = $2, rd = $3, rating_at = now() WHERE id = $1 RETURNING ${REGISTRATION}`,
            [id, rating.tr, rating.rd]
        );
        await audit(client, req.user.id, 'registration.rating', `registration:${id}`, { tr: rating.tr, rd: rating.rd });
        return rows[0];
    });
    res.json(registration);
});
