/* Shared helpers: API calls, formatting, toasts, point effects, icons, label combo. */
"use strict";

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

function h(tag, attrs = {}, ...children) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
        if (v === null || v === undefined || v === false) continue;
        if (k === "class") el.className = v;
        else if (k === "html") el.innerHTML = v;
        else if (k === "style" && typeof v === "object") Object.assign(el.style, v);
        else if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2), v);
        else if (k === "dataset") Object.assign(el.dataset, v);
        else el.setAttribute(k, v === true ? "" : v);
    }
    for (const c of children.flat()) {
        if (c === null || c === undefined || c === false) continue;
        el.append(c instanceof Node ? c : document.createTextNode(String(c)));
    }
    return el;
}

/* ---------- API ---------- */
async function api(method, url, body) {
    const opts = { method, headers: {} };
    if (body !== undefined) {
        opts.headers["Content-Type"] = "application/json";
        opts.body = JSON.stringify(body);
    }
    let res, data;
    try {
        res = await fetch(url, opts);
        data = await res.json().catch(() => ({}));
    } catch (e) {
        toast("Can't reach the server", { error: true });
        throw e;
    }
    if (!res.ok) {
        toast(data.error || `Something went wrong (${res.status})`, { error: true });
        throw new Error(data.error || res.status);
    }
    if (data && typeof data.balance === "number") setBalance(data.balance);
    if (data && Array.isArray(data.achievements)) data.achievements.forEach(achievementToast);
    return data;
}

function qs(params) {
    const u = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
        if (v === null || v === undefined || v === "") continue;
        if (Array.isArray(v)) v.forEach(x => u.append(k, x));
        else u.append(k, v);
    }
    const s = u.toString();
    return s ? `?${s}` : "";
}

/* ---------- Formatting ---------- */
function fmtPts(n, { sign = false } = {}) {
    const v = Math.round((Number(n) || 0) * 100) / 100;
    const s = Math.abs(v).toLocaleString(undefined, { maximumFractionDigits: 2 });
    if (v < 0) return `−${s}`;
    return sign ? `+${s}` : s;
}
function fmtMin(min) {
    const m = Math.round(Number(min) || 0);
    if (m < 60) return `${m}m`;
    const hrs = Math.floor(m / 60), rest = m % 60;
    return rest ? `${hrs}h ${rest}m` : `${hrs}h`;
}
function fmtDuration(minutes, seconds) {
    const m = Number(minutes) || 0, s = Number(seconds) || 0;
    const base = fmtMin(m);
    return s ? `${base} ${s}s` : base;
}
function fmtClock(totalSec) {
    totalSec = Math.max(0, Math.round(totalSec));
    const hrs = Math.floor(totalSec / 3600), m = Math.floor((totalSec % 3600) / 60), s = totalSec % 60;
    const pad = n => String(n).padStart(2, "0");
    return hrs ? `${hrs}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTHS_LONG = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
function parseISODate(s) { const [y, m, d] = s.slice(0, 10).split("-").map(Number); return new Date(y, m - 1, d); }
function isoDate(d) { return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; }
function todayISO() { return isoDate(new Date()); }
function fmtDateLong(iso) { const d = parseISODate(iso); return `${MONTHS_LONG[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`; }
function fmtDateShort(iso, withYear = false) {
    const d = parseISODate(iso);
    const s = `${MONTHS[d.getMonth()]} ${d.getDate()}`;
    return withYear || d.getFullYear() !== new Date().getFullYear() ? `${s} ${d.getFullYear()}` : s;
}
function fmtTime12(hhmm) {
    if (!hhmm) return "";
    let [hh, mm] = hhmm.split(":").map(Number);
    const ap = hh >= 12 ? "PM" : "AM";
    hh = hh % 12 || 12;
    return mm ? `${hh}:${String(mm).padStart(2, "0")} ${ap}` : `${hh} ${ap}`;
}
function relDay(iso) {
    const t = parseISODate(todayISO()), d = parseISODate(iso);
    const diff = Math.round((d - t) / 86400000);
    if (diff === 0) return { text: "Today", cls: "today" };
    if (diff === 1) return { text: "Tomorrow", cls: "tomorrow" };
    if (diff === -1) return { text: "Yesterday", cls: "overdue" };
    if (diff < 0) return { text: fmtDateShort(iso), cls: "overdue" };
    if (diff < 7) return { text: ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"][d.getDay()], cls: "week" };
    return { text: fmtDateShort(iso), cls: "" };
}

/* ---------- Top layer ----------
   Open <dialog>s live in the browser's top layer, above normal content. Toasts and
   point effects go in a manual popover that is re-raised each time, so they show
   above any open dialog. */
function overlay() {
    const box = $("#toasts");
    if (box.showPopover) {
        try { if (box.matches(":popover-open")) box.hidePopover(); box.showPopover(); } catch { /* not supported */ }
    }
    return box;
}

/* ---------- Balance & point effects ---------- */
let currentBalance = null;
function setBalance(value) {
    const el = $("#balance");
    if (!el) return;
    const from = currentBalance ?? Number(el.textContent.replace(/[^0-9.\-]/g, "")) ?? value;
    currentBalance = value;
    if (from === value) return;
    countUp(el, from, value, 700);
    const pill = $("#balance-pill");
    pill.classList.remove("bump"); void pill.offsetWidth; pill.classList.add("bump");
    document.dispatchEvent(new CustomEvent("foci:balance", { detail: value }));
}
function countUp(el, from, to, ms = 800, fmt = fmtPts) {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) { el.textContent = fmt(to); return; }
    const start = performance.now();
    const whole = Number.isInteger(from) && Number.isInteger(to);
    const step = now => {
        const p = Math.min(1, (now - start) / ms);
        const e = 1 - Math.pow(1 - p, 3);
        const v = from + (to - from) * e;
        el.textContent = fmt(whole && p < 1 ? Math.round(v) : v);
        if (p < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
}
function floatPoints(points, anchor) {
    if (!points) return;
    let x = innerWidth / 2, y = innerHeight / 2;
    if (anchor && anchor.getBoundingClientRect) {
        const r = anchor.getBoundingClientRect();
        x = r.left + r.width / 2; y = r.top;
    }
    const el = h("div", { class: `float-pts ${points < 0 ? "neg" : ""}`, style: { left: `${x}px`, top: `${y}px` } },
        `${fmtPts(points, { sign: true })} pts`);
    overlay().append(el);
    setTimeout(() => el.remove(), 1400);
    if (points > 0) sparks(x, y + 10);
}
function sparks(x, y, n = 10) {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    for (let i = 0; i < n; i++) {
        const a = (Math.PI * 2 * i) / n + Math.random() * .5;
        const d = 30 + Math.random() * 40;
        const s = h("i", { class: "spark", style: { left: `${x}px`, top: `${y}px`, "--dx": `${Math.cos(a) * d}px`, "--dy": `${Math.sin(a) * d}px` } });
        s.style.setProperty("--dx", `${Math.cos(a) * d}px`);
        s.style.setProperty("--dy", `${Math.sin(a) * d}px`);
        overlay().append(s);
        setTimeout(() => s.remove(), 800);
    }
}

/* ---------- Toasts ---------- */
function toast(message, { error = false, points = null, action = null, timeout = 4200, cls = "" } = {}) {
    const box = overlay();
    const t = h("div", { class: `toast ${error ? "error" : ""} ${cls}` });
    if (points !== null && points !== undefined) t.append(h("span", { class: "pts" }, `${fmtPts(points, { sign: true })} pts`));
    t.append(h("span", {}, message));
    const close = () => { t.classList.add("out"); setTimeout(() => t.remove(), 350); };
    if (action) {
        t.append(h("button", { type: "button", onclick: () => { action.fn(); close(); } }, action.label));
    }
    box.append(t);
    if (timeout) setTimeout(close, timeout);
    return { el: t, close };
}
const ACH_ICONS = {
    first_light: "✦", hours_10: "◔", hours_50: "◑", hours_100: "◕", hours_500: "●", deep_diver: "◆", abyss: "◈",
    tasks_10: "✓", tasks_100: "✔", tasks_500: "✸", streak_7: "☄", streak_30: "☀", goal_10: "◎",
    points_10k: "✧", points_50k: "❂", first_purchase: "❖", spent_5k: "✺",
};
function achievementToast(a) {
    const t = h("div", { class: "toast achievement" },
        h("span", { class: "badge-icon" }, ACH_ICONS[a.key] || "★"),
        h("div", {}, h("b", {}, `Achievement unlocked: ${a.name}`), h("span", { class: "muted" }, a.description)));
    overlay().append(t);
    const r = t.getBoundingClientRect();
    sparks(r.left + 30, r.top + r.height / 2, 16);
    setTimeout(() => { t.classList.add("out"); setTimeout(() => t.remove(), 350); }, 6500);
}

/* ---------- Icons ---------- */
const ICON = {
    calendar: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M16 3v4M8 3v4M3 10h18"/></svg>',
    flag: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 21V4M5 4h11l-2 4 2 4H5"/></svg>',
    flagFill: '<svg viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M5 21V4h11l-2 4 2 4H5" /></svg>',
    repeat: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 2l4 4-4 4"/><path d="M3 11V9a3 3 0 0 1 3-3h15"/><path d="M7 22l-4-4 4-4"/><path d="M21 13v2a3 3 0 0 1-3 3H3"/></svg>',
    subtask: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 3v12a3 3 0 0 0 3 3h9"/><path d="M15 15l3 3-3 3"/></svg>',
    dots: '<svg viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="19" cy="12" r="1.8"/></svg>',
    trash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14"/></svg>',
    edit: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/></svg>',
    plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>',
    grip: '<svg viewBox="0 0 24 24" fill="currentColor" width="14" height="14"><circle cx="9" cy="6" r="1.6"/><circle cx="15" cy="6" r="1.6"/><circle cx="9" cy="12" r="1.6"/><circle cx="15" cy="12" r="1.6"/><circle cx="9" cy="18" r="1.6"/><circle cx="15" cy="18" r="1.6"/></svg>',
    caret: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg>',
    check: '<svg viewBox="0 0 24 24" fill="none" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
    x: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>',
    clock: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>',
    star: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 2l3 7 7 .6-5.3 4.7 1.6 7.2L12 17.8 5.7 21.5l1.6-7.2L2 9.6 9 9z"/></svg>',
    section: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 6h16M4 12h10M4 18h7"/></svg>',
    coin: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><path d="M12 7v10M9 9.5h4.5a1.8 1.8 0 0 1 0 3.5h-3a1.8 1.8 0 0 0 0 3.5H15"/></svg>',
};
function icon(name, cls = "") { const s = h("span", { class: `ic ${cls}`, html: ICON[name] }); return s.firstChild; }

/* ---------- Popup menu ---------- */
let openMenu = null;
function showMenu(anchor, items) {
    closeMenu();
    const m = h("div", { class: "menu", role: "menu" });
    for (const it of items) {
        if (it === "-") { m.append(h("hr")); continue; }
        const b = h("button", { type: "button", class: it.danger ? "danger" : "", role: "menuitem" });
        if (it.icon) b.append(typeof it.icon === "string" ? icon(it.icon) : it.icon);
        b.append(it.label);
        b.addEventListener("click", e => { e.stopPropagation(); closeMenu(); it.fn(); });
        m.append(b);
    }
    document.body.append(m);
    const r = anchor.getBoundingClientRect();
    const mw = m.offsetWidth, mh = m.offsetHeight;
    let left = r.right - mw + scrollX, top = r.bottom + 6 + scrollY;
    if (left < 8) left = r.left + scrollX;
    if (r.bottom + mh + 10 > innerHeight && r.top - mh - 6 > 8) top = r.top - mh - 6 + scrollY;
    m.style.left = `${left}px`; m.style.top = `${top}px`;
    openMenu = m;
    setTimeout(() => document.addEventListener("click", closeMenu, { once: true }), 0);
}
function closeMenu() { if (openMenu) { openMenu.remove(); openMenu = null; } }
document.addEventListener("keydown", e => { if (e.key === "Escape") closeMenu(); });

/* ---------- Confirm dialog ---------- */
function confirmDialog(title, message, { ok = "Delete", danger = true } = {}) {
    return new Promise(resolve => {
        const d = h("dialog", { class: "dialog" },
            h("form", { method: "dialog", class: "dialog-form" },
                h("header", { class: "dialog-header" }, h("h3", {}, title), h("p", {}, message)),
                h("div", { class: "dialog-actions" },
                    h("button", { class: "ghost-btn", value: "cancel" }, "Cancel"),
                    h("button", { class: danger ? "ghost-btn danger" : "primary-btn small", value: "ok" }, ok))));
        document.body.append(d);
        d.addEventListener("close", () => { resolve(d.returnValue === "ok"); d.remove(); });
        d.showModal();
    });
}

/* In-app replacement for window.prompt(): resolves to the text, or null on cancel. */
function promptDialog(title, { message = "", value = "", placeholder = "", ok = "Save", type = "text" } = {}) {
    return new Promise(resolve => {
        const inp = h("input", { class: "input", type, value: String(value ?? ""), placeholder, autocomplete: "off" });
        if (type === "number") { inp.min = "0"; inp.step = "any"; }
        const d = h("dialog", { class: "dialog" },
            h("form", { method: "dialog", class: "dialog-form" },
                h("header", { class: "dialog-header" }, h("h3", {}, title), message ? h("p", {}, message) : ""),
                inp,
                h("div", { class: "dialog-actions" },
                    h("button", { type: "button", class: "ghost-btn", onclick: () => d.close("cancel") }, "Cancel"),
                    h("button", { class: "primary-btn small", value: "ok" }, ok))));
        document.body.append(d);
        d.addEventListener("close", () => { resolve(d.returnValue === "ok" ? inp.value : null); d.remove(); });
        d.showModal();
        inp.select();
    });
}

/* ---------- Label combobox (type any label; suggests previous ones) ---------- */
let labelCache = null;
async function getLabels(force = false) {
    if (!labelCache || force) labelCache = await fetch("/api/labels").then(r => r.json());
    return labelCache;
}
function labelCombo(input) {
    const wrap = input.closest(".combo") || input.parentElement;
    let list = null, items = [], hi = -1;
    const close = () => { list?.remove(); list = null; hi = -1; };
    const render = async () => {
        const q = input.value.trim().toLowerCase();
        const labels = await getLabels();
        if (document.activeElement !== input) { close(); return; }   // focus left while loading
        items = labels.filter(l => !q || l.label.includes(q)).slice(0, 8);
        const exact = labels.some(l => l.label === q);
        close();
        if (!items.length && !q) return;
        list = h("div", { class: "combo-list" });
        items.forEach((l, i) => list.append(h("button", { type: "button", class: i === hi ? "hi" : "", onmousedown: e => { e.preventDefault(); pick(l.label); } },
            h("span", {}, l.label), h("small", {}, l.uses ? `${l.uses}×` : ""))));
        if (q && !exact) list.append(h("button", { type: "button", onmousedown: e => { e.preventDefault(); pick(q); } },
            h("span", {}, `Create “${q}”`), h("small", {}, "new")));
        wrap.append(list);
    };
    const pick = v => { input.value = v; close(); input.dispatchEvent(new Event("change")); };
    input.setAttribute("autocomplete", "off");
    input.addEventListener("focus", render);
    input.addEventListener("input", () => { hi = -1; render(); });
    input.addEventListener("blur", () => setTimeout(close, 120));
    input.form?.addEventListener("reset", close);
    input.addEventListener("keydown", e => {
        if (!list) return;
        const btns = $$("button", list);
        if (e.key === "ArrowDown") { hi = Math.min(btns.length - 1, hi + 1); e.preventDefault(); }
        else if (e.key === "ArrowUp") { hi = Math.max(0, hi - 1); e.preventDefault(); }
        else if (e.key === "Enter" && hi >= 0) { e.preventDefault(); btns[hi].dispatchEvent(new MouseEvent("mousedown")); return; }
        else if (e.key === "Escape") { close(); return; }
        else return;
        btns.forEach((b, i) => b.classList.toggle("hi", i === hi));
    });
}

/* ---------- Tooltip ---------- */
let tipEl = null;
function showTip(x, y, html) {
    if (!tipEl) { tipEl = h("div", { class: "tooltip" }); document.body.append(tipEl); }
    tipEl.innerHTML = html;
    tipEl.style.left = `${x}px`; tipEl.style.top = `${y}px`;
    tipEl.hidden = false;
}
function hideTip() { if (tipEl) tipEl.hidden = true; }

/* ---------- Misc ---------- */
function escapeHTML(s) { return String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])); }
function revealAll(root = document) { $$(".reveal", root).forEach((el, i) => el.style.setProperty("--i", el.dataset.i ?? i)); }
document.addEventListener("DOMContentLoaded", () => revealAll());
