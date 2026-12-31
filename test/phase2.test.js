// Chạy trên database riêng "mtvs_test", không đụng tới dữ liệu thật.
import test, { before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

const testUrl = new URL(process.env.DATABASE_URL);
testUrl.pathname = '/mtvs_test';
process.env.DATABASE_URL = testUrl.href;

const { createDatabase } = await import('../scripts/create-db.js');
const { pool, query } = await import('../src/db.js');
const { createApp } = await import('../src/app.js');

const CUP = 1, OPEN = 2;
const HOUR = 3600_000, DAY = 24 * HOUR;
let server, base, tetrio;

// Giả lập TETR.IO; các request khác đi thật.
const realFetch = globalThis.fetch;
globalThis.fetch = (url, options) => {
    if (!String(url).startsWith('https://ch.tetr.io/')) return realFetch(url, options);
    const path = new URL(url).pathname.replace('/api/users/', '');
    const data = tetrio[path];
    return Promise.resolve(Response.json({ success: Boolean(data), data }, { status: data ? 200 : 404 }));
};

async function call(who, method, path, body) {
    const res = await fetch(base + path, {
        method,
        headers: { origin: base, cookie: who ? `session=${who}` : '', ...(body && { 'Content-Type': 'application/json' }) },
        body: body && JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
}
const api = (path) => `/api/staff${path}`;
// 'YYYY-MM-DDTHH:mm+07:00', giống dữ liệu trang quản lý gửi lên.
const vn = (ms) => `${new Date(Date.now() + ms + 7 * HOUR).toISOString().slice(0, 16)}+07:00`;
const schedule = (opens, closes, starts) => ({ reg_opens_at: vn(opens), reg_closes_at: vn(closes), starts_at: vn(starts) });
// Đưa giải thẳng tới một thời điểm (tính theo ms so với bây giờ).
const jump = (id, status, opens, closes, starts) => query(
    `UPDATE tournaments SET status = $2, published_at = now() - interval '30 days', reg_opens_at = $3, reg_closes_at = $4, starts_at = $5 WHERE id = $1`,
    [id, status, ...[opens, closes, starts].map((ms) => new Date(Date.now() + ms))]
);
const addPlayer = async (name, more = {}) => (await call('staff', 'POST', api('/players'), { game_name: name, ...more })).body.id;
const register = async (player, id = CUP) => (await call('staff', 'POST', api(`/tournaments/${id}/registrations`), { player_id: player })).body.id;
const setReg = (who, id, status) => call(who, 'PUT', api(`/registrations/${id}/status`), { status });
const setStatus = (who, id, status) => call(who, 'PUT', api(`/tournaments/${id}/status`), { status });

before(async () => {
    await createDatabase(testUrl.href);
    server = createApp().listen(0);
    await new Promise((done) => server.once('listening', done));
    base = `http://localhost:${server.address().port}`;
    process.env.BASE_URL = base;
});
beforeEach(async () => {
    tetrio = {};
    await query('TRUNCATE users, sessions, audit_log, players, placements RESTART IDENTITY CASCADE');
    await query(`UPDATE tournaments SET status = 'draft', published_at = NULL, reg_opens_at = NULL, reg_closes_at = NULL, starts_at = NULL`);
    for (const role of ['admin', 'staff']) {
        const { rows } = await query('INSERT INTO users (discord_id, discord_name, role) VALUES ($1, $1, $1) RETURNING id', [role]);
        await query(`INSERT INTO sessions VALUES ($1, $2, now() + interval '1 day')`, [createHash('sha256').update(role).digest('hex'), rows[0].id]);
    }
});
after(async () => { server.close(); await pool.end(); });

test('khách xem được lịch, không vào được API của staff', async () => {
    const list = await call(null, 'GET', '/api/public/tournaments');
    assert.equal(list.body.length, 6);
    assert.equal((await call(null, 'GET', api('/players'))).status, 401);
    assert.equal((await call(null, 'GET', '/api/public/tournaments/khong-co')).status, 404);
});
test('ngày giờ của bản nháp không lộ ra ngoài', async () => {
    assert.equal((await call('admin', 'PUT', api(`/tournaments/${CUP}/schedule`), schedule(DAY, 9 * DAY, 10 * DAY))).status, 200);
    assert.equal((await call(null, 'GET', '/api/public/tournaments')).body[0].starts_at, null);
    assert.equal((await setStatus('admin', CUP, 'published')).status, 200);
    assert.ok((await call(null, 'GET', '/api/public/tournaments')).body[0].starts_at);
});
test('giờ nhập được hiểu theo múi giờ Việt Nam', async () => {
    const body = { reg_opens_at: '2030-01-01T08:00+07:00', reg_closes_at: '2030-01-08T08:00+07:00', starts_at: '2030-01-09T19:30+07:00' };
    assert.equal((await call('admin', 'PUT', api(`/tournaments/${CUP}/schedule`), body)).body.starts_at, '2030-01-09T12:30:00.000Z');
    assert.equal((await call('admin', 'PUT', api(`/tournaments/${CUP}/schedule`), { starts_at: '2030-01-09T19:30' })).status, 400);
});
test('staff không sửa được lịch và trạng thái giải', async () => {
    assert.equal((await call('staff', 'PUT', api(`/tournaments/${CUP}/schedule`), {})).status, 403);
    assert.equal((await setStatus('staff', CUP, 'published')).status, 403);
});
test('Điều 6.2: công bố trước ít nhất 7 ngày', async () => {
    assert.equal((await setStatus('admin', CUP, 'published')).status, 400); // chưa có lịch
    await call('admin', 'PUT', api(`/tournaments/${CUP}/schedule`), schedule(HOUR, 5 * DAY, 6 * DAY));
    const res = await setStatus('admin', CUP, 'published');
    assert.equal(res.status, 400);
    assert.match(res.body.error, /7 ngày/);
});
test('Điều 3.1.2: giải Mở rộng mở đăng ký trước ít nhất 72 giờ', async () => {
    const late = schedule(8 * DAY, 9 * DAY, 10 * DAY);
    assert.equal((await call('admin', 'PUT', api(`/tournaments/${OPEN}/schedule`), late)).status, 400);
    assert.equal((await call('admin', 'PUT', api(`/tournaments/${CUP}/schedule`), late)).status, 200); // Cúp không bị ràng buộc
});
test('trạng thái phải đi đúng thứ tự và đúng giờ', async () => {
    assert.equal((await setStatus('admin', CUP, 'registration')).status, 409);
    await jump(CUP, 'published', HOUR, 2 * DAY, 3 * DAY);
    assert.equal((await setStatus('admin', CUP, 'registration')).status, 409); // chưa tới giờ mở
    await jump(CUP, 'published', -HOUR, 2 * DAY, 3 * DAY);
    assert.equal((await setStatus('admin', CUP, 'registration')).status, 200);
    assert.equal((await setStatus('admin', CUP, 'checkin')).status, 409);      // chưa đóng đăng ký
    await jump(CUP, 'registration', -DAY, -HOUR, 2 * HOUR);
    assert.equal((await setStatus('admin', CUP, 'checkin')).status, 409);      // còn hơn 1 giờ
    await jump(CUP, 'registration', -DAY, -HOUR, HOUR / 2);
    const player = await register(await addPlayer('An'));
    assert.match((await setStatus('admin', CUP, 'checkin')).body.error, /1 đơn chưa duyệt/);
    await setReg('staff', player, 'approved');
    assert.equal((await setStatus('admin', CUP, 'checkin')).status, 200);
});
test('người chơi: trùng tên, dữ liệu sai, tìm kiếm', async () => {
    await addPlayer('An', { tetrio_name: 'AnTetris', discord_name: 'an#1' });
    assert.equal((await call('staff', 'POST', api('/players'), { game_name: 'aN' })).status, 409);
    assert.equal((await call('staff', 'POST', api('/players'), { game_name: ' ' })).status, 400);
    assert.equal((await call('staff', 'POST', api('/players'), { game_name: 'B', tetrio_name: 'a/b?c' })).status, 400);
    assert.equal((await call('staff', 'GET', api('/players?q=antet'))).body.length, 1);
    assert.equal((await call('staff', 'GET', api('/players?q=%25'))).body.length, 0);
});
test('đăng ký: đúng giai đoạn, không trùng, chốt tên khi duyệt', async () => {
    const player = await addPlayer('An');
    const path = api(`/tournaments/${CUP}/registrations`);
    assert.equal((await call('staff', 'POST', path, { player_id: player })).status, 409);
    await jump(CUP, 'registration', -DAY, DAY, 2 * DAY);
    const id = await register(player);
    assert.equal((await call('staff', 'POST', path, { player_id: player })).status, 409);
    assert.equal((await call('staff', 'POST', path, { player_id: 999 })).status, 404);
    await call('staff', 'PUT', api(`/players/${player}`), { game_name: 'An Mới' });
    assert.equal((await setReg('staff', id, 'approved')).body.game_name, 'An Mới');
    await call('staff', 'PUT', api(`/players/${player}`), { game_name: 'Tên Khác' });
    assert.equal((await call('staff', 'GET', path)).body[0].game_name, 'An Mới');
    assert.equal((await setReg('staff', id, 'checked_in')).status, 409); // chưa mở điểm danh
});
test('danh sách công khai chỉ hiện sau khi đóng đăng ký và không lộ Discord', async () => {
    await jump(CUP, 'registration', -DAY, DAY, 2 * DAY);
    await setReg('staff', await register(await addPlayer('An', { discord_name: 'bi-mat' })), 'approved');
    await register(await addPlayer('Chưa duyệt'));
    const path = '/api/public/tournaments/cup-dong-2027';
    assert.deepEqual((await call(null, 'GET', path)).body.players, []);
    await jump(CUP, 'registration', -DAY, -HOUR, 2 * DAY);
    const { body } = await call(null, 'GET', path);
    assert.deepEqual(body.players, [{ game_name: 'An', checked_in: false }]);
    assert.equal(body.points[0].points, 25);
    assert.ok(!JSON.stringify(body).includes('bi-mat'));
});
test('điểm danh muộn chỉ admin làm được; chốt vắng mặt', async () => {
    await jump(CUP, 'registration', -DAY, -HOUR, HOUR / 2);
    const [a, b] = [await register(await addPlayer('An')), await register(await addPlayer('Bình'))];
    for (const id of [a, b]) await setReg('staff', id, 'approved');
    await setStatus('admin', CUP, 'checkin');
    assert.ok((await setReg('staff', a, 'checked_in')).body.checked_in_at);
    assert.equal((await call('staff', 'POST', api(`/tournaments/${CUP}/no-shows`))).status, 409); // chưa tới giờ
    await jump(CUP, 'checkin', -DAY, -HOUR, -1000);
    assert.deepEqual((await call('staff', 'POST', api(`/tournaments/${CUP}/no-shows`))).body, { count: 1 });
    assert.equal((await setReg('staff', b, 'checked_in')).status, 403);
    assert.equal((await setReg('admin', b, 'checked_in')).status, 200);
});
test('lấy TR/RD từ TETR.IO', async () => {
    tetrio = {
        'id-an/summaries/league': { tr: 21000.456, rd: 61.2 },
        moi: { _id: 'id-moi' }, 'id-moi/summaries/league': { tr: -1, rd: -1 },
    };
    await jump(CUP, 'registration', -DAY, DAY, 2 * DAY);
    const rate = (id) => call('staff', 'POST', api(`/registrations/${id}/rating`));
    const an = await register(await addPlayer('An', { tetrio_name: 'AnX' }));
    assert.equal((await rate(an)).status, 404);
    tetrio.anx = { _id: 'id-an' };
    const { body } = await rate(an);
    assert.deepEqual([body.tr, body.rd], [21000.46, 61.2]);
    const moi = (await rate(await register(await addPlayer('Mới', { tetrio_name: 'moi' })))).body;
    assert.deepEqual([moi.tr, moi.rd], [null, null]);
    assert.ok(moi.rating_at);
    assert.equal((await rate(await register(await addPlayer('Không có')))).status, 400);
    tetrio.trung = { _id: 'id-an' };
    assert.equal((await rate(await register(await addPlayer('Trùng', { tetrio_name: 'trung' })))).status, 409);
});
test('bảng Điểm Mùa Giải cộng dồn và chỉ tính giải đã kết thúc', async () => {
    const [an, binh] = [await addPlayer('An'), await addPlayer('Bình')];
    await query(`INSERT INTO placements VALUES (1,$1,1,1,4,25), (1,$2,2,2,5,20), (2,$1,2,2,3,20), (2,$2,1,1,4,30)`, [an, binh]);
    await query(`UPDATE tournaments SET status = 'finished' WHERE id = 1`);
    const standings = async () => (await call(null, 'GET', '/api/public/standings')).body.map((s) => [s.rank, s.game_name, s.points, s.cup_titles]);
    assert.deepEqual(await standings(), [[1, 'An', 25, 1], [2, 'Bình', 20, 0]]);
    await query(`UPDATE tournaments SET status = 'finished' WHERE id = 2`);
    assert.deepEqual(await standings(), [[1, 'Bình', 50, 0], [2, 'An', 45, 1]]);
});
test('mọi thao tác ghi đều có nhật ký', async () => {
    await jump(CUP, 'registration', -DAY, DAY, 2 * DAY);
    await setReg('staff', await register(await addPlayer('An')), 'approved');
    const { rows } = await query('SELECT action FROM audit_log ORDER BY id');
    assert.deepEqual(rows.map((r) => r.action), ['player.create', 'registration.create', 'registration.status']);
});
