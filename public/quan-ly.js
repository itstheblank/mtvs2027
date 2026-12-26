const $ = (id) => document.getElementById(id);
const say = (text) => { $('message').textContent = text; };

async function api(path, method = 'GET', body) {
    const res = await fetch(path, {
        method,
        headers: body ? { 'Content-Type': 'application/json' } : {},
        body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json();
    if (!res.ok) throw Object.assign(new Error(data.error), { status: res.status });
    return data;
}

// Luôn dùng textContent: tên người dùng không bao giờ được chạy như HTML.
function row(cells) {
    const tr = document.createElement('tr');
    for (const cell of cells) {
        const td = document.createElement('td');
        if (cell instanceof Node) td.append(cell); else td.textContent = cell;
        tr.append(td);
    }
    return tr;
}

function button(text, onClick) {
    const el = document.createElement('button');
    el.type = 'button';
    el.textContent = text;
    el.addEventListener('click', () => run(onClick));
    return el;
}

async function run(work) {
    try { say(''); await work(); } catch (err) { say(err.message); }
}

async function refreshAdmin() {
    const [users, log] = await Promise.all([api('/api/admin/users'), api('/api/admin/audit-log')]);
    $('users').replaceChildren(...users.map((u) => {
        const update = async (change) => {
            await api(`/api/admin/users/${u.id}`, 'PUT', { role: u.role, is_active: u.is_active, ...change });
            await start();
        };
        const actions = document.createElement('span');
        const otherRole = u.role === 'admin' ? 'staff' : 'admin';
        actions.append(
            button(`Đổi thành ${otherRole}`, () => update({ role: otherRole })), ' ',
            button(u.is_active ? 'Khoá' : 'Mở khoá', () => update({ is_active: !u.is_active }))
        );
        return row([u.discord_name, u.discord_id, u.role, u.is_active ? 'Đang dùng' : 'Đã khoá', actions]);
    }));
    $('log').replaceChildren(...log.map((a) => row([
        new Date(a.at).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' }),
        a.by ?? 'Dòng lệnh', a.action, a.target, JSON.stringify(a.detail),
    ])));
}

async function start() {
    let me = null;
    try { me = await api('/api/me'); } catch (err) { if (err.status !== 401) throw err; }
    $('login').hidden = Boolean(me);
    $('account').hidden = !me;
    $('admin').hidden = me?.role !== 'admin';
    if (!me) return;
    $('my-name').textContent = me.name;
    $('my-role').textContent = me.role;
    if (me.role === 'admin') await refreshAdmin();
}

$('logout').addEventListener('click', () => run(async () => { await api('/auth/logout', 'POST'); await start(); }));
$('add-user').addEventListener('submit', (event) => {
    event.preventDefault();
    const form = event.target;
    run(async () => {
        await api('/api/admin/users', 'POST', Object.fromEntries(new FormData(form)));
        form.reset();
        await start();
        say('Đã thêm thành viên.');
    });
});

const errors = {
    'khong-co-quyen': 'Tài khoản Discord này chưa được chỉ định vào Ban Tổ chức.',
    'dang-nhap': 'Đăng nhập không thành công, hãy thử lại.',
};
const reason = new URLSearchParams(location.search).get('loi');
history.replaceState(null, '', location.pathname);
run(start).then(() => { if (errors[reason]) say(errors[reason]); });