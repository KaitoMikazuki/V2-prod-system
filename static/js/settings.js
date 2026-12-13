"use strict";

const form = $("#settings-form");
const KEYS = ["deep_rate", "shallow_rate", "tdl_value", "task_points_p1", "task_points_p2", "task_points_p3", "task_points_p4",
    "subtask_points", "task_minutes_equiv", "timer_presets", "alarm_sound", "alarm_volume", "alarm_repeat", "notifications",
    "daily_goal_minutes", "timezone", "achievement_toasts"];

async function load() {
    const s = await fetch("/api/settings").then(r => r.json());
    for (const k of KEYS) {
        const el = form.elements[k];
        if (!el) continue;
        if (el.type === "checkbox") el.checked = !!s[k];
        else if (k === "timer_presets") el.value = s[k].join(", ");
        else el.value = s[k];
    }
    loadLabels();
    notifState();
}

form.addEventListener("submit", async e => {
    e.preventDefault();
    const body = {};
    for (const k of KEYS) {
        const el = form.elements[k];
        if (!el) continue;
        body[k] = el.type === "checkbox" ? el.checked : el.value;
    }
    const btn = $("#save");
    btn.disabled = true;
    try {
        await api("PUT", "/api/settings", body);
        toast("Settings saved");
        // Keep this page's copy in sync (used by the timer/alarm).
        const fresh = await fetch("/api/settings").then(r => r.json());
        Object.assign(FOCI_SETTINGS, fresh, Object.fromEntries(
            ["deep_rate", "shallow_rate", "tdl_value", "task_points_p1", "task_points_p2", "task_points_p3", "task_points_p4"].map(k => [k, Math.round(fresh[k] * 100)])));
    } catch { /* toast shown */ }
    finally { btn.disabled = false; }
});

$("#preview-sound").addEventListener("click", () => {
    FOCI_SETTINGS.alarm_volume = Number(form.elements.alarm_volume.value);
    FociTimer.playOnce(form.elements.alarm_sound.value);
});

function notifState() {
    const el = $("#notif-state");
    if (!("Notification" in window)) { el.textContent = "Not supported in this browser"; return; }
    el.textContent = { granted: "Allowed ✓", denied: "Blocked — change it in your browser's site settings", default: "Not asked yet" }[Notification.permission];
}
$("#notif-permission").addEventListener("click", async () => {
    if ("Notification" in window) await Notification.requestPermission();
    notifState();
});

/* ---------- Labels ---------- */
async function loadLabels() {
    const labels = await getLabels(true);
    const box = $("#labels");
    if (!labels.length) { box.replaceChildren(h("p", { class: "faint sans" }, "No labels yet. They're created as you type them when logging.")); return; }
    box.replaceChildren(...labels.map(l => {
        const name = h("span", {}, l.label, " ", h("small", {}, l.uses ? `${l.uses} entr${l.uses === 1 ? "y" : "ies"}` : "unused"));
        const edit = h("button", { type: "button", class: "icon-btn", title: "Rename", html: ICON.edit });
        const del = h("button", { type: "button", class: "icon-btn", title: "Delete", html: ICON.trash });
        const row = h("div", { class: "label-item" }, name, edit, del);
        edit.addEventListener("click", () => {
            const inp = h("input", { class: "input compact", value: l.label, maxlength: 40 });
            name.replaceWith(inp); inp.focus(); inp.select();
            let done = false;
            const finish = async ok => {
                if (done) return; done = true;
                if (ok && inp.value.trim() && inp.value.trim().toLowerCase() !== l.label) await api("PATCH", `/api/labels/${l.id}`, { label: inp.value });
                loadLabels();
            };
            inp.addEventListener("keydown", e => { if (e.key === "Enter") { e.preventDefault(); finish(true); } if (e.key === "Escape") finish(false); });
            inp.addEventListener("blur", () => finish(true));
        });
        del.addEventListener("click", async () => {
            if (!(await confirmDialog(`Delete label “${l.label}”?`, l.uses ? `It will be removed from ${l.uses} entr${l.uses === 1 ? "y" : "ies"}. Their points don't change.` : "It isn't used anywhere."))) return;
            await api("DELETE", `/api/labels/${l.id}`);
            loadLabels();
        });
        return row;
    }));
}
$("#add-label").addEventListener("click", async () => {
    const v = $("#new-label").value.trim();
    if (!v) return;
    await api("POST", "/api/labels", { label: v });
    $("#new-label").value = "";
    loadLabels();
});
$("#new-label").addEventListener("keydown", e => { if (e.key === "Enter") { e.preventDefault(); $("#add-label").click(); } });

/* ---------- Import (history CSV or full .db backup) & reset ---------- */
{
    const TYPE_NAMES = { deep: ["deep session", "deep sessions"], shallow: ["shallow session", "shallow sessions"],
        tdl: ["task", "tasks"], adjustment: ["adjustment", "adjustments"], purchase: ["purchase", "purchases"] };
    const plural = (n, [one, many]) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
    const span = (a, b) => a ? (a.slice(0, 10) === (b || a).slice(0, 10) ? fmtDateShort(a, true) : `${fmtDateShort(a, true)} to ${fmtDateShort(b, true)}`) : "—";
    const kv = (k, v, cls = "") => h("div", { class: `row-kv ${cls}` }, h("span", {}, k), h("span", {}, v));

    // POST without api(): errors are shown inside the dialog rather than as a toast.
    async function send(url, opts) {
        let res, data;
        try { res = await fetch(url, { method: "POST", ...opts }); data = await res.json().catch(() => ({})); }
        catch { return { error: "Can't reach the server" }; }
        if (!res.ok) return { error: data.error || `Something went wrong (${res.status})` };
        return { data };
    }

    function shell(title, message) {
        const box = h("div", { class: "import-summary" }, h("span", { class: "faint" }, "Reading the file…"));
        const cancel = h("button", { type: "button", class: "ghost-btn" }, "Cancel");
        const go = h("button", { type: "button", class: "primary-btn small", disabled: true }, "Import");
        const extra = h("div", { style: { display: "grid", gap: ".8rem" } });
        const d = h("dialog", { class: "dialog" },
            h("form", { method: "dialog", class: "dialog-form", onsubmit: e => e.preventDefault() },
                h("header", { class: "dialog-header" }, h("h3", {}, title), h("p", {}, message)),
                extra, box,
                h("div", { class: "dialog-actions" }, cancel, go)));
        cancel.addEventListener("click", () => d.close());
        d.addEventListener("close", () => d.remove());
        document.body.append(d);
        d.showModal();
        return { d, box, go, extra };
    }

    async function importCSV(file) {
        const text = await file.text();
        const ui = shell("Import history", `From ${file.name}. Sessions, tasks, adjustments and purchases are read from the CSV the History page exports.`);
        const modes = h("div", { class: "mode-choice" },
            h("label", {}, h("input", { type: "radio", name: "mode", value: "add", checked: true }),
                h("strong", {}, "Add to my data"), h("small", {}, "Entries that are already here are skipped.")),
            h("label", {}, h("input", { type: "radio", name: "mode", value: "replace" }),
                h("strong", {}, "Replace my history"), h("small", {}, "Clears the current history first. Tasks, rewards and settings stay.")));
        ui.extra.append(modes);
        const mode = () => modes.querySelector("input:checked").value;
        let seq = 0;

        async function preview() {
            const mine = ++seq;
            ui.go.disabled = true;
            ui.box.replaceChildren(h("span", { class: "faint" }, "Checking the file…"));
            const { data, error } = await send("/api/import/csv", { headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ csv: text, mode: mode(), dry_run: true }) });
            if (mine !== seq) return;  // a newer preview is on its way
            if (error) { ui.box.replaceChildren(h("span", { class: "warn" }, error)); return; }
            const parts = Object.keys(TYPE_NAMES).filter(t => data.added[t]).map(t => plural(data.added[t], TYPE_NAMES[t]));
            ui.box.replaceChildren(
                h("div", { class: "big" }, data.added_total ? `${plural(data.added_total, ["entry", "entries"])} to import` : "Nothing new to import"),
                parts.length ? h("div", { class: "faint" }, parts.join(" · ")) : "",
                kv("Dates", span(data.first, data.last)),
                data.skipped ? kv("Already here, skipped", data.skipped.toLocaleString()) : "",
                kv("Balance", `${fmtPts(data.balance_before)} → ${fmtPts(data.balance_after)} pts`),
                mode() === "replace" ? h("div", { class: "warn" }, "Your current sessions, task completions, adjustments and purchases will be removed first.") : "");
            ui.go.textContent = mode() === "replace" ? "Replace history" : "Import";
            ui.go.className = mode() === "replace" ? "ghost-btn danger" : "primary-btn small";
            ui.go.disabled = !data.added_total && mode() === "add";
        }
        modes.addEventListener("change", preview);
        ui.go.addEventListener("click", async () => {
            ui.go.disabled = true;
            const { data, error } = await send("/api/import/csv", { headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ csv: text, mode: mode(), dry_run: false }) });
            if (error) { ui.box.replaceChildren(h("span", { class: "warn" }, error)); return; }
            setBalance(data.balance);
            localStorage.removeItem("foci.stats.filters");
            ui.d.close();
            toast(`Imported ${plural(data.added_total, ["entry", "entries"])}${data.skipped ? `, skipped ${data.skipped} already here` : ""}`);
            loadLabels();
        });
        preview();
    }

    async function restoreBackup(file) {
        const ui = shell("Restore a backup", `From ${file.name}. This replaces everything in FOCI right now: history, tasks, rewards, achievements and settings.`);
        ui.extra.append(h("p", { class: "warn" }, "Want to keep what's here now? ",
            h("a", { href: "/settings/backup", style: { textDecoration: "underline" } }, "Download a backup of it first"), "."));
        const { data, error } = await send("/api/import/backup?dry_run=1", { headers: { "Content-Type": "application/octet-stream" }, body: file });
        if (error) { ui.box.replaceChildren(h("span", { class: "warn" }, error)); return; }
        ui.box.replaceChildren(
            h("div", { class: "big" }, "This backup has"),
            kv("History entries", data.entries.toLocaleString()),
            kv("Purchases", data.purchases.toLocaleString()),
            kv("Tasks", data.tasks.toLocaleString()),
            kv("Rewards", data.rewards.toLocaleString()),
            kv("Dates", span(data.first, data.last)),
            kv("Balance", `${fmtPts(data.balance_before)} now → ${fmtPts(data.balance)} pts`));
        ui.go.textContent = "Restore backup";
        ui.go.className = "ghost-btn danger";
        ui.go.disabled = false;
        ui.go.addEventListener("click", async () => {
            ui.go.disabled = true;
            const res = await send("/api/import/backup", { headers: { "Content-Type": "application/octet-stream" }, body: file });
            if (res.error) { ui.box.replaceChildren(h("span", { class: "warn" }, res.error)); return; }
            localStorage.removeItem("foci.stats.filters");
            ui.d.close();
            toast("Backup restored");
            setTimeout(() => location.reload(), 900);  // settings on this page came from the old data
        });
    }

    async function pick(file) {
        if (!file) return;
        const head = new Uint8Array(await file.slice(0, 16).arrayBuffer());
        const isDb = String.fromCharCode(...head) === "SQLite format 3\0";
        if (isDb) return restoreBackup(file);
        if (/\.db$/i.test(file.name)) { toast("That .db file isn't a database", { error: true }); return; }
        return importCSV(file);
    }

    const zone = $("#drop-zone"), input = $("#import-file");
    zone.addEventListener("click", () => input.click());
    zone.addEventListener("keydown", e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); input.click(); } });
    input.addEventListener("change", () => { pick(input.files[0]); input.value = ""; });
    zone.addEventListener("dragover", e => { e.preventDefault(); zone.classList.add("over"); });
    zone.addEventListener("dragleave", () => zone.classList.remove("over"));
    zone.addEventListener("drop", e => { e.preventDefault(); zone.classList.remove("over"); pick(e.dataTransfer.files[0]); });

    $("#reset-btn").addEventListener("click", () => {
        const word = h("input", { class: "input", placeholder: "RESET", autocomplete: "off", spellcheck: "false" });
        const withSettings = h("input", { type: "checkbox" });
        const go = h("button", { type: "submit", class: "ghost-btn danger", disabled: true }, "Reset everything");
        const err = h("p", { class: "warn" });
        const d = h("dialog", { class: "dialog" },
            h("form", { method: "dialog", class: "dialog-form" },
                h("header", { class: "dialog-header" }, h("h3", {}, "Reset FOCI?"),
                    h("p", {}, "Every session, task, section, reward, purchase, label and achievement will be deleted, and your balance goes to 0. This can't be undone.")),
                h("p", {}, h("a", { class: "ghost-btn", href: "/settings/backup" }, "Download a backup first")),
                h("label", { class: "switch" }, withSettings, h("i"), "Also reset settings to their defaults"),
                h("label", { class: "confirm-word" }, "Type RESET to confirm", word),
                err,
                h("div", { class: "dialog-actions" },
                    h("button", { type: "button", class: "ghost-btn", onclick: () => d.close() }, "Cancel"), go)));
        word.addEventListener("input", () => { go.disabled = word.value.trim() !== "RESET"; });
        d.querySelector("form").addEventListener("submit", async e => {
            e.preventDefault();
            if (word.value.trim() !== "RESET") return;
            go.disabled = true;
            const { error } = await send("/api/reset", { headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ confirm: "RESET", settings: withSettings.checked }) });
            if (error) { err.textContent = error; go.disabled = false; return; }
            if (typeof FociTimer !== "undefined") FociTimer.reset();
            Object.keys(localStorage).filter(k => k.startsWith("foci.")).forEach(k => localStorage.removeItem(k));
            d.close();
            setBalance(0);
            toast("FOCI has been reset");
            setTimeout(() => location.reload(), 900);
        });
        d.addEventListener("close", () => d.remove());
        document.body.append(d);
        d.showModal();
        word.focus();
    });
}

load();
