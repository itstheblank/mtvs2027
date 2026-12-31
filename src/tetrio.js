// Đọc TR/RD từ API công khai của TETR.IO: https://tetr.io/about/api/
import { HttpError } from './errors.js';

const GAP = 1000;                                // TETR.IO đề nghị khoảng 1 request mỗi giây
let queue = Promise.resolve();
let lastCall = 0;

async function get(path) {
    const wait = lastCall + GAP - Date.now();
    if (wait > 0) await new Promise((done) => setTimeout(done, wait));
    lastCall = Date.now();
    let res, body;
    try {
        res = await fetch(`https://ch.tetr.io/api${path}`, {
            headers: { 'User-Agent': 'MTVS-2027' },
            signal: AbortSignal.timeout(10_000),
        });
        body = await res.json();
    } catch (err) {
        console.error('Lỗi gọi TETR.IO:', err.message);
        throw new HttpError(502, 'Không kết nối được TETR.IO, hãy thử lại sau.');
    }
    if (res.status === 404) throw new HttpError(404, 'TETR.IO không có tài khoản này.');
    if (!res.ok || !body.success || !body.data) {
        console.error('TETR.IO trả lỗi:', res.status, body.error);
        throw new HttpError(502, 'TETR.IO không trả về dữ liệu, hãy kiểm tra tên tài khoản hoặc thử lại sau.');
    }
    return body.data;
}

// API trả -1 khi người chơi chưa đủ số trận để có TR/RD.
const rating = (value) => (typeof value === 'number' && value >= 0 ? value : null);

async function load({ id, name }) {
    const userId = id ?? (await get(`/users/${encodeURIComponent(name.toLowerCase())}`))._id;
    const league = await get(`/users/${encodeURIComponent(userId)}/summaries/league`);
    return { id: userId, tr: rating(league.tr), rd: rating(league.rd) };
}

// Xếp hàng để nhiều staff bấm cùng lúc cũng không gọi dồn dập.
export function fetchRating(player) {
    const result = queue.then(() => load(player));
    queue = result.catch(() => {});
    return result;
}
