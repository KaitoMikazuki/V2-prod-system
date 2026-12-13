"use strict";

const FKEY = "foci.stats.filters";
let filters = JSON.parse(localStorage.getItem(FKEY) || '{"work_type":[],"label":[]}');
let period = null;   // {preset, start, end}; null = server's saved period

const picker = periodPicker($("#period"), { onChange: p => { period = p; updateGraph(true); } });

async function updateGraph(save = false) {
    const params = { work_type: filters.work_type, label: filters.label };
    if (period) Object.assign(params, period, save ? { save: 1 } : {});
    const res = await fetch(`/api/stats/overview${qs(params)}`);
    const data = await res.json();
    if (!res.ok) { toast(data.error || "Couldn't load statistics", { error: true }); return; }
    picker.setActive(data.preset, data.start, data.end);
    $("#datefilter").textContent = periodTitle(data.start, data.end);
    const parts = [];
    if (filters.work_type.length) parts.push(filters.work_type.map(w => SERIES_NAME[w]).join(", "));
    if (filters.label.length) parts.push(`labels: ${filters.label.map(l => l === "__none__" ? "no label" : l).join(", ")}`);
    $("#filter-summary").textContent = parts.length ? `Filtered — ${parts.join(" · ")}` : "All work";
    $("#in-depth").href = `/statistics/in-depth${qs({ preset: data.preset, start: data.preset === "custom" ? data.start : null, end: data.preset === "custom" ? data.end : null })}`;
    renderTiles(data.totals);
    renderGraph(data);
}

function renderTiles(t) {
    const tile = (k, v, d) => h("div", { class: "tile" }, h("div", { class: "k" }, k), h("div", { class: "v num", html: v }), d ? h("div", { class: "d" }, d) : null);
    $("#tiles").replaceChildren(
        tile("Focus time", fmtMin(t.focus_minutes), `${t.sessions} sessions`),
        tile("Points earned", fmtPts(t.earned), `${fmtPts(t.spent)} spent`),
        tile("Tasks done", String(t.tasks)),
        tile("Avg / day", fmtMin(t.avg_minutes_day), `${fmtPts(t.avg_points_day)} pts / day`),
        tile("Avg session", fmtMin(t.avg_session)),
        tile("Deep share", `${Math.round(t.deep_pct)}<small>%</small>`, `${fmtMin(t.deep_minutes)} deep · ${fmtMin(t.shallow_minutes)} shallow`),
    );
}

function renderGraph(data) {
    const days = dateRange(data.start, data.end);
    const weekly = days.length > 120;
    const bucket = d => {
        if (!weekly) return d;
        const x = parseISODate(d); x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); return isoDate(x);
    };
    const xs = [...new Set(days.map(bucket))];
    const types = ["deep", "shallow", "tdl"].filter(t => !filters.work_type.length || filters.work_type.includes(t));
    const present = types.filter(t => data.daily.some(r => r.work_type === t));
    const traces = (present.length ? present : types.slice(0, 1)).map(t => {
        const m = Object.fromEntries(xs.map(x => [x, 0]));
        const n = Object.fromEntries(xs.map(x => [x, 0]));
        data.daily.filter(r => r.work_type === t).forEach(r => { m[bucket(r.day)] += r.minutes; n[bucket(r.day)] += r.count; });
        return {
            type: "bar", name: SERIES_NAME[t], x: xs, y: xs.map(x => Math.round(m[x] * 10) / 10),
            customdata: xs.map(x => [fmtMin(m[x]), n[x]]),
            marker: { color: SERIES[t], line: { color: "#1c1b1b", width: 1 } },
            hovertemplate: t === "tdl" ? "%{customdata[1]} tasks (%{customdata[0]})<extra>Tasks</extra>" : `%{customdata[0]} · %{customdata[1]} sessions<extra>${SERIES_NAME[t]}</extra>`,
        };
    });
    const title = $("#graph-title") || $("#graph").closest(".chart-card")?.querySelector("h3");
    if (title) title.textContent = weekly ? "Minutes per week" : "Minutes per day";
    $("#graph-sub").textContent = `Stacked by work type${types.includes("tdl") ? ` · a task counts as ${FOCI_SETTINGS.task_minutes_equiv} min` : ""}`;
    $("#graph-legend").replaceChildren(...(traces.length > 1 ? traces.map(t => h("span", {}, h("i", { style: { background: t.marker.color } }), t.name)) : []));
    drawChart("graph", traces, {
        barmode: "stack", showlegend: false, hovermode: "x unified",
        xaxis: { type: "date", tickformat: weekly ? "%b %d" : "%b %d", hoverformat: weekly ? "Week of %b %d, %Y" : "%a, %b %d %Y" },
        yaxis: { title: { text: "Minutes", font: { size: 12 } } },
    });
}

/* ---------- Filters dialog ---------- */
const dialog = $("#dialog");
$("#add-filters").addEventListener("click", async () => {
    const labels = await getLabels(true);
    const box = $("#label-boxes");
    box.replaceChildren(...[{ label: "__none__", text: "No label" }, ...labels.map(l => ({ label: l.label, text: l.label }))]
        .map(l => h("label", { class: "dialog-checkbox-label" }, h("input", { type: "checkbox", name: "label", value: l.label }), l.text)));
    $$("input[name=workType]").forEach(i => { i.checked = filters.work_type.includes(i.value); });
    $$("input[name=label]").forEach(i => { i.checked = filters.label.includes(i.value); });
    dialog.showModal();
});
$("#closeButton").addEventListener("click", () => dialog.close());
$("#clearButton").addEventListener("click", () => { $$("#dialogForm input[type=checkbox]").forEach(i => { i.checked = false; }); });
$("#dialogForm").addEventListener("submit", () => {
    const fd = new FormData($("#dialogForm"));
    filters = { work_type: fd.getAll("workType"), label: fd.getAll("label") };
    localStorage.setItem(FKEY, JSON.stringify(filters));
    updateGraph();
});

updateGraph();
