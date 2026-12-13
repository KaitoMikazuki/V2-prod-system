/* Focus timer engine. State lives in localStorage so the timer keeps running
   while you move between pages (and across tabs). The home page renders the
   full UI; every page shows a small pill in the nav and rings the alarm. */
"use strict";

const FociTimer = (() => {
    const KEY = "foci.timer";
    const listeners = new Set();
    const blank = () => ({
        status: "idle",          // idle | running | paused | ringing
        mode: "countdown",       // countdown | stopwatch
        work_type: "deep",
        duration: (FOCI_SETTINGS.timer_presets?.[0] || 25) * 60,
        startedAt: null,         // ms epoch of current run
        elapsedBefore: 0,        // seconds accumulated before current run
        label: "", notes: "", task_id: null,
    });

    function load() {
        try { return { ...blank(), ...JSON.parse(localStorage.getItem(KEY) || "{}") }; }
        catch { return blank(); }
    }
    let state = load();
    function save() { localStorage.setItem(KEY, JSON.stringify(state)); emit(); }
    function emit() { listeners.forEach(fn => fn(state)); }

    const elapsed = (s = state) => s.elapsedBefore + (s.status === "running" && s.startedAt ? (Date.now() - s.startedAt) / 1000 : 0);
    const remaining = (s = state) => Math.max(0, s.duration - elapsed(s));

    /* ---------- Alarm (synthesised; no audio files needed) ---------- */
    let ctx = null, ringTimer = null, ringing = false, flashTimer = null;
    const baseTitle = document.title;
    function audio() {
        if (!ctx) { try { ctx = new (window.AudioContext || window.webkitAudioContext)(); } catch { return null; } }
        if (ctx.state === "suspended") ctx.resume();
        return ctx;
    }
    // Unlock audio on the first interaction of each page load (autoplay policy).
    ["pointerdown", "keydown"].forEach(ev => addEventListener(ev, () => audio(), { once: true, capture: true }));

    function tone(freq, start, dur, type = "sine", gain = 1) {
        const a = audio(); if (!a) return;
        const vol = Number(FOCI_SETTINGS.alarm_volume ?? .6) * gain;
        const o = a.createOscillator(), g = a.createGain();
        o.type = type; o.frequency.value = freq;
        g.gain.setValueAtTime(0.0001, a.currentTime + start);
        g.gain.exponentialRampToValueAtTime(Math.max(0.0002, vol * .5), a.currentTime + start + 0.015);
        g.gain.exponentialRampToValueAtTime(0.0001, a.currentTime + start + dur);
        o.connect(g).connect(a.destination);
        o.start(a.currentTime + start); o.stop(a.currentTime + start + dur + .05);
    }
    function playOnce(sound = FOCI_SETTINGS.alarm_sound) {
        if (sound === "chime") { tone(880, 0, 1.2); tone(1318.5, .18, 1.4); tone(1760, .36, 1.6, "sine", .6); }
        else if (sound === "bell") { tone(523.25, 0, 2.4); tone(1046.5, 0, 1.8, "sine", .4); tone(1567.98, 0, 1.2, "sine", .25); }
        else if (sound === "digital") { for (let i = 0; i < 4; i++) tone(2093, i * .16, .09, "square", .35); }
    }
    function startRinging() {
        if (ringing) return;
        ringing = true;
        let n = 0;
        const loop = () => {
            playOnce();
            n++;
            if (FOCI_SETTINGS.alarm_repeat ? n < 40 : n < 3) ringTimer = setTimeout(loop, 2600);
        };
        loop();
        let on = false;
        flashTimer = setInterval(() => { document.title = (on = !on) ? "⏰ Time's up!" : baseTitle; }, 900);
        notify();
    }
    function stopRinging() {
        ringing = false;
        clearTimeout(ringTimer); clearInterval(flashTimer);
        document.title = baseTitle;
    }
    function notify() {
        if (!FOCI_SETTINGS.notifications || !("Notification" in window) || Notification.permission !== "granted") return;
        try {
            const n = new Notification("Focus session complete", {
                body: `${Math.round(state.duration / 60)} min of ${state.work_type} focus — log it in FOCI.`,
                requireInteraction: true, tag: "foci-timer",
            });
            n.onclick = () => { focus(); n.close(); };
        } catch { /* some browsers only allow notifications from a service worker */ }
    }
    function requestNotifications() {
        if ("Notification" in window && Notification.permission === "default") Notification.requestPermission();
    }

    /* ---------- Controls ---------- */
    function start(opts = {}) {
        audio(); requestNotifications();
        state = { ...blank(), ...state, ...opts, status: "running", startedAt: Date.now(), elapsedBefore: 0 };
        save();
    }
    function pause() {
        if (state.status !== "running") return;
        state.elapsedBefore = elapsed(); state.startedAt = null; state.status = "paused"; save();
    }
    function resume() {
        if (state.status !== "paused") return;
        audio();
        state.startedAt = Date.now(); state.status = "running"; save();
    }
    function reset() {
        stopRinging();
        const keep = { mode: state.mode, work_type: state.work_type, duration: state.duration, label: state.label, notes: state.notes, task_id: state.task_id };
        state = { ...blank(), ...keep }; save();
    }
    function update(patch) { state = { ...state, ...patch }; save(); }
    /** Seconds to log: whole elapsed time (stopwatch, or a countdown stopped early). */
    function loggable() {
        const secs = Math.round(state.status === "ringing" ? state.duration : Math.min(elapsed(), state.mode === "countdown" ? state.duration : Infinity));
        return { minutes: Math.floor(secs / 60), seconds: secs % 60 };
    }
    async function logAndReset(anchor) {
        const { minutes, seconds } = loggable();
        if (minutes === 0 && seconds < 1) { reset(); return null; }
        const res = await api("POST", "/api/focus", {
            work_type: state.work_type, minutes, seconds,
            label: state.label || null, notes: state.notes || null, task_id: state.task_id || null,
        });
        floatPoints(res.points, anchor);
        toast(`${fmtDuration(minutes, seconds)} of ${state.work_type} focus logged`, { points: res.points });
        reset();
        document.dispatchEvent(new CustomEvent("foci:logged"));
        return res;
    }

    /* ---------- Tick ---------- */
    function tick() {
        const fresh = load();             // another tab may have changed it
        const changed = JSON.stringify(fresh) !== JSON.stringify(state);
        state = fresh;
        if (state.status === "running" && state.mode === "countdown" && remaining() <= 0) {
            state.elapsedBefore = state.duration; state.startedAt = null; state.status = "ringing";
            save();
            startRinging();               // only the tab that noticed first rings
        } else if (state.status !== "ringing" && ringing) {
            stopRinging();
        } else if (changed) emit();
        renderPill();
        listeners.forEach(fn => fn(state, true));
    }

    /* ---------- Nav pill ---------- */
    function renderPill() {
        const pill = document.getElementById("timer-pill");
        if (!pill) return;
        const onHome = document.body.dataset.page === "home";
        pill.hidden = state.status === "idle" || onHome;
        if (pill.hidden) return;
        pill.className = `pill timer-pill ${state.work_type} ${state.status}`;
        const t = state.status === "ringing" ? "Time's up!" :
            state.mode === "countdown" ? fmtClock(remaining()) : fmtClock(elapsed());
        document.getElementById("timer-pill-text").textContent = t;
    }
    let ringToast = null;
    function onPillState() {
        if (document.body.dataset.page === "home") return;
        if (state.status === "ringing" && !ringToast) {
            ringToast = toast(`${state.work_type === "deep" ? "Deep" : "Shallow"} session finished`, {
                timeout: 0, action: { label: "Log it", fn: () => { ringToast = null; logAndReset(document.getElementById("timer-pill")); } },
            });
        } else if (state.status !== "ringing" && ringToast) { ringToast.close(); ringToast = null; }
    }
    listeners.add(onPillState);

    document.addEventListener("DOMContentLoaded", () => {
        const pill = document.getElementById("timer-pill");
        pill?.addEventListener("click", () => { location.href = "/#timer"; });
        // A session that finished while no page was open: ring now.
        if (state.status === "ringing") startRinging();
        tick();
    });
    setInterval(tick, 500);
    addEventListener("storage", e => { if (e.key === KEY) tick(); });

    return {
        get state() { return state; }, elapsed: () => elapsed(), remaining: () => remaining(),
        start, pause, resume, reset, update, loggable, logAndReset, stopRinging, playOnce,
        subscribe: fn => listeners.add(fn), requestNotifications,
    };
})();
