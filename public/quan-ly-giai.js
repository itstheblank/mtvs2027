import { $, STATUS, api, button, el, emptyRow, row, run, say } from './chung.js';

const TIMES = ['reg_opens_at', 'reg_closes_at', 'starts_at'];
const REGISTRATION = {
    pending: 'Chờ duyệt', approved: 'Đã duyệt', checked_in: 'Đã điểm danh', no_show: 'Vắng mặt',
    withdrawn: 'Đã rút', disqualified: 'Bị loại',
};
let me, tournaments, registrations, players, isRating = false;
const current = () => tournaments.find((t) => t.id === Number($('tournament').value));
const isAdmin = () => me.role === 'admin';

// Đổi qua lại giữa giờ UTC của máy chủ và ô nhập giờ Việt Nam (luôn UTC+7, không phụ thuộc máy).
const toInput = (iso) => (iso ? new Date(Date.parse(iso) + 7 * 3600_000).toISOString().slice(0, 16) : '');
const fromInput = (value) => (value ? `${value.slice(0, 16)}+07:00` : null);

// ---------- Giải ----------
const STEPS = {
    draft: [['published', 'Công bố lịch']],
    published: [['registration', 'Mở đăng ký'], ['draft', 'Thu về bản nháp'], ['cancelled', 'Huỷ giải']],
    registration: [['checkin', 'Mở điểm danh'], ['cancelled', 'Huỷ giải']],
    checkin: [['cancelled', 'Huỷ giải']],
};
async function setStatus(status, label) {
    const t = current();
    const warning = status === 'cancelled' ? '\nGiải đã huỷ thì KHÔNG mở lại được.' : '';
    if (!confirm(`${label}: ${t.name}?${warning}`)) return;
    await api(`/api/staff/tournaments/${t.id}/status`, 'PUT', { status });
    await refresh();
}
function showTournament() {
    const t = current();
    $('status').textContent = STATUS[t.status];
    $('status-actions').replaceChildren(...(isAdmin() ? STEPS[t.status] ?? [] : [])
        .flatMap(([status, label]) => [button(label, () => setStatus(status, label)), ' ']));
    const form = $('schedule');
    for (const name of TIMES) form.elements[name].value = toInput(t[name]);
    const canEdit = isAdmin() && ['draft', 'published', 'registration', 'checkin'].includes(t.status);
    for (const field of form.elements) field.disabled = !canEdit;
}

// ---------- Đơn đăng ký ----------
const ACTIONS = {
    registration: {
        pending: [['approved', 'Duyệt'], ['withdrawn', 'Rút']],
        approved: [['pending', 'Bỏ duyệt'], ['withdrawn', 'Rút']],
        withdrawn: [['pending', 'Khôi phục']],
    },
    checkin: {
        approved: [['checked_in', 'Điểm danh'], ['withdrawn', 'Rút']],
        checked_in: [['approved', 'Bỏ điểm danh'], ['withdrawn', 'Rút']],
        no_show: [['checked_in', 'Điểm danh muộn']],
    },
};
function showRegistrations() {
    const t = current();
    $('count').textContent = registrations.length;
    $('registrations').replaceChildren(...registrations.map((r) => {
        const actions = (ACTIONS[t.status]?.[r.status] ?? [])
            .filter(([status]) => isAdmin() || status !== 'checked_in' || new Date(t.starts_at) >= new Date())
            .flatMap(([status, label]) => [button(label, async () => {
                await api(`/api/staff/registrations/${r.id}/status`, 'PUT', { status });
                await refresh();
            }), ' ']);
        const number = (value) => (value === null ? (r.rating_at ? 'Chưa có' : '-') : value.toLocaleString('vi-VN'));
        const tr = row([r.game_name, REGISTRATION[r.status], number(r.tr), number(r.rd), el('span', actions)]);
        tr.children[2].classList.add('num');
        tr.children[3].classList.add('num');
        return tr;
    }));
    if (!registrations.length) $('registrations').append(emptyRow(5, 'Chưa có đơn nào.'));

    const tools = [];
    if (['registration', 'checkin'].includes(t.status) && registrations.length) {
        tools.push(button('Cập nhật TR/RD từ TETR.IO', updateRatings), ' ');
    }
    if (t.status === 'checkin') tools.push(button('Chốt vắng mặt', async () => {
        if (!confirm('Chuyển mọi người chưa điểm danh thành vắng mặt?')) return;
        const { count } = await api(`/api/staff/tournaments/${t.id}/no-shows`, 'POST');
        await refresh();
        say(`Đã chốt ${count} người vắng mặt.`);
    }));
    $('registration-actions').replaceChildren(...tools);
}
async function updateRatings() {
    if (isRating) throw new Error('Đang cập nhật TR/RD, hãy đợi xong.');
    isRating = true;
    const list = registrations.filter((r) => ['pending', 'approved', 'checked_in'].includes(r.status));
    const errors = [];
    try {
        for (const [i, r] of list.entries()) {
            say(`Đang lấy TR/RD ${i + 1}/${list.length}: ${r.game_name}...`);
            try {
                await api(`/api/staff/registrations/${r.id}/rating`, 'POST');
            } catch (err) {
                errors.push(`${r.game_name}: ${err.message}`);
            }
        }
    } finally {
        isRating = false;
    }
    await refresh();
    say(`Đã cập nhật ${list.length - errors.length}/${list.length} người. ${errors.join(' ')}`);
}

// ---------- Người chơi ----------
function editPlayer(p) {
    const form = $('player');
    form.reset();
    for (const name of ['id', 'game_name', 'tetrio_name', 'jstris_name', 'discord_name']) form.elements[name].value = p?.[name] ?? '';
    $('save-player').textContent = p ? 'Lưu thay đổi' : 'Thêm người chơi';
    $('cancel-edit').hidden = !p;
    if (p) form.elements.game_name.focus();
}
function showPlayers() {
    const t = current();
    const registered = new Set(registrations.map((r) => r.player_id));
    $('players').replaceChildren(...players.map((p) => {
        const actions = [button('Sửa', () => editPlayer(p)), ' '];
        if (registered.has(p.id)) actions.push('Đã có đơn');
        else if (t.status === 'registration') actions.push(button('Đăng ký vào giải', async () => {
            await api(`/api/staff/tournaments/${t.id}/registrations`, 'POST', { player_id: p.id });
            await refresh();
        }));
        return row([p.game_name, p.tetrio_name, p.jstris_name, p.discord_name, el('span', actions)]);
    }));
    if (!players.length) $('players').append(emptyRow(5, 'Không có người chơi nào.'));
}

// ---------- Tải dữ liệu ----------
let latest = 0;
async function refresh() {
    const ticket = ++latest;                     // bỏ qua kết quả cũ về muộn
    const id = $('tournament').value;
    const [newTournaments, newRegistrations, newPlayers] = await Promise.all([
        api('/api/staff/tournaments'), api(`/api/staff/tournaments/${id}/registrations`),
        api(`/api/staff/players?q=${encodeURIComponent($('search').value)}`),
    ]);
    if (ticket !== latest) return;
    [tournaments, registrations, players] = [newTournaments, newRegistrations, newPlayers];
    showTournament();
    showRegistrations();
    showPlayers();
}

$('tournament').addEventListener('change', () => run(refresh));
$('schedule').addEventListener('submit', (event) => {
    event.preventDefault();
    run(async () => {
        const form = event.target;
        const body = Object.fromEntries(TIMES.map((name) => [name, fromInput(form.elements[name].value)]));
        await api(`/api/staff/tournaments/${current().id}/schedule`, 'PUT', body);
        await refresh();
        say('Đã lưu lịch.');
    });
});
$('player').addEventListener('submit', (event) => {
    event.preventDefault();
    run(async () => {
        const { id, ...body } = Object.fromEntries(new FormData(event.target));
        await api(`/api/staff/players${id ? `/${id}` : ''}`, id ? 'PUT' : 'POST', body);
        editPlayer(null);
        await refresh();
        say(id ? 'Đã lưu người chơi.' : 'Đã thêm người chơi.');
    });
});
$('cancel-edit').addEventListener('click', () => editPlayer(null));
let typing;
$('search').addEventListener('input', () => {
    clearTimeout(typing);
    typing = setTimeout(() => run(async () => {
        const q = $('search').value;
        const found = await api(`/api/staff/players?q=${encodeURIComponent(q)}`);
        if (q !== $('search').value) return;
        players = found;
        showPlayers();
    }), 250);
});

run(async () => {
    me = await api('/api/me');
    tournaments = await api('/api/staff/tournaments');
    $('tournament').replaceChildren(...tournaments.map((t) => el('option', t.name, { value: t.id })));
    const active = tournaments.find((t) => !['finished', 'cancelled'].includes(t.status));
    if (active) $('tournament').value = active.id;
    await refresh();
    $('content').hidden = false;
});
