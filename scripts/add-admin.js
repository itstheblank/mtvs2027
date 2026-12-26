// Tạo admin đầu tiên: npm run add-admin -- <discord_id> "<tên>"
import { pool, transaction } from '../src/db.js';
import { audit } from '../src/audit.js';

const [discordId, name] = process.argv.slice(2);
if (!/^\d{17,20}$/.test(discordId ?? '') || !name) {
    console.error('Cách dùng: npm run add-admin -- 123456789012345678 "Tên của bạn"');
    process.exitCode = 1;
} else {
    await transaction(async (client) => {
        const { rows } = await client.query(
            `INSERT INTO users (discord_id, discord_name, role) VALUES ($1, $2, 'admin')
       ON CONFLICT (discord_id) DO UPDATE SET role = 'admin', is_active = true RETURNING id`,
            [discordId, name]
        );
        await audit(client, null, 'user.add_admin_cli', `user:${rows[0].id}`, { discord_id: discordId });
    });
    console.log(`Đã cấp quyền admin cho ${name}.`);
}
await pool.end();