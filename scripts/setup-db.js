import { createDatabase } from './create-db.js';

try {
    const created = await createDatabase(process.env.DATABASE_URL);
    console.log(created ? 'Đã tạo 20 bảng và dữ liệu mùa 2027.' : 'Database đã có sẵn bảng, không thay đổi gì.');
} catch (err) {
    const hints = { '28P01': 'Sai mật khẩu PostgreSQL trong DATABASE_URL.', ECONNREFUSED: 'PostgreSQL chưa chạy.' };
    console.error('Không tạo được database:', hints[err.code] ?? err.message);
    process.exitCode = 1;
}