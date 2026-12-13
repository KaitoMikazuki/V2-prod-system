"use strict";

let shop = { balance: 0, rewards: [], goal: null, recent: [] };
let shownBalance = 0;

async function load() {
    shop = await fetch("/api/rewards").then(r => r.json());
    countUp($("#big-balance"), shownBalance, shop.balance, 900);
    shownBalance = shop.balance;
    renderGoal();
    renderRewards();
    renderRecent();
}

function renderGoal() {
    const g = shop.goal, box = $("#goal");
    if (!g) {
        box.replaceChildren(h("h3", {}, "No saving goal"),
            h("p", { class: "muted sans" }, "Pin a reward with ☆ to track your progress toward it here."));
        return;
    }
    const pct = Math.min(100, (shop.balance / g.price) * 100);
    const bar = h("div", { class: `progress ${pct >= 100 ? "done" : ""}` }, h("i"));
    box.replaceChildren(
        h("span", { class: "label sans faint" }, "SAVING FOR"),
        h("h3", {}, g.name),
        bar,
        h("div", { class: "row" },
            h("span", {}, `${fmtPts(Math.min(shop.balance, g.price))} / ${fmtPts(g.price)} pts`),
            h("span", {}, pct >= 100 ? "You can afford it ✦" : `${fmtPts(g.price - shop.balance)} to go · ${Math.floor(pct)}%`)));
    requestAnimationFrame(() => { bar.firstChild.style.width = `${pct}%`; });
}

function renderRewards() {
    const box = $("#rewards");
    box.replaceChildren();
    shop.rewards.forEach((r, i) => box.append(rewardCard(r, i)));
    const add = h("div", { class: "reward new reveal", style: { "--i": shop.rewards.length + 3 } }, h("div", { class: "plus" }, "+"), h("div", {}, "New reward"));
    add.addEventListener("click", () => editReward(null));
    box.append(add);
}

function rewardCard(r, i) {
    const badges = h("div", { class: "badges" });
    if (r.one_time) badges.append(h("span", { class: "tag" }, r.times_bought ? "owned" : "one-time"));
    if (r.limit_count) badges.append(h("span", { class: "tag" }, `${r.used_in_period}/${r.limit_count} this ${r.limit_period}`));
    if (r.times_bought && !r.one_time) badges.append(h("span", { class: "tag" }, `bought ${r.times_bought}×`));

    const buy = h("button", { class: "primary-btn small", disabled: !r.can_buy }, "Buy");
    let armed = null;
    buy.addEventListener("click", async () => {
        if (!armed) {   // two-step confirm
            buy.textContent = "Confirm?"; buy.classList.add("confirming");
            armed = setTimeout(() => { buy.textContent = "Buy"; buy.classList.remove("confirming"); armed = null; }, 3000);
            return;
        }
        clearTimeout(armed); armed = null;
        buy.disabled = true;
        try {
            const res = await api("POST", `/api/rewards/${r.id}/buy`);
            card.classList.add("bought");
            floatPoints(-res.price, buy);
            sparks(buy.getBoundingClientRect().left + 30, buy.getBoundingClientRect().top, 18);
            toast(`Enjoy your ${r.name}!`, { points: -res.price, action: { label: "Refund", fn: async () => { await api("POST", `/api/purchases/${res.purchase_id}/refund`, {}); load(); } } });
            setTimeout(load, 600);
        } catch { buy.disabled = false; buy.textContent = "Buy"; buy.classList.remove("confirming"); }
    });

    const menuBtn = h("button", { class: "icon-btn menu-btn", title: "Options", html: ICON.dots });
    menuBtn.addEventListener("click", e => {
        e.stopPropagation();
        showMenu(menuBtn, [
            { icon: "edit", label: "Edit", fn: () => editReward(r) },
            { icon: "star", label: r.is_goal ? "Unpin saving goal" : "Set as saving goal", fn: async () => { await api("PUT", "/api/goal", { reward_id: r.is_goal ? null : r.id }); load(); } },
            "-",
            { icon: "trash", label: "Delete", danger: true, fn: async () => {
                if (!(await confirmDialog(`Delete “${r.name}”?`, "Past purchases stay in your history."))) return;
                await api("DELETE", `/api/rewards/${r.id}`); load();
            } },
        ]);
    });

    const card = h("div", { class: `reward reveal ${r.can_buy ? "" : "blocked"}`, style: { "--i": i + 3 } },
        menuBtn,
        h("div", {}, h("h3", {}, r.is_goal ? h("span", { class: "goal-star", title: "Saving goal" }, "★ ") : null, r.name), badges),
        h("div", {}, h("div", { class: "price num" }, fmtPts(r.price), h("small", {}, " pts")),
            r.blocked_reason ? h("div", { class: "why" }, r.blocked_reason) : null),
        buy);
    return card;
}

function renderRecent() {
    const box = $("#recent");
    if (!shop.recent.length) { box.replaceChildren(h("p", { class: "empty" }, "No purchases yet — go treat yourself.")); return; }
    box.replaceChildren(...shop.recent.map(p => {
        const btn = h("button", { class: "ghost-btn" }, p.refunded_at ? "Undo refund" : "Refund");
        btn.addEventListener("click", async e => {
            e.stopPropagation();
            await api("POST", `/api/purchases/${p.id}/refund`, { undo: !!p.refunded_at });
            floatPoints(p.refunded_at ? -p.price : p.price, btn);
            load();
        });
        return h("div", { class: `entry ${p.refunded_at ? "refunded" : ""}`, style: { cursor: "default" } },
            h("div", { class: "title" }, p.name, p.refunded_at ? h("span", { class: "tag" }, "refunded") : null),
            h("span", { class: "time" }, `${fmtDateShort(p.logged_at.slice(0, 10))} · ${fmtTime12(p.logged_at.slice(11, 16))}`),
            h("span", { class: "amt neg" }, `−${fmtPts(p.price)}`),
            btn);
    }));
}

/* ---------- Dialogs ---------- */
function field(label, el) { return h("label", { class: "field" }, h("span", {}, label), el); }

function editReward(r) {
    const d = $("#reward-dialog");
    const name = h("input", { class: "input", maxlength: 80, required: true, value: r?.name || "", placeholder: "e.g. Episode of a show" });
    const price = h("input", { type: "number", class: "input", min: 0.01, step: "0.01", required: true, value: r?.price ?? "" });
    const oneTime = h("input", { type: "checkbox" }); oneTime.checked = !!r?.one_time;
    const limitOn = h("input", { type: "checkbox" }); limitOn.checked = !!r?.limit_count;
    const count = h("input", { type: "number", class: "input", min: 1, value: r?.limit_count || 1 });
    const per = h("select", { class: "input" }, ...["day", "week", "month"].map(p => h("option", { value: p }, `per ${p}`)));
    per.value = r?.limit_period || "day";
    const limitRow = h("div", { class: "dialog-grid", hidden: !limitOn.checked }, count, per);
    limitOn.addEventListener("change", () => { limitRow.hidden = !limitOn.checked; });
    const err = h("p", { class: "form-error" });

    const form = h("form", { class: "dialog-form" },
        h("header", { class: "dialog-header" }, h("h3", {}, r ? "Edit reward" : "New reward"), h("p", {}, "Rewards can be bought as often as you like unless you limit them.")),
        field("Name", name), field("Price (points)", price),
        h("label", { class: "switch" }, oneTime, h("i"), "One-time only"),
        h("label", { class: "switch" }, limitOn, h("i"), "Limit how often"),
        limitRow, err,
        h("div", { class: "dialog-actions" },
            h("button", { type: "button", class: "ghost-btn", onclick: () => d.close() }, "Cancel"),
            h("button", { type: "submit", class: "primary-btn small" }, r ? "Save" : "Add reward")));
    form.addEventListener("submit", async e => {
        e.preventDefault();
        const body = { name: name.value, price: price.value, one_time: oneTime.checked,
            limit_count: limitOn.checked ? count.value : null, limit_period: limitOn.checked ? per.value : null };
        try {
            await api(r ? "PATCH" : "POST", r ? `/api/rewards/${r.id}` : "/api/rewards", body);
            d.close(); load();
        } catch (x) { err.textContent = x.message; }
    });
    d.replaceChildren(form);
    d.showModal();
    name.focus();
}

$("#custom").addEventListener("click", () => {
    const d = $("#reward-dialog");
    const name = h("input", { class: "input", maxlength: 80, required: true, placeholder: "What did you buy?" });
    const price = h("input", { type: "number", class: "input", min: 0.01, step: "0.01", required: true });
    const err = h("p", { class: "form-error" });
    const form = h("form", { class: "dialog-form" },
        h("header", { class: "dialog-header" }, h("h3", {}, "Custom purchase"), h("p", {}, `A one-off spend that isn't in your shop. Balance: ${fmtPts(shop.balance)} pts.`)),
        field("Name", name), field("Price (points)", price), err,
        h("div", { class: "dialog-actions" },
            h("button", { type: "button", class: "ghost-btn", onclick: () => d.close() }, "Cancel"),
            h("button", { type: "submit", class: "primary-btn small" }, "Buy")));
    form.addEventListener("submit", async e => {
        e.preventDefault();
        try {
            const res = await api("POST", "/api/purchases", { name: name.value, price: price.value });
            d.close(); floatPoints(-res.price, $("#big-balance")); toast(`Bought ${name.value}`, { points: -res.price }); load();
        } catch (x) { err.textContent = x.message; }
    });
    d.replaceChildren(form);
    d.showModal();
    name.focus();
});
$("#reward-dialog").addEventListener("click", e => { if (e.target === e.currentTarget) e.currentTarget.close(); });

load();
