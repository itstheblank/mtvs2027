// Hàm dùng chung cho các trang của giai đoạn 2.
export const $ = (id) => document.getElementById(id);
export const say = (text) => { $('message').textContent = text; };

export async function api(path, method = 'GET', body) {
    const res = await fetch(path, {
        method,
        headers: body ? { 'Content-Type': 'application/json' } : {},
        body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json();
    if (!res.ok) throw Object.assign(new Error(data.error), { status: res.status });
    return data;
}

export async function run(work) {
    try { say(''); await work(); } catch (err) { say(err.message); }
}

// Luôn dùng textContent: tên người chơi không bao giờ được chạy như HTML.
export function el(tag, content = '', props = {}) {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...[content].flat());
    return node;
}
export const row = (cells) => el('tr', cells.map((cell) => el('td', cell ?? '')));
export const emptyRow = (columns, text) => el('tr', el('td', text, { colSpan: columns }));

export function button(text, onClick) {
    const node = el('button', text, { type: 'button' });
    node.addEventListener('click', async () => {
        node.disabled = true;                    // chặn bấm đúp
        await run(onClick);
        node.disabled = false;
    });
    return node;
}

// Luôn hiện giờ Việt Nam, kể cả khi người xem ở nước ngoài (Điều 2.1.4).
const format = new Intl.DateTimeFormat('vi-VN', {
    timeZone: 'Asia/Ho_Chi_Minh', hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit', year: 'numeric',
});
export const time = (iso) => (iso ? format.format(new Date(iso)) : 'Chưa công bố');

export const STATUS = {
    draft: 'Chưa công bố', published: 'Đã công bố lịch', registration: 'Đăng ký', checkin: 'Điểm danh',
    running: 'Đang thi đấu', finished: 'Đã kết thúc', cancelled: 'Đã huỷ',
};
export const KIND = { cup: 'Cúp tích điểm', open: 'Giải Mở rộng', final: 'Chung kết Mùa giải' };
// Dành cho người xem: "Đăng ký" tách thành đang mở / đã đóng.
export function publicStatus(t) {
    if (t.status !== 'registration') return STATUS[t.status];
    return new Date(t.reg_closes_at) > new Date() ? 'Đang mở đăng ký' : 'Đã đóng đăng ký';
}
export const ruleset = (t) => t.ruleset ?? 'Cấm - chọn từ 5 ruleset';
