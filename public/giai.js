import { $, KIND, api, el, publicStatus, row, ruleset, run, time } from './chung.js';

run(async () => {
    const slug = new URLSearchParams(location.search).get('ma') ?? '';
    const t = await api(`/api/public/tournaments/${encodeURIComponent(slug)}`);
    document.title = `${t.name} - MTVS 2027`;
    $('name').textContent = t.name;
    $('info').replaceChildren(...[
        ['Loại giải', KIND[t.kind]], ['Ruleset', ruleset(t)], ['Trạng thái', publicStatus(t)],
        ['Mở đăng ký', time(t.reg_opens_at)], ['Đóng đăng ký', time(t.reg_closes_at)], ['Bắt đầu', time(t.starts_at)],
    ].flatMap(([label, value]) => [el('dt', label), el('dd', value)]));

    $('players-note').textContent = t.players_public
        ? `${t.players.length} người chơi đã được xác nhận.` : 'Danh sách được công bố sau khi đóng đăng ký.';
    $('players').replaceChildren(...t.players.map((p) =>
        el('li', p.game_name + (t.status === 'checkin' && p.checked_in ? ' ✓ đã điểm danh' : ''))));

    $('points').replaceChildren(...t.points.map((p) => {
        const tr = row([p.rank_from === p.rank_to ? `${p.rank_from}` : `${p.rank_from} - ${p.rank_to}`, String(p.points)]);
        tr.lastChild.classList.add('num');
        return tr;
    }));
    $('points-section').hidden = !t.points.length;
    $('content').hidden = false;
});
