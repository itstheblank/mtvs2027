// API chỉ dành cho admin: chỉ định staff, đổi quyền, khoá tài khoản, xem nhật ký.
import { Router } from 'express';
import { query, transaction } from '../db.js';
import { audit } from '../audit.js';
import { requireRole } from '../auth.js';
import { HttpError } from '../errors.js';

export const adminRoutes = Router();
adminRoutes.use(requireRole('admin'));

const COLUMNS = 'id, discord_id, discord_name, role, is_active, created_at';
const checkRole = (role) => {
    if (!['staff', 'admin'].includes(role)) throw new HttpError(400, 'Quyền phải là staff hoặc admin.');
};

adminRoutes.get('/users', async (req, res) => {
    const { rows } = await query(`SELECT ${COLUMNS} FROM users ORDER BY is_active DESC, role, id`);
    res.json(rows);
});

adminRoutes.post('/users', async (req, res) => {
    const discordId = String(req.body?.discord_id ?? '').trim();
    const name = String(req.body?.discord_name ?? '').trim();
    const role = req.body?.role;
    if (!/^\d{17,20}$/.test(discordId)) throw new HttpError(400, 'Discord ID phải là dãy 17-20 chữ số.');
    if (!name || name.length > 50) throw new HttpError(400, 'Tên phải có từ 1 đến 50 ký tự.');
    checkRole(role);

    const user = await transaction(async (client) => {
        const { rows } = await client.query(
            `INSERT INTO users (discord_id, discord_name, role) VALUES ($1, $2, $3)
       ON CONFLICT (discord_id) DO NOTHING RETURNING ${COLUMNS}`,
            [discordId, name, role]
        );
        if (!rows[0]) throw new HttpError(409, 'Discord ID này đã có trong danh sách.');
        await audit(client, req.user.id, 'user.create', `user:${rows[0].id}`, { discord_id: discordId, role });
        return rows[0];
    });
    res.status(201).json(user);
});

adminRoutes.put('/users/:id', async (req, res) => {
    const id = Number(req.params.id);
    const { role, is_active: isActive } = req.body ?? {};
    if (!Number.isInteger(id) || id < 1 || id > 2147483647) throw new HttpError(400, 'Mã tài khoản không hợp lệ.');
    checkRole(role);
    if (typeof isActive !== 'boolean') throw new HttpError(400, 'Thiếu trạng thái tài khoản.');

    const user = await transaction(async (client) => {
        // Khoá các dòng admin để hai người thao tác cùng lúc không thể xoá hết admin.
        const admins = await client.query(
            `SELECT id FROM users WHERE role = 'admin' AND is_active ORDER BY id FOR UPDATE`
        );
        const { rows: [before] } = await client.query(
            'SELECT role, is_active FROM users WHERE id = $1 FOR UPDATE', [id]
        );
        if (!before) throw new HttpError(404, 'Không tìm thấy tài khoản.');
        const staysAdmin = role === 'admin' && isActive;
        if (!staysAdmin && admins.rows.length === 1 && admins.rows[0].id === id) {
            throw new HttpError(409, 'Đây là admin cuối cùng, không thể khoá hoặc hạ quyền.');
        }
        const { rows: [after] } = await client.query(
            `UPDATE users SET role = $2, is_active = $3 WHERE id = $1 RETURNING ${COLUMNS}`,
            [id, role, isActive]
        );
        if (!isActive) await client.query('DELETE FROM sessions WHERE user_id = $1', [id]);
        await audit(client, req.user.id, 'user.update', `user:${id}`, {
            before, after: { role, is_active: isActive },
        });
        return after;
    });
    res.json(user);
});

adminRoutes.get('/audit-log', async (req, res) => {
    const { rows } = await query(
        `SELECT a.id, a.at, a.action, a.target, a.detail, u.discord_name AS by
     FROM audit_log a LEFT JOIN users u ON u.id = a.user_id
     ORDER BY a.id DESC LIMIT 100`
    );
    res.json(rows);
});