/* Shared Plotly theme + period picker for the statistics pages. */
"use strict";

const SERIES = { deep: "#338ced", shallow: "#e76624", tdl: "#00a888", adjustment: "#9c9c9c" };
const SERIES_NAME = { deep: "Deep", shallow: "Shallow", tdl: "Tasks", adjustment: "Adjustments" };
const INK = { primary: "#efefef", secondary: "#9c9c9c", grid: "rgba(255,255,255,0.07)", axis: "#474747" };

function baseLayout(extra = {}) {
    return {
        paper_bgcolor: "rgba(0,0,0,0)",
        plot_bgcolor: "rgba(0,0,0,0)",
        font: { family: '"Helvetica Neue", Helvetica, Arial, sans-serif', color: INK.secondary, size: 12 },
        margin: { l: 48, r: 16, t: 10, b: 40 },
        xaxis: { gridcolor: "rgba(0,0,0,0)", linecolor: INK.axis, tickcolor: INK.axis, zeroline: false, fixedrange: true },
        yaxis: { gridcolor: INK.grid, linecolor: "rgba(0,0,0,0)", zeroline: false, fixedrange: true, rangemode: "tozero" },
        hoverlabel: { bgcolor: "#141414", bordercolor: "rgba(255,255,255,0.25)", font: { color: INK.primary, family: "Helvetica, Arial, sans-serif" } },
        legend: { orientation: "h", y: 1.12, x: 0, font: { color: INK.secondary } },
        bargap: 0.35,
        barcornerradius: 4,
        transition: { duration: 500, easing: "cubic-in-out" },
        ...extra,
    };
}
const PLOT_CONFIG = { displayModeBar: false, responsive: true };

function drawChart(el, traces, layout = {}) {
    const lay = baseLayout(layout);
    for (const ax of ["xaxis", "yaxis"]) if (layout[ax]) lay[ax] = { ...baseLayout()[ax], ...layout[ax] };
    return Plotly.react(el, traces, lay, PLOT_CONFIG);
}

/** Every date between start and end inclusive (ISO strings). */
function dateRange(start, end) {
    const out = [];
    let d = parseISODate(start); const e = parseISODate(end);
    while (d <= e) { out.push(isoDate(d)); d.setDate(d.getDate() + 1); }
    return out;
}

/* Period picker: preset chips + custom range. Calls onChange({preset, start, end}). */
const PRESETS = [["7d", "7 days"], ["30d", "30 days"], ["90d", "90 days"], ["week", "This week"], ["month", "This month"], ["year", "This year"], ["all", "All time"], ["custom", "Custom"]];
function periodPicker(container, { onChange }) {
    const chips = h("div", { class: "chip-group" });
    const startIn = h("input", { type: "date", class: "input compact", style: { width: "auto" }, "aria-label": "Start date" });
    const endIn = h("input", { type: "date", class: "input compact", style: { width: "auto" }, "aria-label": "End date" });
    const custom = h("div", { class: "row", hidden: true }, startIn, h("span", { class: "faint" }, "to"), endIn);
    let current = { preset: null };
    for (const [k, label] of PRESETS) {
        const c = h("button", { class: "chip", "data-v": k }, label);
        c.addEventListener("click", () => {
            if (k === "custom") { custom.hidden = false; setActive("custom"); if (startIn.value && endIn.value) emit(); return; }
            custom.hidden = true;
            onChange({ preset: k });
        });
        chips.append(c);
    }
    const emit = () => { if (startIn.value && endIn.value) onChange({ preset: "custom", start: startIn.value, end: endIn.value }); };
    startIn.addEventListener("change", emit);
    endIn.addEventListener("change", emit);
    function setActive(preset, start, end) {
        current = { preset, start, end };
        $$(".chip", chips).forEach(c => c.classList.toggle("on", c.dataset.v === preset));
        if (preset === "custom") { custom.hidden = false; if (start) startIn.value = start; if (end) endIn.value = end; }
    }
    container.append(chips, custom);
    return { setActive, get current() { return current; } };
}

function periodTitle(start, end) {
    if (start === end) return fmtDateLong(start);
    const s = parseISODate(start), e = parseISODate(end);
    if (s.getFullYear() === e.getFullYear()) return `${MONTHS_LONG[s.getMonth()]} ${s.getDate()} – ${MONTHS_LONG[e.getMonth()]} ${e.getDate()}, ${e.getFullYear()}`;
    return `${fmtDateLong(start)} – ${fmtDateLong(end)}`;
}
