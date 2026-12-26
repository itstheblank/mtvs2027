// Tạo database nếu chưa có, rồi nạp schema nếu database còn trống.
import pg from 'pg';
import { readFile } from 'node:fs/promises';

export async function createDatabase(url) {
    const name = new URL(url).pathname.slice(1);
    if (!/^[a-z0-9_]+$/.test(name)) throw new Error('Tên database chỉ gồm chữ thường, số và dấu _');

    let client = new pg.Client({ connectionString: url });
    try {
        await client.connect();
    } catch (err) {
        if (err.code !== '3D000') throw err;           // 3D000 = database chưa tồn tại
        const adminUrl = new URL(url);
        adminUrl.pathname = '/postgres';
        const admin = new pg.Client({ connectionString: adminUrl.href });
        await admin.connect();
        await admin.query(`CREATE DATABASE ${name}`);
        await admin.end();
        client = new pg.Client({ connectionString: url });
        await client.connect();
    }
    try {
        const { rows } = await client.query("SELECT to_regclass('public.users') AS found");
        if (rows[0].found) return false;
        const schema = await readFile(new URL('../db/schema.sql', import.meta.url), 'utf8');
        await client.query('BEGIN');
        await client.query(schema);
        await client.query('COMMIT');
        return true;
    } finally {
        await client.end();
    }
}