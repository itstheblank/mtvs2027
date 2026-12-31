import { $, api, el, emptyRow, publicStatus, row, ruleset, run, time } from './chung.js';

run(async () => {
    const [tournaments, standings] = await Promise.all([api('/api/public/tournaments'), api('/api/public/standings')]);
    $('tournaments').replaceChildren(...tournaments.map((t) => row([
        el('a', t.name, { href: `/giai.html?ma=${encodeURIComponent(t.slug)}` }), ruleset(t), time(t.starts_at), publicStatus(t),
    ])));
    $('standings').replaceChildren(...standings.map((s) => {
        const tr = row([String(s.rank), s.game_name, String(s.points), String(s.best_rank), String(s.cup_titles)]);
        [...tr.children].slice(2).forEach((td) => td.classList.add('num'));
        if (s.rank <= 12) tr.classList.add('qualified');
        return tr;
    }));
    if (!standings.length) $('standings').append(emptyRow(5, 'Bảng điểm sẽ có sau khi giải đầu tiên kết thúc.'));
});
