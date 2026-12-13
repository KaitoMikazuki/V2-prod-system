"use strict";

const url = new URLSearchParams(location.search);
let period = url.get("preset") ? { preset: url.get("preset"), start: url.get("start"), end: url.get("end") } : null;
const picker = periodPicker($("#period"), { onChange: p => { period = p; load(true); } });

async function load(save = false) {
    const params = period ? { ...period, ...(save ? { save: 1 } : {}) } : {};
    const res = await fetch(`/api/stats/insights${qs(params)}`);
    const d = await res.json();
    if (!res.ok) { toast(d.error || "Couldn't load statistics", { error: true }); return; }
    picker.setActive(d.preset, d.start, d.end);
    $("#title").textContent = periodTitle(d.start, d.end);
    $("#compare-note").textContent = `Compared with ${periodTitle(d.previous.start, d.previous.end)}`;
    totals(d.totals, d.prev_totals);
    averages(d.totals, d.prev_totals);
    split(d.totals);
    streaks(d.streaks);
    heatmap(d.heatmap, d.start, d.end);
    weekday(d.weekday);
    hours(d.hours);
    labels(d.labels);
    byTask(d.tasks);
    ledger(d.ledger);
    achievements(d.achievements);
}

function delta(cur, prev, { invert = false } = {}) {
    if (!prev && !cur) return h("div", { class: "d" }, "—");
    if (!prev) return h("div", { class: "d delta-up" }, "▲ new");
    const pct = ((cur - prev) / Math.abs(prev)) * 100;
    if (Math.abs(pct) < 0.5) return h("div", { class: "d" }, "● same as before");
    const up = pct > 0;
    const good = invert ? !up : up;
    return h("div", { class: `d ${good ? "delta-up" : "delta-down"}` }, `${up ? "▲" : "▼"} ${Math.abs(pct).toFixed(0)}% vs previous`);
}
function tile(k, v, d, fmt = x => x) {
    const val = h("div", { class: "v num" }, "0");
    const t = h("div", { class: "tile" }, h("div", { class: "k" }, k), val, d);
    countUp(val, 0, v, 900, fmt);
    return t;
}

function totals(t, p) {
    $("#totals").replaceChildren(
        tile("Points earned", t.earned, delta(t.earned, p.earned), fmtPts),
        tile("Points spent", t.spent, delta(t.spent, p.spent, { invert: true }), fmtPts),
        tile("Focus time", t.focus_minutes, delta(t.focus_minutes, p.focus_minutes), fmtMin),
        tile("Tasks done", t.tasks, delta(t.tasks, p.tasks), v => String(Math.round(v))),
        tile("Sessions", t.sessions, delta(t.sessions, p.sessions), v => String(Math.round(v))),
    );
}
function averages(t, p) {
    $("#averages").replaceChildren(
        tile("Points / day", t.avg_points_day, delta(t.avg_points_day, p.avg_points_day), fmtPts),
        tile("Spending / day", t.avg_spent_day, delta(t.avg_spent_day, p.avg_spent_day, { invert: true }), fmtPts),
        tile("Focus / day", t.avg_minutes_day, delta(t.avg_minutes_day, p.avg_minutes_day), fmtMin),
        tile("Session length", t.avg_session, delta(t.avg_session, p.avg_session), fmtMin),
    );
}
function split(t) {
    const bar = $("#split");
    bar.replaceChildren(
        h("i", { style: { width: "0%", background: SERIES.deep } }),
        h("i", { style: { width: "0%", background: SERIES.shallow } }));
    requestAnimationFrame(() => {
        bar.children[0].style.width = `${t.deep_pct}%`;
        bar.children[1].style.width = `${t.shallow_pct}%`;
    });
    $("#split-legend").replaceChildren(
        h("span", {}, h("i", { style: { background: SERIES.deep } }), `Deep ${t.deep_pct}% · ${fmtMin(t.deep_minutes)}`),
        h("span", {}, h("i", { style: { background: SERIES.shallow } }), `Shallow ${t.shallow_pct}% · ${fmtMin(t.shallow_minutes)}`));
}
function streaks(s) {
    $("#streaks").replaceChildren(
        tile("Current streak", s.current, h("div", { class: "d" }, "days in a row"), v => String(Math.round(v))),
        tile("Longest streak", s.longest, h("div", { class: "d" }, s.longest_end ? `ended ${fmtDateShort(s.longest_end, true)}` : "—"), v => String(Math.round(v))),
        tile("Active days", s.active_days, h("div", { class: "d" }, `of ${s.days} in this period`), v => String(Math.round(v))),
        tile("Goal days", s.goal_days, h("div", { class: "d" }, `hit ${fmtMin(s.goal_minutes)}+ of focus`), v => String(Math.round(v))),
    );
}

/* ---------- Heatmap (HTML grid, sequential blue ramp) ---------- */
const HEAT = ["#2a2a2a", "#0f4a96", "#1b64be", "#338ced", "#84b9f3"];
function heatmap(hm, start, end) {
    const vals = hm.days.map(d => d.minutes).filter(v => v > 0).sort((a, b) => a - b);
    const q = f => vals.length ? vals[Math.min(vals.length - 1, Math.floor(f * vals.length))] : 0;
    const cuts = [q(.25), q(.5), q(.75)];
    const level = m => (m <= 0 ? 0 : m <= cuts[0] ? 1 : m <= cuts[1] ? 2 : m <= cuts[2] ? 3 : 4);
    const grid = $("#heatmap"), months = $("#heat-months");
    grid.replaceChildren(); months.replaceChildren();
    let lastMonth = -1, col = 0;
    hm.days.forEach((d, i) => {
        const dt = parseISODate(d.date);
        if (i % 7 === 0) {
            const label = dt.getMonth() !== lastMonth ? MONTHS[dt.getMonth()] : "";
            months.append(h("span", {}, label));
            lastMonth = dt.getMonth();
            col++;
        }
        const c = h("div", { class: `c ${d.date >= start && d.date <= end ? "inrange" : ""}`, style: { background: HEAT[level(d.minutes)] } });
        if (level(d.minutes) === 4) c.style.boxShadow = "0 0 6px rgba(132,185,243,.6)";
        c.addEventListener("mouseenter", () => {
            const r = c.getBoundingClientRect();
            showTip(r.left + r.width / 2, r.top, `<b>${fmtDateShort(d.date, true)}</b><br>${fmtMin(d.minutes)} focus${d.tasks ? ` · ${d.tasks} task${d.tasks === 1 ? "" : "s"}` : ""}`);
        });
        c.addEventListener("mouseleave", hideTip);
        grid.append(c);
    });
    $("#heat-scale").replaceChildren(h("span", {}, "Less"), ...HEAT.map(c => h("i", { style: { background: c } })), h("span", {}, "More"),
        h("span", { style: { marginLeft: "1rem" } }, "Outlined squares are inside the selected period"));
}

function weekday(rows) {
    const max = Math.max(...rows.map(r => r.avg_minutes));
    drawChart("weekday", [{
        type: "bar", x: rows.map(r => r.day), y: rows.map(r => r.avg_minutes),
        marker: { color: rows.map(r => (r.avg_minutes === max && max > 0 ? "#84b9f3" : SERIES.deep)) },
        customdata: rows.map(r => [fmtMin(r.avg_minutes), fmtMin(r.total_minutes)]),
        hovertemplate: "%{x}: %{customdata[0]} on average<br>%{customdata[1]} total<extra></extra>",
    }], { yaxis: { ticksuffix: "m" } });
}
function hours(d) {
    const labels = [...Array(24).keys()].map(hh => `${hh % 12 || 12}${hh < 12 ? "a" : "p"}`);
    const max = Math.max(...d.hours);
    drawChart("hours", [{
        type: "bar", x: labels, y: d.hours,
        marker: { color: d.hours.map(v => (v === max && max > 0 ? "#84b9f3" : SERIES.deep)) },
        customdata: d.hours.map(fmtMin),
        hovertemplate: "%{x}: %{customdata}<extra></extra>",
    }], { bargap: 0.2, yaxis: { ticksuffix: "m" }, xaxis: { tickvals: labels.filter((_, i) => i % 3 === 0) } });
    $("#hours-sub").textContent = `Minutes spread across the hours each session covered${d.skipped ? ` · ${d.skipped} back-dated entr${d.skipped === 1 ? "y" : "ies"} without a time excluded` : ""}`;
}
function labels(rows) {
    if (!rows.length) { $("#labels").replaceChildren(h("p", { class: "empty" }, "No focus logged in this period")); return; }
    const r = [...rows].reverse();
    drawChart("labels", [{
        type: "bar", orientation: "h", y: r.map(x => x.label), x: r.map(x => x.minutes),
        marker: { color: r.map(x => (x.label === "No label" || x.label === "Other" ? "#5a5a5a" : SERIES.deep)) },
        customdata: r.map(x => [fmtMin(x.minutes), x.sessions]),
        hovertemplate: "%{y}: %{customdata[0]} · %{customdata[1]} sessions<extra></extra>",
        text: r.map(x => fmtMin(x.minutes)), textposition: "outside", textfont: { color: INK.secondary }, cliponaxis: false,
    }], { margin: { l: 110, r: 50, t: 10, b: 30 }, xaxis: { showticklabels: false, gridcolor: "rgba(0,0,0,0)" }, yaxis: { automargin: true, gridcolor: "rgba(0,0,0,0)" } });
}
function byTask(rows) {
    const box = $("#by-task");
    if (!rows.length) {
        box.replaceChildren(h("p", { class: "empty" }, "No sessions linked to tasks yet. Pick a task in the timer or log forms to see it here."));
        return;
    }
    box.replaceChildren(h("table", { class: "list" },
        h("thead", {}, h("tr", {}, h("th", {}, "Task"), h("th", { class: "r" }, "Sessions"), h("th", { class: "r" }, "Focus"))),
        h("tbody", {}, ...rows.map(r => h("tr", {},
            h("td", {}, r.content, r.done ? h("span", { class: "tag" }, "done") : null),
            h("td", { class: "r" }, r.sessions), h("td", { class: "r" }, fmtMin(r.minutes)))))));
}
function ledger(l) {
    const x = l.rows.map(r => r.bucket);
    const per = { day: "day", week: "week", month: "month" }[l.size];
    $("#ledger-sub").textContent = `Per ${per}`;
    drawChart("ledger", [
        { type: "bar", name: "Earned", x, y: l.rows.map(r => r.earned), marker: { color: SERIES.deep }, hovertemplate: "Earned %{y:,.2f}<extra></extra>" },
        { type: "bar", name: "Spent", x, y: l.rows.map(r => r.spent), marker: { color: SERIES.shallow }, hovertemplate: "Spent %{y:,.2f}<extra></extra>" },
    ], { barmode: "group", bargap: 0.3, bargroupgap: 0.08, showlegend: false, hovermode: "x unified",
         xaxis: { type: "date", hoverformat: per === "week" ? "Week of %b %d, %Y" : per === "month" ? "%B %Y" : "%a, %b %d" } });
    drawChart("balance-chart", [{
        type: "scatter", mode: "lines", x, y: l.rows.map(r => r.balance), line: { color: "#efefef", width: 2, shape: "linear" },
        fill: "tozeroy", fillcolor: "rgba(255,255,255,0.05)",
        hovertemplate: "%{y:,.2f} pts<extra></extra>",
    }], { hovermode: "x unified", xaxis: { type: "date", hoverformat: "%b %d, %Y" } });
}
function achievements(list) {
    const on = list.filter(a => a.unlocked_at).length;
    $("#ach-count").textContent = `${on} of ${list.length} unlocked`;
    $("#achievements").replaceChildren(...list.map(a => h("div", { class: `ach ${a.unlocked_at ? "on" : ""}` },
        h("div", { class: "ic" }, ACH_ICONS[a.key] || "★"),
        h("b", {}, a.name),
        h("p", {}, a.description),
        a.unlocked_at ? h("p", {}, `Unlocked ${fmtDateShort(a.unlocked_at.slice(0, 10), true)}`)
            : h("div", { class: "progress" }, h("i", { style: { width: `${a.progress * 100}%` } })))));
}

load(!!period);
