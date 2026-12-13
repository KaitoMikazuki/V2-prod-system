"use strict";

const TYPE_META = {
    deep: { name: "Deep", color: "var(--deep)" },
    shallow: { name: "Shallow", color: "var(--shallow)" },
    tdl: { name: "Task", color: "var(--tdl)" },
    adjustment: { name: "Adjustment", color: "var(--adjust)" },
    purchase: { name: "Purchase", color: "var(--purchase)" },
};
const F = { type: "", label: "", start: "", end: "", q: "" };
let offset = 0, entries = [];

const params = () => ({ type: F.type || null, label: F.label || null, start: F.start, end: F.end, q: F.q });

async function load(reset = true) {
    if (reset) { offset = 0; entries = []; }
    const res = await fetch(`/api/history${qs({ ...params(), offset })}`);
    const data = await res.json();
    if (!res.ok) { toast(data.error || "Couldn't load history", { error: true }); return; }
    entries = entries.concat(data.entries);
    offset = data.next_offset;
    $("#more").hidden = !data.has_more;
    const s = data.summary;
    $("#summary").replaceChildren(
        h("span", {}, h("b", {}, s.count), " entries"),
        h("span", {}, h("b", {}, `+${fmtPts(s.earned)}`), " earned"),
        h("span", {}, h("b", {}, `−${fmtPts(s.spent)}`), " spent / deducted"),
        h("span", {}, h("b", {}, fmtMin(s.minutes)), " of focus"));
    $("#export").href = `/history/export.csv${qs(params())}`;
    render();
}

function render() {
    const box = $("#timeline");
    box.replaceChildren();
    if (!entries.length) { box.append(h("p", { class: "empty" }, "Nothing here yet for these filters.")); return; }
    const groups = new Map();
    for (const e of entries) {
        const day = e.logged_at.slice(0, 10);
        if (!groups.has(day)) groups.set(day, []);
        groups.get(day).push(e);
    }
    let i = 0;
    for (const [day, list] of groups) {
        const net = list.filter(e => !e.refunded_at).reduce((a, e) => a + e.points, 0);
        const mins = list.filter(e => e.type === "deep" || e.type === "shallow").reduce((a, e) => a + e.minutes + e.seconds / 60, 0);
        const rel = relDay(day);
        const title = ["Today", "Yesterday"].includes(rel.text) ? `${rel.text} · ${fmtDateShort(day, true)}` : `${WEEKDAYS[parseISODate(day).getDay()]}, ${fmtDateShort(day, true)}`;
        const g = h("section", { class: "day-group reveal", style: { "--i": Math.min(i++, 8) } },
            h("div", { class: "day-head" }, h("h3", {}, title),
                h("span", {}, `${mins ? fmtMin(mins) + " focus · " : ""}${fmtPts(net, { sign: true })} pts net`)));
        list.forEach(e => g.append(row(e)));
        box.append(g);
    }
}

function row(e) {
    const m = TYPE_META[e.type];
    let title, sub = null;
    if (e.type === "deep" || e.type === "shallow") { title = fmtDuration(e.minutes, e.seconds); sub = e.label; }
    else if (e.type === "tdl") { title = e.task || "Completed a task"; }
    else if (e.type === "purchase") { title = e.name; }
    else { title = e.notes || "Adjustment"; }
    const t = h("div", {}, h("div", { class: "title" }, title,
        sub ? h("span", { class: "tag" }, sub) : null,
        e.type === "tdl" && e.label ? h("span", { class: "tag" }, e.label) : null,
        e.task && e.type !== "tdl" ? h("small", {}, `→ ${e.task}`) : null,
        e.refunded_at ? h("span", { class: "tag" }, "refunded") : null));
    if (e.notes && e.type !== "adjustment") t.append(h("div", { class: "notes" }, e.notes));
    const r = h("div", { class: `entry ${e.refunded_at ? "refunded" : ""}` },
        h("span", { class: "type", style: { color: m.color } }, h("i", { style: { background: m.color } }), h("span", { style: { color: "var(--text-2)" } }, m.name)),
        t,
        h("span", { class: "time" }, fmtTime12(e.logged_at.slice(11, 16))),
        h("span", { class: `amt ${e.points < 0 ? "neg" : "pos"}` }, fmtPts(e.points, { sign: true })));
    r.addEventListener("click", () => openEdit(e));
    return r;
}

/* ---------- Edit dialog ---------- */
function openEdit(e) {
    const d = $("#edit");
    const err = h("p", { class: "form-error" });
    const isFocus = e.type === "deep" || e.type === "shallow";
    const isPurchase = e.kind === "purchase";
    const fields = [];
    const dt = h("input", { type: "datetime-local", class: "input", step: 1, value: e.logged_at.replace(" ", "T") });
    let wt, mins, secs, label, notes, pts, name, preview;

    if (isFocus) {
        wt = h("select", { class: "input" }, h("option", { value: "deep" }, "Deep"), h("option", { value: "shallow" }, "Shallow"));
        wt.value = e.type;
        mins = h("input", { type: "number", class: "input", min: 0, value: e.minutes });
        secs = h("input", { type: "number", class: "input", min: 0, max: 59, value: e.seconds });
        preview = h("p", { class: "muted sans" });
        const upd = () => {
            const rate = wt.value === e.type && e.rate !== null ? e.rate : Number(FOCI_SETTINGS[`${wt.value}_rate`]) / 100;
            const p = rate * ((Number(mins.value) || 0) + (Number(secs.value) || 0) / 60);
            preview.textContent = `${fmtPts(p)} pts at ${fmtPts(rate)} / min${wt.value === e.type ? " (the rate when it was logged)" : " (current rate)"}`;
        };
        [wt, mins, secs].forEach(x => x.addEventListener("input", upd)); upd();
        fields.push(h("div", { class: "dialog-grid" }, field("Work type", wt), field("Date & time", dt)),
            h("div", { class: "dialog-grid" }, field("Minutes", mins), field("Seconds", secs)), preview);
    } else {
        fields.push(field("Date & time", dt));
    }
    if (!isPurchase) {
        label = h("input", { class: "input", value: e.label || "", maxlength: 40 });
        notes = h("input", { class: "input", value: e.notes || "", maxlength: 400 });
        if (!isFocus) {
            pts = h("input", { type: "number", class: "input", step: "0.01", value: e.points });
            fields.push(field(e.type === "adjustment" ? "Points (negative deducts)" : "Points", pts));
        }
        fields.push(h("div", { class: "combo" }, field("Label", label)), field(e.type === "adjustment" ? "Reason" : "Notes", notes));
    } else {
        name = h("input", { class: "input", value: e.name, maxlength: 80 });
        pts = h("input", { type: "number", class: "input", step: "0.01", min: 0.01, value: -e.points });
        fields.push(field("Name", name), field("Price", pts));
    }

    const del = h("button", { type: "button", class: "ghost-btn danger left" }, "Delete");
    const refund = isPurchase ? h("button", { type: "button", class: "ghost-btn" }, e.refunded_at ? "Undo refund" : "Refund") : null;
    const save = h("button", { type: "submit", class: "primary-btn small" }, "Save");
    const cancel = h("button", { type: "button", class: "ghost-btn", onclick: () => d.close() }, "Cancel");
    const form = h("form", { class: "dialog-form" },
        h("header", { class: "dialog-header" }, h("h3", {}, `Edit ${TYPE_META[e.type].name.toLowerCase()}`),
            h("p", {}, isPurchase ? "Refunding returns the points to your balance." : "Points and your balance are recalculated when you save.")),
        ...fields, err,
        h("div", { class: "dialog-actions" }, del, refund, cancel, save));
    d.replaceChildren(form);
    if (label) labelCombo(label);

    form.addEventListener("submit", async ev => {
        ev.preventDefault();
        const body = { logged_at: dt.value };
        if (isFocus) Object.assign(body, { work_type: wt.value, minutes: mins.value, seconds: secs.value });
        if (!isPurchase) Object.assign(body, { label: label.value, notes: notes.value }, pts ? { points: pts.value } : {});
        else Object.assign(body, { name: name.value, price: pts.value });
        try {
            await api("PATCH", isPurchase ? `/api/purchases/${e.id}` : `/api/logs/${e.id}`, body);
            d.close(); toast("Entry updated"); getLabels(true); load();
        } catch (x) { err.textContent = x.message; }
    });
    del.addEventListener("click", async () => {
        d.close();
        if (!(await confirmDialog("Delete this entry?", `${fmtPts(-e.points, { sign: true })} pts will be applied to your balance.`))) return;
        await api("DELETE", isPurchase ? `/api/purchases/${e.id}` : `/api/logs/${e.id}`);
        floatPoints(e.refunded_at ? 0 : -e.points, $("#balance-pill"));
        toast("Entry deleted"); load();
    });
    refund?.addEventListener("click", async () => {
        try {
            await api("POST", `/api/purchases/${e.id}/refund`, { undo: !!e.refunded_at });
            floatPoints(e.refunded_at ? e.points : -e.points, $("#balance-pill"));
            d.close(); toast(e.refunded_at ? "Refund undone" : "Purchase refunded"); load();
        } catch (x) { err.textContent = x.message; }
    });
    d.showModal();
}
function field(label, el) { return h("label", { class: "field" }, h("span", {}, label), el); }

/* ---------- Adjustment ---------- */
$("#add-adjustment").addEventListener("click", () => {
    const d = $("#edit");
    const pts = h("input", { type: "number", class: "input", step: "0.01", placeholder: "e.g. -50 or 25", required: true });
    const reason = h("input", { class: "input", maxlength: 400, required: true, placeholder: "Why?" });
    const dt = h("input", { type: "datetime-local", class: "input", step: 1 });
    const err = h("p", { class: "form-error" });
    const form = h("form", { class: "dialog-form" },
        h("header", { class: "dialog-header" }, h("h3", {}, "Manual adjustment"), h("p", {}, "Add or deduct points with a reason. Use a negative number to deduct.")),
        field("Points", pts), field("Reason", reason), field("Date & time (optional — defaults to now)", dt), err,
        h("div", { class: "dialog-actions" }, h("button", { type: "button", class: "ghost-btn", onclick: () => d.close() }, "Cancel"),
            h("button", { type: "submit", class: "primary-btn small" }, "Add adjustment")));
    form.addEventListener("submit", async ev => {
        ev.preventDefault();
        try {
            await api("POST", "/api/adjustments", { points: pts.value, notes: reason.value, logged_at: dt.value || null });
            floatPoints(Number(pts.value), $("#balance-pill"));
            d.close(); toast("Adjustment added", { points: Number(pts.value) }); load();
        } catch (x) { err.textContent = x.message; }
    });
    d.replaceChildren(form);
    d.showModal();
    pts.focus();
});
$("#edit").addEventListener("click", e => { if (e.target === e.currentTarget) e.currentTarget.close(); });

/* ---------- Filters ---------- */
$("#type-chips").addEventListener("click", e => {
    const v = e.target.dataset.v;
    if (v === undefined) return;
    F.type = v;
    $$("#type-chips .chip").forEach(c => c.classList.toggle("on", c.dataset.v === v));
    load();
});
let qTimer;
$("#f-q").addEventListener("input", e => { clearTimeout(qTimer); qTimer = setTimeout(() => { F.q = e.target.value; load(); }, 250); });
for (const [id, key] of [["#f-label", "label"], ["#f-start", "start"], ["#f-end", "end"]]) {
    $(id).addEventListener("change", e => { F[key] = e.target.value; load(); });
}
$("#more").addEventListener("click", () => load(false));

const initialType = new URLSearchParams(location.search).get("type");
if (initialType && TYPE_META[initialType]) {
    F.type = initialType;
    $$("#type-chips .chip").forEach(c => c.classList.toggle("on", c.dataset.v === initialType));
}
getLabels().then(labels => {
    $("#f-label").append(h("option", { value: "__none__" }, "No label"), ...labels.map(l => h("option", { value: l.label }, l.label)));
});
load();
