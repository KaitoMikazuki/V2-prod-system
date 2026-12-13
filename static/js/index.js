"use strict";

/* ---------- Today summary ---------- */
let lastSummary = null;
async function loadSummary() {
    const s = await fetch("/api/summary").then(r => r.json());
    const prev = lastSummary;
    lastSummary = s;
    $("#goal-text").textContent = `${Math.round(s.minutes)} / ${s.goal_minutes} min`;
    countUp($("#today-minutes"), prev?.minutes ?? 0, s.minutes, 900, fmtMin);
    countUp($("#today-points"), prev?.points ?? 0, s.points, 900);
    countUp($("#today-deep"), prev?.deep_minutes ?? 0, s.deep_minutes, 900, fmtMin);
    countUp($("#today-tasks"), prev?.tasks ?? 0, s.tasks, 900, v => String(Math.round(v)));
    countUp($("#tdl-completed"), prev?.tasks_all_time ?? 0, s.tasks_all_time, 900, v => String(Math.round(v)));
    $("#tdl-today").textContent = s.tasks;
    const pct = Math.min(100, (s.minutes / s.goal_minutes) * 100);
    const bar = $("#goal-progress");
    requestAnimationFrame(() => { bar.firstElementChild.style.width = `${pct}%`; });
    bar.classList.toggle("done", pct >= 100);
    if (prev && prev.minutes < s.goal_minutes && s.minutes >= s.goal_minutes) {
        toast("Daily focus goal reached — nice work.", { cls: "achievement" });
    }
}

/* ---------- Task pickers ---------- */
async function loadTaskOptions() {
    const tasks = await fetch("/api/open-tasks").then(r => r.json());
    for (const sel of [$("#t-task"), ...$$(".task-select")]) {
        const cur = sel.value;
        sel.replaceChildren(h("option", { value: "" }, "—"),
            ...tasks.map(t => h("option", { value: t.id }, t.content.length > 50 ? t.content.slice(0, 48) + "…" : t.content)));
        sel.value = cur;
    }
    $("#t-task").value = FociTimer.state.task_id ?? "";
}

/* ---------- Manual log forms ---------- */
for (const form of $$(".focus-form")) {
    labelCombo(form.querySelector("[name=label]"));
    form.addEventListener("submit", async e => {
        e.preventDefault();
        const fd = new FormData(form);
        const btn = form.querySelector("button[type=submit]");
        btn.disabled = true;
        try {
            const res = await api("POST", "/api/focus", {
                work_type: form.dataset.workType,
                minutes: fd.get("minutes"), seconds: fd.get("seconds"),
                label: fd.get("label"), notes: fd.get("notes"), task_id: fd.get("task_id") || null,
            });
            floatPoints(res.points, btn);
            toast(`${form.dataset.workType === "deep" ? "Deep" : "Shallow"} session logged`, { points: res.points });
            form.reset();
            getLabels(true);
            loadSummary();
        } catch { /* toast already shown */ }
        finally { btn.disabled = false; }
    });
}

/* ---------- "Completed a task" button ---------- */
$("#tdl-button").addEventListener("click", async e => {
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
        const res = await api("POST", "/api/tdl");
        floatPoints(res.points, btn);
        toast("Task completed", {
            points: res.points,
            action: { label: "Undo", fn: async () => { await api("DELETE", `/api/logs/${res.id}`); loadSummary(); } },
        });
        loadSummary();
    } finally { btn.disabled = false; }
});

/* ---------- Timer UI ---------- */
const CIRC = 2 * Math.PI * 88;
const presets = FOCI_SETTINGS.timer_presets || [25, 50, 90];
$("#t-presets").replaceChildren(...presets.map(m => h("button", { class: "chip", "data-v": m }, `${m}m`)));

function setChips(group, value) { $$(".chip", group).forEach(c => c.classList.toggle("on", c.dataset.v === String(value))); }

function renderTimer(st) {
    const face = $("#timer-face");
    const idle = st.status === "idle";
    const secs = st.mode === "countdown" ? FociTimer.remaining() : FociTimer.elapsed();
    $("#timer-time").textContent = st.status === "ringing" ? "00:00" : fmtClock(secs);
    $("#timer-sub").textContent = st.status === "ringing" ? "Time's up!" :
        `${st.work_type === "deep" ? "Deep" : "Shallow"} focus${st.status === "paused" ? " · paused" : ""}`;
    face.className = `timer-face ${st.work_type} ${st.status}`;
    const frac = st.mode === "countdown" ? (st.duration ? FociTimer.remaining() / st.duration : 1) : ((FociTimer.elapsed() % 3600) / 3600);
    $("#timer-arc").style.strokeDashoffset = String(CIRC * (1 - (st.mode === "countdown" ? frac : frac)));
    if (st.mode === "stopwatch" && idle) $("#timer-arc").style.strokeDashoffset = String(CIRC);

    setChips($("#t-type"), st.work_type);
    setChips($("#t-mode"), st.mode);
    setChips($("#t-presets"), st.duration / 60);
    $("#t-presets-row").style.visibility = st.mode === "countdown" ? "visible" : "hidden";
    $$("#t-type .chip, #t-mode .chip, #t-presets .chip, #t-custom").forEach(el => el.disabled = !idle);

    $("#t-start").hidden = !idle;
    $("#t-pause").hidden = st.status !== "running";
    $("#t-resume").hidden = st.status !== "paused";
    $("#t-log").hidden = idle;
    $("#t-log").textContent = st.status === "ringing" ? "Log session" : "Finish & log";
    $("#t-reset").hidden = idle;
    $("#t-reset").textContent = st.status === "ringing" ? "Dismiss" : "Discard";
}

$("#t-type").addEventListener("click", e => { const v = e.target.dataset.v; if (v && FociTimer.state.status === "idle") FociTimer.update({ work_type: v }); });
$("#t-mode").addEventListener("click", e => { const v = e.target.dataset.v; if (v && FociTimer.state.status === "idle") FociTimer.update({ mode: v }); });
$("#t-presets").addEventListener("click", e => { const v = e.target.dataset.v; if (v && FociTimer.state.status === "idle") { FociTimer.update({ duration: Number(v) * 60 }); $("#t-custom").value = ""; } });
$("#t-custom").addEventListener("input", e => { const v = Number(e.target.value); if (v >= 1 && v <= 600) FociTimer.update({ duration: Math.round(v * 60) }); });

const tLabel = $("#t-label"), tNotes = $("#t-notes"), tTask = $("#t-task");
labelCombo(tLabel);
tLabel.value = FociTimer.state.label || "";
tNotes.value = FociTimer.state.notes || "";
tLabel.addEventListener("change", () => FociTimer.update({ label: tLabel.value }));
tLabel.addEventListener("input", () => FociTimer.update({ label: tLabel.value }));
tNotes.addEventListener("input", () => FociTimer.update({ notes: tNotes.value }));
tTask.addEventListener("change", () => FociTimer.update({ task_id: tTask.value ? Number(tTask.value) : null }));

$("#t-start").addEventListener("click", () => FociTimer.start());
$("#t-pause").addEventListener("click", () => FociTimer.pause());
$("#t-resume").addEventListener("click", () => FociTimer.resume());
$("#t-reset").addEventListener("click", async () => {
    const st = FociTimer.state;
    if (st.status !== "ringing" && FociTimer.elapsed() > 60 &&
        !(await confirmDialog("Discard this session?", `${fmtClock(FociTimer.elapsed())} won't be logged.`, { ok: "Discard" }))) return;
    FociTimer.reset();
});
$("#t-log").addEventListener("click", async e => {
    const btn = e.currentTarget;
    btn.disabled = true;
    try { await FociTimer.logAndReset(btn); loadSummary(); }
    catch { /* toast shown */ }
    finally { btn.disabled = false; }
});

FociTimer.subscribe(renderTimer);
renderTimer(FociTimer.state);
document.addEventListener("foci:logged", () => { tLabel.value = FociTimer.state.label || ""; });

if (location.hash === "#timer") $("#timer").scrollIntoView({ behavior: "smooth", block: "center" });

loadSummary();
loadTaskOptions();
