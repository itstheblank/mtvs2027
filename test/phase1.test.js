// Chạy trên database riêng "mtvs_test", không đụng tới dữ liệu thật.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';

const testUrl = new URL(process.env.DATABASE_URL);
testUrl.pathname = '/mtvs_test';
process.env.DATABASE_URL = testUrl.href;
process.env.DISCORD_CLIENT_ID = 'test';
process.env.DISCORD_CLIENT_SECRET = 'test';

const { createDatabase } = await import('../scripts/create-db.js');
const { pool, query } = await import('../src/db.js');
const { createApp } = await import('../src/app.js');

const ADMIN = '100000000000000001', STAFF = '100000000000000002', STRANGER = '100000000000000003';
let server, base, discordUser;

// Giả lập Discord; các request khác đi thật.
const realFetch = globalThis.fetch;
globalThis.fetch = (url, options) => {
    if (String(url).endsWith('/oauth2/token')) return Promise.resolve(Response.json({ access_token: 'x' }));
    if (String(url).endsWith('/users/@me')) return Promise.resolve(Response.json({ id: discordUser, username: `u${discordUser.at(-1)}` }));
    return realFetch(url, options);
};

const cookieFrom = (res, name) => res.headers.getSetCookie().find((c) => c.startsWith(`${name}=`))?.split(';')[0];
const call = (path, { method = 'GET', cookie = '', body, origin = base } = {}) => fetch(base + path, {
    method, redirect: 'manual',
    headers: { cookie, origin, ...(body && { 'Content-Type': 'application/json' }) },
    body: body && JSON.stringify(body),
});
async function login(id) {
    discordUser = id;
    const first = await call('/auth/discord');
    const state = new URL(first.headers.get('location')).searchParams.get('state');
    const res = await call(`/auth/discord/callback?code=abc&state=${state}`, { cookie: cookieFrom(first, 'oauth_state') });
    return { cookie: cookieFrom(res, 'session'), location: res.headers.get('location') };
}

before(async () => {
    await createDatabase(testUrl.href);
    await query('TRUNCATE users, sessions, audit_log RESTART IDENTITY CASCADE');
    await query("INSERT INTO users (discord_id, discord_name, role) VALUES ($1, 'Admin', 'admin')", [ADMIN]);
    server = createApp().listen(0);
    await new Promise((done) => server.once('listening', done));
    base = `http://localhost:${server.address().port}`;
    process.env.BASE_URL = base;
});
after(async () => { server.close(); await pool.end(); });

test('khách không gọi được API quản lý', async () => {
    assert.equal((await call('/api/me')).status, 401);
    assert.equal((await call('/api/admin/users')).status, 401);
});
test('người ngoài danh sách bị từ chối', async () => {
    const { cookie, location } = await login(STRANGER);
    assert.equal(cookie, undefined);
    assert.equal(location, '/quan-ly.html?loi=khong-co-quyen');
});
test('state sai thì không đăng nhập được', async () => {
    const res = await call('/auth/discord/callback?code=abc&state=sai', { cookie: 'oauth_state=dung' });
    assert.equal(res.headers.get('location'), '/quan-ly.html?loi=dang-nhap');
});
test('admin thêm staff; staff không vào được trang admin', async () => {
    const admin = await login(ADMIN);
    const body = { discord_id: STAFF, discord_name: 'Staff', role: 'staff' };
    assert.equal((await call('/api/admin/users', { method: 'POST', cookie: admin.cookie, body })).status, 201);
    assert.equal((await call('/api/admin/users', { method: 'POST', cookie: admin.cookie, body })).status, 409);
    const staff = await login(STAFF);
    assert.equal((await (await call('/api/me', staff)).json()).role, 'staff');
    assert.equal((await call('/api/admin/users', staff)).status, 403);
});
test('trang web khác không gửi lệnh ghi được', async () => {
    const { cookie } = await login(ADMIN);
    const res = await call('/api/admin/users/2', { method: 'PUT', cookie, origin: 'https://xau.example', body: { role: 'admin', is_active: true } });
    assert.equal(res.status, 403);
});
test('khoá staff thì phiên mất hiệu lực ngay', async () => {
    const admin = await login(ADMIN), staff = await login(STAFF);
    assert.equal((await call('/api/admin/users/2', { method: 'PUT', cookie: admin.cookie, body: { role: 'staff', is_active: false } })).status, 200);
    assert.equal((await call('/api/me', staff)).status, 401);
    assert.equal((await login(STAFF)).cookie, undefined);
});
test('không khoá hoặc hạ quyền được admin cuối cùng', async () => {
    const { cookie } = await login(ADMIN);
    for (const body of [{ role: 'admin', is_active: false }, { role: 'staff', is_active: true }]) {
        assert.equal((await call('/api/admin/users/1', { method: 'PUT', cookie, body })).status, 409);
    }
});
test('mọi thay đổi có trong nhật ký', async () => {
    const { cookie } = await login(ADMIN);
    const log = await (await call('/api/admin/audit-log', { cookie })).json();
    assert.deepEqual(log.map((a) => a.action), ['user.update', 'user.create']);
    assert.equal(log[0].detail.before.is_active, true);
});
test('đăng xuất xoá phiên', async () => {
    const session = await login(ADMIN);
    await call('/auth/logout', { method: 'POST', cookie: session.cookie });
    assert.equal((await call('/api/me', session)).status, 401);
});