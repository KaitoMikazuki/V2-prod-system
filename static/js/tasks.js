/* Todoist-style to-do list: one list, sections, nested subtasks, quick add with
   natural-language dates/priorities, drag & drop, recurring tasks, points. */
"use strict";

const S = {
    sections: [],
    tasks: [],          // open tasks + completed subtasks of open parents
    completed: [],      // all completed (only when "Completed" is on)
    showCompleted: localStorage.getItem("foci.tasks.showCompleted") === "1",
    sort: localStorage.getItem("foci.tasks.sort") || "manual",
    detailId: null,
};
const PRIO_COLORS = { 1: "var(--p1)", 2: "var(--p2)", 3: "var(--p3)", 4: "var(--p4)" };
const PRIO_POINTS = p => Number(FOCI_SETTINGS[`task_points_p${p}`] ?? 400) / 100;

/* ---------- Data ---------- */
async function load() {
    const data = await fetch(`/api/tasks${S.showCompleted ? "?completed=1" : ""}`).then(r => r.json());
    S.sections = data.sections;
    S.tasks = data.tasks;
    S.completed = data.completed;
    render();
    if (S.detailId && $("#detail").open) renderDetail(S.detailId);
}
const allTasks = () => {
    const seen = new Set(S.tasks.map(t => t.id));
    return [...S.tasks, ...S.completed.filter(t => !seen.has(t.id))];
};
const byId = id => allTasks().find(t => t.id === id);
function childrenOf(parentId, sectionId, { includeDone = S.showCompleted } = {}) {
    let list = allTasks().filter(t => t.parent_id === parentId && (parentId !== null || t.section_id === sectionId));
    if (!includeDone) list = list.filter(t => !t.completed_at);
    return sortTasks(list);
}
function sortTasks(list) {
    const done = t => (t.completed_at ? 1 : 0);
    const cmp = {
        manual: (a, b) => a.position - b.position || a.id - b.id,
        date: (a, b) => (a.due_date || "9999").localeCompare(b.due_date || "9999") || (a.due_time || "99").localeCompare(b.due_time || "99") || a.priority - b.priority,
        priority: (a, b) => a.priority - b.priority || (a.due_date || "9999").localeCompare(b.due_date || "9999"),
    }[S.sort];
    return [...list].sort((a, b) => done(a) - done(b) || cmp(a, b));
}
function subtaskCounts(id) {
    const kids = allTasks().filter(t => t.parent_id === id);
    return { total: kids.length, done: kids.filter(t => t.completed_at).length };
}

/* ---------- Quick add ---------- */
function quickAdd({ sectionId = null, parentId = null, inline = false, onClose = null, autofocus = false, placeholder = "Task name" } = {}) {
    const dismissed = new Set();
    const manual = {};     // chip selections; a key set to null means "cleared"
    let parsed = null;

    const input = h("input", { type: "text", placeholder, "aria-label": "Task name", maxlength: 500 });
    const backdrop = h("div", { class: "hl-backdrop", "aria-hidden": "true" });
    const desc = h("input", { type: "text", class: "qa-desc", placeholder: "Description", maxlength: 5000 });
    const meta = h("div", { class: "qa-meta" });
    const submit = h("button", { type: "button", class: "primary-btn small", disabled: true }, "Add task");
    const hint = h("span", { class: "hint" }, "Try: “essay friday 3pm p1”, “gym every mon, wed”, “+10pts”, “/section”");
    const root = h("div", { class: `quick-add ${inline ? "inline" : ""}` },
        h("div", { class: "hl-wrap" }, backdrop, input), desc, meta,
        h("div", { class: "qa-footer" }, hint,
            inline ? h("button", { type: "button", class: "ghost-btn", onclick: () => close() }, "Cancel") : null, submit));

    const eff = () => {
        const p = parsed || {};
        const pick = k => (k in manual ? manual[k] : p[k]);
        let section_id = "section_id" in manual ? manual.section_id : (p.section_id ?? sectionId);
        return {
            content: p.content ?? "",
            due_date: pick("due_date"), due_time: pick("due_time"),
            priority: pick("priority") || 4, points: pick("points"),
            recurrence: pick("recurrence"), recurrence_text: pick("recurrence_text"),
            section_id,
        };
    };
    const tokenText = type => parsed?.tokens.find(k => k.type === type || (type === "date" && k.type === "recur"))?.text;

    function update() {
        parsed = FociNLP.parse(input.value, { sections: S.sections, dismissed });
        backdrop.innerHTML = FociNLP.highlight(input.value, parsed.tokens);
        backdrop.scrollLeft = input.scrollLeft;
        const e = eff();
        submit.disabled = !e.content;
        renderMeta(e);
    }
    function clearKey(keys, tokenType) {
        const tt = tokenText(tokenType);
        if (tt && !keys.some(k => k in manual)) dismissed.add(tt.toLowerCase());
        keys.forEach(k => { manual[k] = null; });
        update(); input.focus();
    }
    function chip(iconName, label, isSet, onClick, onClear, color) {
        const c = h("button", { type: "button", class: `meta-chip ${isSet ? "set" : ""}`, style: color ? { color } : null });
        c.append(icon(iconName), h("span", {}, label));
        if (isSet && onClear) {
            const x = h("span", { class: "x", title: "Clear", role: "button" }, "✕");
            x.addEventListener("click", ev => { ev.stopPropagation(); onClear(); });
            c.append(x);
        }
        if (onClick) c.addEventListener("click", ev => onClick(ev, c));
        return c;
    }
    function renderMeta(e) {
        meta.replaceChildren();
        // Date chip with native picker overlay
        const dateLabel = e.due_date ? `${relDay(e.due_date).text}${e.due_time ? " " + fmtTime12(e.due_time) : ""}` : "Date";
        const dc = chip("calendar", dateLabel, !!e.due_date, null, () => clearKey(["due_date", "due_time", "recurrence", "recurrence_text"], "date"));
        if (e.due_date) dc.classList.add("due", ...[relDay(e.due_date).cls].filter(Boolean));
        const picker = h("input", { type: "date", value: e.due_date || "", "aria-label": "Pick a date" });
        picker.addEventListener("change", () => { manual.due_date = picker.value || null; update(); });
        dc.append(picker);
        meta.append(dc);
        if (e.due_date) {
            const tc = chip("clock", e.due_time ? fmtTime12(e.due_time) : "Time", !!e.due_time, null, () => clearKey(["due_time"], "time"));
            const tp = h("input", { type: "time", value: e.due_time || "", "aria-label": "Pick a time" });
            tp.addEventListener("change", () => { manual.due_time = tp.value || null; update(); });
            tc.append(tp);
            meta.append(tc);
        }
        meta.append(chip(e.priority < 4 ? "flagFill" : "flag", e.priority < 4 ? `P${e.priority}` : "Priority", e.priority < 4,
            (ev, el) => showMenu(el, [1, 2, 3, 4].map(p => ({ icon: flagIcon(p), label: `Priority ${p}`, fn: () => { manual.priority = p; update(); input.focus(); } }))),
            () => clearKey(["priority"], "priority"), e.priority < 4 ? PRIO_COLORS[e.priority] : null));
        meta.append(chip("repeat", e.recurrence ? (e.recurrence_text || FociNLP.describeRule(e.recurrence)) : "Repeat", !!e.recurrence,
            (ev, el) => showMenu(el, repeatPresets(rule => { manual.recurrence = rule.recurrence; manual.recurrence_text = rule.recurrence_text; if (!eff().due_date) manual.due_date = rule.due_date; update(); input.focus(); })),
            () => clearKey(["recurrence", "recurrence_text"], "recur")));
        const pts = e.points ?? PRIO_POINTS(e.priority);
        meta.append(chip("coin", `${fmtPts(pts)} pts`, e.points !== null && e.points !== undefined,
            async (ev, el) => {
                const v = await promptDialog("Points for this task", { message: "Leave empty to use the priority default.", value: e.points ?? "", type: "number", placeholder: String(fmtPts(PRIO_POINTS(e.priority))) });
                if (v === null) return;
                manual.points = v.trim() === "" ? null : Math.max(0, Number(v) || 0);
                update(); input.focus();
            }, () => clearKey(["points"], "points")));
        if (!parentId && S.sections.length) {
            const sec = S.sections.find(s => s.id === e.section_id);
            meta.append(chip("section", sec ? sec.name : "No section", !!sec,
                (ev, el) => showMenu(el, [{ label: "No section", fn: () => { manual.section_id = null; update(); } },
                    ...S.sections.map(s => ({ icon: "section", label: s.name, fn: () => { manual.section_id = s.id; update(); input.focus(); } }))]),
                null));
        }
    }

    async function save() {
        const e = eff();
        if (!e.content) return;
        const body = { content: e.content, description: desc.value, priority: e.priority, due_date: e.due_date,
            due_time: e.due_time, recurrence: e.recurrence, recurrence_text: e.recurrence_text, points: e.points,
            section_id: e.section_id, parent_id: parentId };
        // Clear immediately (like Todoist) so you can keep typing the next task while this one saves.
        const typed = input.value, typedDesc = desc.value;
        input.value = ""; desc.value = ""; dismissed.clear();
        Object.keys(manual).forEach(k => delete manual[k]);
        update();
        input.focus();
        try {
            const res = await api("POST", "/api/tasks", body);
            lastCreated = res.task.id;
            await load();
        } catch {
            if (!input.value) { input.value = typed; desc.value = typedDesc; update(); }
        }
    }
    function close() { root.remove(); onClose?.(); }

    input.addEventListener("input", update);
    input.addEventListener("scroll", () => { backdrop.scrollLeft = input.scrollLeft; });
    for (const el of [input, desc]) {
        el.addEventListener("keydown", ev => {
            if (ev.key === "Enter" && !ev.isComposing) { ev.preventDefault(); save(); }
            else if (ev.key === "Escape" && inline) { ev.preventDefault(); close(); }
        });
    }
    submit.addEventListener("click", save);
    update();
    if (autofocus) setTimeout(() => input.focus(), 0);
    root.focusInput = () => input.focus();
    return root;
}
let lastCreated = null;

function repeatPresets(apply) {
    const opts = ["every day", "every weekday", "every week", "every other week", "every month", "every year"];
    return [
        ...opts.map(text => ({ icon: "repeat", label: text, fn: () => { const p = FociNLP.parse(text); apply(p); } })),
        "-",
        { icon: "edit", label: "Custom…", fn: async () => {
            const text = await promptDialog("Custom repeat", { message: "e.g. “every mon, wed and fri”, “every 3 days”, “every 15th”", placeholder: "every …", ok: "Set" });
            if (!text) return;
            const p = FociNLP.parse(text.toLowerCase().startsWith("every") || /ly$/.test(text.trim()) ? text : `every ${text}`);
            if (!p.recurrence) { toast("Couldn't understand that repeat", { error: true }); return; }
            apply(p);
        } },
    ];
}
function flagIcon(p) { const i = icon(p < 4 ? "flagFill" : "flag"); i.setAttribute("class", "flag"); i.style.color = PRIO_COLORS[p]; return i; }

/* ---------- Rendering ---------- */
function render() {
    const list = $("#task-list");
    const scroll = scrollY;
    list.replaceChildren();
    const open = S.tasks.filter(t => !t.completed_at);
    const overdue = open.filter(t => t.due_date && t.due_date < todayISO()).length;
    const today = open.filter(t => t.due_date === todayISO()).length;
    $("#task-count").textContent = `${open.length} open · ${today} due today${overdue ? ` · ${overdue} overdue` : ""}`;

    // Root (no section)
    const rootBox = h("div", { class: "t-section", dataset: { section: "" } });
    rootBox.append(renderList(null, null, 0), addTaskButton(null, rootBox));
    list.append(rootBox);

    for (const sec of S.sections) list.append(renderSection(sec));
    list.append(addSectionButton());
    scrollTo(0, scroll);
    lastCreated = null;
}

function renderSection(sec) {
    const box = h("div", { class: "t-section", dataset: { section: sec.id } });
    const count = allTasks().filter(t => t.section_id === sec.id && !t.completed_at).length;
    const caret = h("button", { class: `icon-btn caret ${sec.collapsed ? "collapsed" : ""}`, title: sec.collapsed ? "Expand" : "Collapse", html: ICON.caret });
    caret.addEventListener("click", async () => { await api("PATCH", `/api/sections/${sec.id}`, { collapsed: !sec.collapsed }); load(); });
    const title = h("h3", {}, sec.name);
    title.addEventListener("dblclick", () => renameSection(sec, title));
    const more = h("button", { class: "icon-btn", title: "Section options", html: ICON.dots });
    more.addEventListener("click", e => {
        e.stopPropagation();
        showMenu(more, [
            { icon: "edit", label: "Rename", fn: () => renameSection(sec, title) },
            { label: "↑  Move up", fn: async () => { await api("PATCH", `/api/sections/${sec.id}`, { direction: "up" }); load(); } },
            { label: "↓  Move down", fn: async () => { await api("PATCH", `/api/sections/${sec.id}`, { direction: "down" }); load(); } },
            "-",
            { icon: "trash", label: "Delete section", danger: true, fn: async () => {
                if (!(await confirmDialog(`Delete “${sec.name}”?`, `This deletes the section and its ${count} open task${count === 1 ? "" : "s"}. Points already earned stay.`))) return;
                await api("DELETE", `/api/sections/${sec.id}`); load();
            } },
        ]);
    });
    const head = h("div", { class: "t-section-head" }, caret, title, h("span", { class: "n" }, count || ""), h("span", { class: "spacer" }), more);
    wireDropOnHeader(head, sec.id);
    box.append(head);
    if (!sec.collapsed) box.append(renderList(null, sec.id, 0), addTaskButton(sec.id, box));
    return box;
}

function renameSection(sec, titleEl) {
    const inp = h("input", { class: "input compact", value: sec.name, style: { maxWidth: "360px" } });
    titleEl.replaceWith(inp);
    inp.focus(); inp.select();
    let done = false;
    const finish = async save => {
        if (done) return; done = true;
        if (save && inp.value.trim() && inp.value.trim() !== sec.name) await api("PATCH", `/api/sections/${sec.id}`, { name: inp.value });
        load();
    };
    inp.addEventListener("keydown", e => { if (e.key === "Enter") finish(true); if (e.key === "Escape") finish(false); });
    inp.addEventListener("blur", () => finish(true));
}

function renderList(parentId, sectionId, depth) {
    const wrap = h("div", { class: depth ? "t-children" : "t-list" });
    for (const t of childrenOf(parentId, sectionId)) {
        wrap.append(renderTask(t, depth));
        const kids = childrenOf(t.id, sectionId);
        if (kids.length && !t.collapsed) wrap.append(renderList(t.id, sectionId, depth + 1));
    }
    return wrap;
}

function dueNode(t) {
    if (!t.due_date) return null;
    const r = relDay(t.due_date);
    const node = h("span", { class: `due ${t.completed_at ? "" : r.cls}` }, icon("calendar"), r.text + (t.due_time ? ` ${fmtTime12(t.due_time)}` : ""));
    if (t.recurrence) node.append(icon("repeat"));
    return node;
}

function renderTask(t, depth, { inDetail = false } = {}) {
    const counts = subtaskCounts(t.id);
    const check = h("button", { class: `check p${t.priority} ${t.completed_at ? "done" : ""}`, title: t.completed_at ? "Mark as not done" : "Complete", "aria-label": "Complete task", html: ICON.check });
    check.addEventListener("click", e => { e.stopPropagation(); toggleComplete(t, row, check); });

    const meta = h("div", { class: "meta" });
    const due = dueNode(t);
    if (due) meta.append(due);
    if (counts.total) meta.append(h("span", {}, icon("subtask"), `${counts.done}/${counts.total}`));
    meta.append(h("span", { class: "pts" }, `+${fmtPts(t.points)} pts`));
    if (inDetail === false && t.parent_id === null && t.section_id && S.sort !== "manual") { /* section shown by grouping already */ }

    const actions = h("div", { class: "actions" });
    const editBtn = h("button", { class: "icon-btn", title: "Edit", html: ICON.edit });
    editBtn.addEventListener("click", e => { e.stopPropagation(); openDetail(t.id); });
    const moreBtn = h("button", { class: "icon-btn", title: "More", html: ICON.dots });
    moreBtn.addEventListener("click", e => { e.stopPropagation(); taskMenu(t, moreBtn); });
    actions.append(editBtn, moreBtn);

    const body = h("div", { class: "body" }, h("div", { class: "content" }, t.content));
    if (t.description) body.append(h("div", { class: "desc" }, t.description.split("\n")[0]));
    body.append(meta);

    const grip = h("span", { class: "grip", html: ICON.grip, title: "Drag to move" });
    const row = h("div", { class: `task ${t.completed_at ? "completed" : ""} ${t.id === lastCreated ? "fresh" : ""}`, dataset: { id: t.id } }, grip, check, body, actions);
    if (counts.total && !inDetail) {
        const caret = h("button", { class: `icon-btn caret ${t.collapsed ? "collapsed" : ""}`, title: t.collapsed ? "Show subtasks" : "Hide subtasks", html: ICON.caret });
        caret.addEventListener("click", async e => { e.stopPropagation(); await api("PATCH", `/api/tasks/${t.id}`, { collapsed: !t.collapsed }); load(); });
        row.append(caret);
    }
    row.addEventListener("click", () => openDetail(t.id));
    if (!inDetail) wireDrag(row, t);
    return row;
}

let openInline;   // section id whose inline "Add task" is open (undefined = none; null = no-section list)
function addTaskButton(sectionId, box) {
    const btn = h("button", { class: "add-task-btn", type: "button" }, h("span", { class: "plus", html: ICON.plus }), "Add task");
    const open = () => {
        btn.hidden = true;
        openInline = sectionId;
        const qa = quickAdd({ sectionId, inline: true, onClose: () => { btn.hidden = false; openInline = undefined; } });
        btn.after(qa);
        qa.focusInput();
    };
    btn.addEventListener("click", open);
    if (openInline === sectionId) queueMicrotask(open);   // survive list re-renders
    if (sectionId === null) wireDropOnHeader(btn, null);
    return btn;
}

function addSectionButton() {
    const btn = h("button", { class: "add-section-btn", type: "button" }, "Add section");
    btn.addEventListener("click", () => {
        const inp = h("input", { class: "input compact", placeholder: "Section name", maxlength: 80 });
        const add = h("button", { class: "primary-btn small" }, "Add section");
        const cancel = h("button", { class: "ghost-btn" }, "Cancel");
        const row = h("div", { class: "section-input" }, inp, add, cancel);
        btn.replaceWith(row);
        inp.focus();
        const go = async () => { if (!inp.value.trim()) return; await api("POST", "/api/sections", { name: inp.value }); load(); };
        add.addEventListener("click", go);
        cancel.addEventListener("click", () => row.replaceWith(addSectionButton()));
        inp.addEventListener("keydown", e => { if (e.key === "Enter") go(); if (e.key === "Escape") row.replaceWith(addSectionButton()); });
    });
    return btn;
}

/* ---------- Task actions ---------- */
async function toggleComplete(t, row, check) {
    if (t.completed_at) {
        const res = await api("POST", `/api/tasks/${t.id}/uncomplete`, {});
        floatPoints(res.points, check);
        toast(`Reopened “${t.content}”`, { points: res.points });
        return load();
    }
    check.classList.add("done", "popping");
    if (!t.recurrence) row?.classList.add("completing");
    const res = await api("POST", `/api/tasks/${t.id}/complete`).catch(() => null);
    if (!res) { check.classList.remove("done", "popping"); row?.classList.remove("completing"); return; }
    floatPoints(res.points, check);
    const undo = async () => {
        const body = res.recurring ? { log_ids: res.log_ids, previous_due: res.previous_due } : { with_subtasks: true };
        const u = await api("POST", `/api/tasks/${t.id}/uncomplete`, body);
        floatPoints(u.points, $("#balance-pill"));
        load();
    };
    toast(res.recurring ? `Done — next due ${relDay(res.task.due_date).text.toLowerCase()}` : `Completed “${t.content}”`,
        { points: res.points, action: { label: "Undo", fn: undo }, timeout: 6000 });
    setTimeout(load, res.recurring ? 450 : 750);
}

function taskMenu(t, anchor) {
    const setDue = d => async () => { await api("PATCH", `/api/tasks/${t.id}`, { due_date: d }); load(); };
    const t0 = new Date(); t0.setHours(0, 0, 0, 0);
    const plus = n => { const d = new Date(t0); d.setDate(d.getDate() + n); return FociNLP.iso(d); };
    const nextMon = (() => { const d = new Date(t0); d.setDate(d.getDate() + ((8 - d.getDay()) % 7 || 7)); return FociNLP.iso(d); })();
    showMenu(anchor, [
        { icon: "edit", label: "Open / edit", fn: () => openDetail(t.id) },
        { icon: "subtask", label: "Add sub-task", fn: () => openDetail(t.id, { addSub: true }) },
        "-",
        { icon: "calendar", label: "Today", fn: setDue(plus(0)) },
        { icon: "calendar", label: "Tomorrow", fn: setDue(plus(1)) },
        { icon: "calendar", label: "Next week", fn: setDue(nextMon) },
        { icon: "x", label: "No date", fn: async () => { await api("PATCH", `/api/tasks/${t.id}`, { due_date: null, due_time: null, recurrence: null }); load(); } },
        "-",
        ...[1, 2, 3, 4].map(p => ({ icon: flagIcon(p), label: `Priority ${p}${p === t.priority ? "  ✓" : ""}`, fn: async () => { await api("PATCH", `/api/tasks/${t.id}`, { priority: p }); load(); } })),
        "-",
        ...(t.parent_id === null ? [{ icon: "section", label: "Move to…", fn: () => showMenu(anchor, [
            { label: "No section", fn: () => moveTask(t.id, { section_id: null, parent_id: null }) },
            ...S.sections.map(s => ({ icon: "section", label: s.name, fn: () => moveTask(t.id, { section_id: s.id, parent_id: null }) })),
        ]) }] : [{ icon: "section", label: "Make top-level task", fn: () => moveTask(t.id, { section_id: t.section_id, parent_id: null }) }]),
        { icon: "trash", label: "Delete", danger: true, fn: () => deleteTask(t) },
    ]);
}

async function deleteTask(t) {
    const n = subtaskCounts(t.id).total;
    if (!(await confirmDialog("Delete task?", `“${t.content}”${n ? ` and its ${n} sub-task${n === 1 ? "" : "s"}` : ""} will be deleted. Points already earned stay.`))) return false;
    await api("DELETE", `/api/tasks/${t.id}`);
    load();
    return true;
}
async function moveTask(id, target) { await api("POST", `/api/tasks/${id}/move`, { before_id: null, ...target }); load(); }

/* ---------- Drag & drop ---------- */
let dragId = null, dropLine = h("div", { class: "drop-line" }), dropTarget = null;
function descendants(id) { const out = []; const walk = p => allTasks().filter(t => t.parent_id === p).forEach(c => { out.push(c.id); walk(c.id); }); walk(id); return out; }
function wireDrag(row, t) {
    row.draggable = S.sort === "manual" && !t.completed_at;
    row.addEventListener("dragstart", e => {
        dragId = t.id; row.classList.add("dragging");
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/plain", String(t.id));
    });
    row.addEventListener("dragend", () => { dragId = null; row.classList.remove("dragging"); dropLine.remove(); dropTarget = null; });
    row.addEventListener("dragover", e => {
        if (dragId === null || dragId === t.id || descendants(dragId).includes(t.id)) return;
        e.preventDefault();
        const r = row.getBoundingClientRect();
        const after = e.clientY > r.top + r.height / 2;
        const nest = after && e.clientX > r.left + 90 && !t.completed_at;
        dropLine.style.marginLeft = nest ? "60px" : "0";
        if (after) row.after(dropLine); else row.before(dropLine);
        if (nest) dropTarget = { parent_id: t.id, section_id: t.section_id, before_id: null };
        else if (!after) dropTarget = { parent_id: t.parent_id, section_id: t.section_id, before_id: t.id };
        else {
            const sibs = childrenOf(t.parent_id, t.section_id, { includeDone: false }).filter(x => x.id !== dragId);
            const i = sibs.findIndex(x => x.id === t.id);
            dropTarget = { parent_id: t.parent_id, section_id: t.section_id, before_id: sibs[i + 1]?.id ?? null };
        }
    });
    row.addEventListener("drop", e => { e.preventDefault(); doDrop(); });
}
function wireDropOnHeader(el, sectionId) {
    el.addEventListener("dragover", e => {
        if (dragId === null) return;
        e.preventDefault();
        dropLine.style.marginLeft = "0";
        el.after(dropLine);
        const first = childrenOf(null, sectionId, { includeDone: false }).find(x => x.id !== dragId);
        dropTarget = { parent_id: null, section_id: sectionId, before_id: el.classList.contains("t-section-head") ? first?.id ?? null : null };
    });
    el.addEventListener("drop", e => { e.preventDefault(); doDrop(); });
}
async function doDrop() {
    const id = dragId, target = dropTarget;
    dropLine.remove();
    if (id === null || !target) return;
    await api("POST", `/api/tasks/${id}/move`, target);
    load();
}

/* ---------- Detail dialog ---------- */
function openDetail(id, { addSub = false } = {}) {
    S.detailId = id;
    renderDetail(id, { addSub });
    const d = $("#detail");
    if (!d.open) d.showModal();
}
let openSubFor = null;
$("#detail").addEventListener("close", () => { S.detailId = null; openSubFor = null; load(); });
$("#detail").addEventListener("click", e => { if (e.target === e.currentTarget) e.currentTarget.close(); });

function renderDetail(id, { addSub = false } = {}) {
    const t = byId(id);
    const d = $("#detail");
    if (!t) { d.close(); return; }
    const patch = async body => { await api("PATCH", `/api/tasks/${t.id}`, body); await load(); };

    // Breadcrumbs
    const crumbs = h("div", { class: "crumbs" });
    const sec = S.sections.find(s => s.id === t.section_id);
    crumbs.append(h("span", {}, sec ? sec.name : "Tasks"));
    const chain = []; let p = t.parent_id;
    while (p) { const pt = byId(p); if (!pt) break; chain.unshift(pt); p = pt.parent_id; }
    chain.forEach(pt => { crumbs.append(h("span", {}, "›")); const a = h("a", {}, pt.content); a.addEventListener("click", () => openDetail(pt.id)); crumbs.append(a); });
    const closeBtn = h("button", { class: "icon-btn", title: "Close", html: ICON.x, style: { marginLeft: "auto" } });
    closeBtn.addEventListener("click", () => d.close());
    crumbs.append(closeBtn);

    // Title with live highlighting; parsed tokens update the task when saved.
    const check = h("button", { class: `check p${t.priority} ${t.completed_at ? "done" : ""}`, html: ICON.check, title: "Complete" });
    check.addEventListener("click", () => toggleComplete(t, null, check));
    const tInput = h("input", { type: "text", value: t.content, maxlength: 500, "aria-label": "Task name" });
    const tBack = h("div", { class: "hl-backdrop" });
    let tParsed = null;
    const tUpdate = () => { tParsed = FociNLP.parse(tInput.value, { sections: S.sections }); tBack.innerHTML = FociNLP.highlight(tInput.value, tParsed.tokens); };
    tInput.addEventListener("input", tUpdate);
    tInput.addEventListener("scroll", () => { tBack.scrollLeft = tInput.scrollLeft; });
    const saveTitle = async () => {
        tUpdate();
        if (!tParsed.content) { tInput.value = t.content; tUpdate(); return; }
        const body = {};
        if (tParsed.content !== t.content) body.content = tParsed.content;
        if (tParsed.due_date) body.due_date = tParsed.due_date;
        if (tParsed.due_time) body.due_time = tParsed.due_time;
        if (tParsed.priority) body.priority = tParsed.priority;
        if (tParsed.points !== null) body.points = tParsed.points;
        if (tParsed.recurrence) { body.recurrence = tParsed.recurrence; body.recurrence_text = tParsed.recurrence_text; }
        if (Object.keys(body).length) await patch(body);
    };
    tInput.addEventListener("keydown", e => { if (e.key === "Enter") { e.preventDefault(); tInput.blur(); } });
    tInput.addEventListener("blur", saveTitle);
    tUpdate();

    const desc = h("textarea", { class: "desc", placeholder: "Description", maxlength: 5000 });
    desc.value = t.description || "";
    desc.addEventListener("blur", () => { if ((desc.value || null) !== (t.description || null)) patch({ description: desc.value }); });

    // Subtasks
    const kids = allTasks().filter(x => x.parent_id === t.id);
    const counts = subtaskCounts(t.id);
    const prog = h("div", { class: "progress" }, h("i", { style: { width: counts.total ? `${(counts.done / counts.total) * 100}%` : "0" } }));
    const subHead = h("div", { class: "sub-head" }, "Sub-tasks", h("span", { class: "faint" }, counts.total ? `${counts.done}/${counts.total}` : ""), counts.total ? prog : null);
    const subList = h("div", {});
    for (const k of sortTasks(kids)) subList.append(renderTask(k, 1, { inDetail: true }));
    const subBtn = h("button", { class: "add-task-btn" }, h("span", { class: "plus", html: ICON.plus }), "Add sub-task");
    const openSub = () => {
        subBtn.hidden = true;
        openSubFor = t.id;
        const qa = quickAdd({ parentId: t.id, inline: true, placeholder: "Sub-task name", onClose: () => { subBtn.hidden = false; openSubFor = null; } });
        subBtn.after(qa);
        queueMicrotask(() => qa.focusInput());
    };
    subBtn.addEventListener("click", openSub);

    const main = h("div", { class: "main" }, crumbs,
        h("div", { class: "title-row" }, check, h("div", { class: "hl-wrap" }, tBack, tInput)),
        desc, subHead, subList, subBtn);

    // Side panel
    const secSel = h("select", { class: "input" }, h("option", { value: "" }, "No section"), ...S.sections.map(s => h("option", { value: s.id }, s.name)));
    secSel.value = t.section_id ?? "";
    secSel.disabled = t.parent_id !== null;
    secSel.addEventListener("change", () => patch({ section_id: secSel.value ? Number(secSel.value) : null, parent_id: null }));

    const dateIn = h("input", { type: "date", class: "input", value: t.due_date || "" });
    dateIn.addEventListener("change", () => patch({ due_date: dateIn.value || null, ...(dateIn.value ? {} : { due_time: null }) }));
    const timeIn = h("input", { type: "time", class: "input", value: t.due_time || "" });
    timeIn.addEventListener("change", () => patch({ due_time: timeIn.value || null, ...(timeIn.value && !t.due_date ? { due_date: todayISO() } : {}) }));

    const repIn = h("input", { type: "text", class: "input", placeholder: "e.g. every monday", value: t.recurrence ? (t.recurrence_text || FociNLP.describeRule(t.recurrence)) : "" });
    const repHint = h("small", { class: "faint" }, t.recurrence ? FociNLP.describeRule(t.recurrence) : "");
    repIn.addEventListener("input", () => {
        const v = repIn.value.trim();
        if (!v) { repHint.textContent = ""; return; }
        const p = FociNLP.parse(/^every|ly$/i.test(v) ? v : `every ${v}`);
        repHint.textContent = p.recurrence ? `✓ ${FociNLP.describeRule(p.recurrence)}` : "Not understood yet…";
    });
    repIn.addEventListener("change", async () => {
        const v = repIn.value.trim();
        if (!v) return patch({ recurrence: null });
        const p = FociNLP.parse(/^every|ly$/i.test(v) ? v : `every ${v}`);
        if (!p.recurrence) return toast("Couldn't understand that repeat", { error: true });
        await patch({ recurrence: p.recurrence, recurrence_text: p.recurrence_text, ...(t.due_date ? {} : { due_date: p.due_date }) });
    });
    repIn.addEventListener("keydown", e => { if (e.key === "Enter") repIn.blur(); });

    const prio = h("div", { class: "prio-pick" });
    [1, 2, 3, 4].forEach(p => {
        const b = h("button", { type: "button", class: p === t.priority ? "on" : "", style: { color: PRIO_COLORS[p] }, title: `Priority ${p}` }, flagIcon(p));
        b.addEventListener("click", () => patch({ priority: p }));
        prio.append(b);
    });

    const ptsIn = h("input", { type: "number", class: "input", min: 0, step: "0.5", placeholder: `${fmtPts(PRIO_POINTS(t.priority))} (from priority)`, value: t.points_override ?? "" });
    ptsIn.addEventListener("change", () => patch({ points: ptsIn.value === "" ? null : Number(ptsIn.value) }));

    const field = (label, el, extra) => h("label", { class: "field" }, h("span", { class: "label" }, label), el, extra || null);
    const delBtn = h("button", { class: "ghost-btn danger" }, "Delete task");
    delBtn.addEventListener("click", async () => { if (await deleteTask(t)) d.close(); });
    const focusBtn = h("button", { class: "ghost-btn" }, "Focus on this");
    focusBtn.addEventListener("click", () => { FociTimer.update({ task_id: t.id }); location.href = "/#timer"; });

    const side = h("div", { class: "side" },
        field("Section", secSel),
        field("Due date", dateIn),
        field("Time", timeIn),
        field("Repeat", repIn, repHint),
        h("div", { class: "field" }, h("span", { class: "label" }, "Priority"), prio),
        field("Points", ptsIn),
        h("div", { class: "foot" },
            focusBtn, delBtn,
            h("small", { class: "faint sans" }, `Created ${fmtDateShort(t.created_at.slice(0, 10), true)}${t.completed_at ? ` · done ${fmtDateShort(t.completed_at.slice(0, 10), true)}` : ""}`)));

    d.replaceChildren(h("div", { class: "task-detail" }, main, side));
    if (addSub || openSubFor === t.id) openSub();
}

/* ---------- Toolbar ---------- */
$("#show-completed").checked = S.showCompleted;
$("#show-completed").addEventListener("change", e => { S.showCompleted = e.target.checked; localStorage.setItem("foci.tasks.showCompleted", S.showCompleted ? "1" : "0"); load(); });
$("#sort").value = S.sort;
$("#sort").addEventListener("change", e => { S.sort = e.target.value; localStorage.setItem("foci.tasks.sort", S.sort); render(); });

$("#top-quick-add").append(quickAdd({ placeholder: "Add a task — e.g. “Essay draft friday 3pm p1”" }));
load();
