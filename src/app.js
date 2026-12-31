// Lắp ráp ứng dụng. Tách khỏi server.js để kiểm thử được.
import express from 'express';
import { fileURLToPath } from 'node:url';
import { loadUser, checkOrigin, requireRole, authRoutes } from './auth.js';
import { adminRoutes } from './routes/admin.js';
import { publicRoutes } from './routes/public.js';
import { staffRoutes } from './routes/staff.js';
import { HttpError } from './errors.js';

export function createApp() {
    const app = express();
    app.disable('x-powered-by');
    app.use((req, res, next) => {
        res.set({
            'Content-Security-Policy': "default-src 'self'; frame-ancestors 'none'",
            'X-Content-Type-Options': 'nosniff',
        });
        next();
    });
    app.use(express.static(fileURLToPath(new URL('../public', import.meta.url))));
    app.use('/api/public', publicRoutes);
    app.use(express.json({ limit: '100kb' }));
    app.use(checkOrigin);
    app.use(loadUser);

    app.use('/auth', authRoutes);
    app.get('/api/me', requireRole('staff', 'admin'), (req, res) => {
        res.json({ id: req.user.id, name: req.user.discord_name, role: req.user.role });
    });
    app.use('/api/admin', adminRoutes);
    app.use('/api/staff', staffRoutes);

    app.use((req, res) => res.status(404).json({ error: 'Không tìm thấy.' }));
    app.use((err, req, res, next) => {
        if (err instanceof HttpError) return res.status(err.status).json({ error: err.message });
        if (err.status >= 400 && err.status < 500) return res.status(err.status).json({ error: 'Yêu cầu không hợp lệ.' });
        console.error(err);
        res.status(500).json({ error: 'Lỗi máy chủ.' });
    });
    return app;
}