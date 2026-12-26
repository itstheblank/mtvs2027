import { createApp } from './app.js';

for (const name of ['DATABASE_URL', 'BASE_URL', 'DISCORD_CLIENT_ID', 'DISCORD_CLIENT_SECRET']) {
    if (!process.env[name]) {
        console.error(`Thiếu ${name} trong file .env`);
        process.exit(1);
    }
}
const port = process.env.PORT || 3000;
createApp().listen(port, (err) => {
    if (err) {
        console.error(`Không mở được cổng ${port}:`, err.message);
        process.exit(1);
    }
    console.log(`MTVS đang chạy: ${process.env.BASE_URL}`);
});