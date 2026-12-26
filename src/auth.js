// Đăng nhập Discord + phiên + kiểm tra quyền.
import { Router } from 'express';
import { createHash, randomBytes } from 'node:crypto';
import { query } from './db.js';
import { HttpError } from './errors.js';

const SESSION_DAYS = 7;
const DAY = 24 * 60 * 60 * 1000;
const baseUrl = () => process.env.BASE_URL;
const redirectUri = () => `${baseUrl()}/auth/discord/callback`;
const hash = (text) => createHash('sha256').update(text).digest('hex');
const cookieOptions = () => ({
    httpOnly: true,                              // JavaScript trên trang không đọc được
    secure: baseUrl().startsWith('https://'),    // bật khi chạy thật bằng HTTPS
    sameSite: 'lax',
    path: '/',
});

function readCookie(req, name) {
    for (const part of (req.headers.cookie ?? '').split(';')) {
        const [key, ...value] = part.trim().split('=');
        if (key === name) return value.join('=');
    }
    return null;
}

// Chạy trước mọi request: gắn req.user nếu phiên còn hạn và tài khoản chưa bị khoá.
export async function loadUser(req, res, next) {
    req.user = null;
    const token = readCookie(req, 'session');
    if (token) {
        const { rows } = await query(
            `SELECT u.id, u.discord_id, u.discord_name, u.role
       FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = $1 AND s.expires_at > now() AND u.is_active`,
            [hash(token)]
        );
        req.user = rows[0] ?? null;
    }
    next();
}

// Dùng: router.use(requireRole('staff', 'admin'))
export const requireRole = (...roles) => (req, res, next) => {
    if (!req.user) throw new HttpError(401, 'Bạn cần đăng nhập.');
    if (!roles.includes(req.user.role)) throw new HttpError(403, 'Bạn không có quyền làm việc này.');
    next();
};

// Chặn trang web khác lén gửi lệnh ghi bằng cookie của staff.
export function checkOrigin(req, res, next) {
    const isRead = ['GET', 'HEAD', 'OPTIONS'].includes(req.method);
    if (!isRead && req.headers.origin !== new URL(baseUrl()).origin) {
        throw new HttpError(403, 'Yêu cầu không đến từ trang MTVS.');
    }
    next();
}

export const authRoutes = Router();

// Bước 1: chuyển sang Discord, kèm mã "state" để chống giả mạo.
authRoutes.get('/discord', (req, res) => {
    const state = randomBytes(16).toString('hex');
    res.cookie('oauth_state', state, { ...cookieOptions(), maxAge: 10 * 60 * 1000 });
    const params = new URLSearchParams({
        client_id: process.env.DISCORD_CLIENT_ID,
        redirect_uri: redirectUri(),
        response_type: 'code',
        scope: 'identify',
        state,
    });
    res.redirect(`https://discord.com/oauth2/authorize?${params}`);
});

// Bước 2: Discord gọi về đây.
authRoutes.get('/discord/callback', async (req, res) => {
    const fail = (reason) => res.redirect(`/quan-ly.html?loi=${reason}`);
    const savedState = readCookie(req, 'oauth_state');
    res.clearCookie('oauth_state', cookieOptions());
    if (!savedState || req.query.state !== savedState || typeof req.query.code !== 'string') {
        return fail('dang-nhap');
    }

    let profile;
    try {
        const tokenRes = await fetch('https://discord.com/api/oauth2/token', {
            method: 'POST',
            signal: AbortSignal.timeout(10_000),
            body: new URLSearchParams({
                client_id: process.env.DISCORD_CLIENT_ID,
                client_secret: process.env.DISCORD_CLIENT_SECRET,
                grant_type: 'authorization_code',
                code: req.query.code,
                redirect_uri: redirectUri(),
            }),
        });
        if (!tokenRes.ok) throw new Error(`Discord từ chối mã đăng nhập (${tokenRes.status})`);
        const { access_token } = await tokenRes.json();
        const meRes = await fetch('https://discord.com/api/users/@me', {
            headers: { Authorization: `Bearer ${access_token}` },
            signal: AbortSignal.timeout(10_000),
        });
        if (!meRes.ok) throw new Error(`Không đọc được hồ sơ Discord (${meRes.status})`);
        profile = await meRes.json();
    } catch (err) {
        console.error('Lỗi đăng nhập Discord:', err.message);
        return fail('dang-nhap');
    }

    // Bước 3: chỉ người có sẵn trong bảng users và chưa bị khoá mới được vào.
    const { rows } = await query(
        `UPDATE users SET discord_name = $2 WHERE discord_id = $1 AND is_active RETURNING id`,
        [profile.id, profile.global_name || profile.username]
    );
    if (!rows[0]) return fail('khong-co-quyen');

    const token = randomBytes(32).toString('hex');
    await query('DELETE FROM sessions WHERE expires_at < now()');
    await query('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, $3)', [
        hash(token), rows[0].id, new Date(Date.now() + SESSION_DAYS * DAY),
    ]);
    res.cookie('session', token, { ...cookieOptions(), maxAge: SESSION_DAYS * DAY });
    res.redirect('/quan-ly.html');
});

authRoutes.post('/logout', async (req, res) => {
    const token = readCookie(req, 'session');
    if (token) await query('DELETE FROM sessions WHERE token_hash = $1', [hash(token)]);
    res.clearCookie('session', cookieOptions());
    res.json({ ok: true });
});