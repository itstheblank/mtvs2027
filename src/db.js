// Kết nối PostgreSQL. Mọi câu SQL dùng tham số $1, $2 - không ghép chuỗi.
import pg from 'pg';

export const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
pool.on('error', (err) => console.error('Lỗi kết nối database:', err.message));

export const query = (sql, params) => pool.query(sql, params);

// Chạy nhiều câu lệnh "được ăn cả, ngã về không": có lỗi thì huỷ tất cả.
export async function transaction(work) {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const result = await work(client);
        await client.query('COMMIT');
        return result;
    } catch (err) {
        await client.query('ROLLBACK');
        throw err;
    } finally {
        client.release();
    }
}