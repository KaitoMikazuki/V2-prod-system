/* Todoist-style quick-add parser.

   FociNLP.parse("Essay draft friday at 3pm p1 every week +10pts /School", { sections })
   -> { content: "Essay draft", due_date, due_time, priority, points, recurrence,
        recurrence_text, section_id, tokens: [{start, end, type, text}] }

   Recognises
     dates       today, tod, tomorrow, tmr, monday…sunday (mon…sun), next friday,
                 next week, next month, this weekend, next weekend, in 3 days, in 2 weeks,
                 dec 20, 20 dec, december 20th 2027, 12/20, 2026-12-20
     times       3pm, 3:30pm, at 15:00, noon, midnight
     repeats     every day, daily, every weekday, every other week, every 3 days,
                 every mon, wed and fri, every 15th, weekly, monthly, yearly
     priority    p1 … p4
     points      +10pts, +2.5 points
     section     /section-name
   Dismissed snippets (Todoist's "click to un-highlight") are skipped. */
"use strict";

const FociNLP = (() => {
    const WD = { sun: 0, sunday: 0, mon: 1, monday: 1, tue: 2, tues: 2, tuesday: 2, wed: 3, weds: 3, wednesday: 3,
        thu: 4, thur: 4, thurs: 4, thursday: 4, fri: 5, friday: 5, sat: 6, saturday: 6 };
    const MO = { jan: 0, january: 0, feb: 1, february: 1, mar: 2, march: 2, apr: 3, april: 3, may: 4, jun: 5, june: 5,
        jul: 6, july: 6, aug: 7, august: 7, sep: 8, sept: 8, september: 8, oct: 9, october: 9, nov: 10, november: 10,
        dec: 11, december: 11 };
    const WD_RE = "(?:sunday|sun|monday|mon|tuesday|tues|tue|wednesday|weds|wed|thursday|thurs|thur|thu|friday|fri|saturday|sat)";
    const MO_RE = "(?:january|jan|february|feb|march|mar|april|apr|may|june|jun|july|jul|august|aug|september|sept|sep|october|oct|november|nov|december|dec)";
    const ORD = "(?:st|nd|rd|th)?";
    const B = "(?<![\\w/+#@!-])";      // left boundary
    const E = "(?![\\w])";             // right boundary
    const NUMW = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, other: 2 };

    const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
    const addMonths = (d, n) => { const x = new Date(d.getFullYear(), d.getMonth() + n, 1); const last = new Date(x.getFullYear(), x.getMonth() + 1, 0).getDate(); x.setDate(Math.min(d.getDate(), last)); return x; };
    const iso = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    const pyWd = js => (js + 6) % 7;      // JS Sun=0 -> Python Mon=0
    const nextWeekday = (today, wd, includeToday = false) => {
        let diff = (wd - today.getDay() + 7) % 7;
        if (diff === 0 && !includeToday) diff = 7;
        return addDays(today, diff);
    };
    const num = s => (/^\d+$/.test(s) ? Number(s) : NUMW[s.toLowerCase()] ?? 1);
    const validDate = (y, m, d) => { const x = new Date(y, m, d); return x.getMonth() === m && x.getDate() === d ? x : null; };
    const futureMonthDay = (today, m, d, year) => {
        if (year) return validDate(year < 100 ? 2000 + year : year, m, d);
        let x = validDate(today.getFullYear(), m, d);
        if (x && x < today) x = validDate(today.getFullYear() + 1, m, d);
        return x;
    };

    /* Each matcher: [type, regex source, handler(match, today) -> partial result | null] */
    const MATCHERS = [
        // ---------- repeats ----------
        ["recur", `${B}every\\s+(?:(other|\\d+|two|three|four|five|six)\\s+)?(day|days|week|weeks|month|months|year|years)${E}`, (m, t) => {
            const unit = m[2].toLowerCase().replace(/s$/, "");
            return { recurrence: { freq: unit, interval: m[1] ? num(m[1]) : 1 }, due_date: iso(t) };
        }],
        ["recur", `${B}every\\s+(weekday|workday|weekend)${E}`, (m, t) => {
            const days = m[1].toLowerCase() === "weekend" ? [5, 6] : [0, 1, 2, 3, 4];
            const first = [...Array(7).keys()].map(i => addDays(t, i)).find(d => days.includes(pyWd(d.getDay())));
            return { recurrence: { freq: "week", interval: 1, days }, due_date: iso(first) };
        }],
        ["recur", `${B}every\\s+(?:other\\s+)?(${WD_RE}(?:\\s*(?:,|and|&)\\s*${WD_RE})*)${E}`, (m, t) => {
            const names = m[1].toLowerCase().split(/\s*(?:,|and|&)\s*/).filter(Boolean);
            const js = [...new Set(names.map(n => WD[n]))];
            const days = js.map(pyWd).sort((a, b) => a - b);
            const first = [...Array(7).keys()].map(i => addDays(t, i)).find(d => js.includes(d.getDay()));
            const other = /every\s+other/i.test(m[0]);
            return { recurrence: { freq: "week", interval: other ? 2 : 1, days }, due_date: iso(first) };
        }],
        ["recur", `${B}every\\s+(\\d{1,2})(?:st|nd|rd|th)${E}`, (m, t) => {
            const md = Number(m[1]); if (md < 1 || md > 31) return null;
            let first = validDate(t.getFullYear(), t.getMonth(), md);
            if (!first || first < t) { const nm = addMonths(new Date(t.getFullYear(), t.getMonth(), 1), 1); first = new Date(nm.getFullYear(), nm.getMonth(), Math.min(md, new Date(nm.getFullYear(), nm.getMonth() + 1, 0).getDate())); }
            return { recurrence: { freq: "month", interval: 1, monthday: md }, due_date: iso(first) };
        }],
        ["recur", `${B}(daily|weekly|fortnightly|monthly|yearly|annually)${E}`, (m, t) => {
            const map = { daily: ["day", 1], weekly: ["week", 1], fortnightly: ["week", 2], monthly: ["month", 1], yearly: ["year", 1], annually: ["year", 1] };
            const [freq, interval] = map[m[1].toLowerCase()];
            return { recurrence: { freq, interval }, due_date: iso(t) };
        }],

        // ---------- dates ----------
        ["date", `${B}(today|tod|tonight)${E}`, (m, t) => ({ due_date: iso(t), ...(m[1].toLowerCase() === "tonight" ? { due_time: "19:00" } : {}) })],
        ["date", `${B}(tomorrow|tmrw|tmr)${E}`, (m, t) => ({ due_date: iso(addDays(t, 1)) })],
        ["date", `${B}(next|this)\\s+(week|month|year|weekend)${E}`, (m, t) => {
            const which = m[1].toLowerCase(), unit = m[2].toLowerCase();
            const thisWeekend = t.getDay() === 6 || t.getDay() === 0 ? t : nextWeekday(t, 6);
            if (unit === "weekend") return { due_date: iso(which === "this" ? thisWeekend : addDays(nextWeekday(t, 1), 5)) };
            if (which === "this") return null;
            if (unit === "week") return { due_date: iso(nextWeekday(t, 1)) };
            if (unit === "month") return { due_date: iso(new Date(t.getFullYear(), t.getMonth() + 1, 1)) };
            return { due_date: iso(new Date(t.getFullYear() + 1, 0, 1)) };
        }],
        ["date", `${B}(weekend)${E}`, (m, t) => ({ due_date: iso(t.getDay() === 6 || t.getDay() === 0 ? t : nextWeekday(t, 6)) })],
        ["date", `${B}in\\s+(\\d+|a|an|one|two|three|four|five|six|seven|eight|nine|ten)\\s+(day|days|week|weeks|month|months|year|years)${E}`, (m, t) => {
            const n = num(m[1]), unit = m[2].toLowerCase().replace(/s$/, "");
            if (unit === "day") return { due_date: iso(addDays(t, n)) };
            if (unit === "week") return { due_date: iso(addDays(t, 7 * n)) };
            if (unit === "month") return { due_date: iso(addMonths(t, n)) };
            return { due_date: iso(addMonths(t, 12 * n)) };
        }],
        ["date", `${B}(\\d{4})-(\\d{2})-(\\d{2})${E}`, m => {
            const d = validDate(+m[1], +m[2] - 1, +m[3]); return d ? { due_date: iso(d) } : null;
        }],
        ["date", `${B}(?:on\\s+)?(${MO_RE})\\.?\\s+(\\d{1,2})${ORD}(?:,?\\s+(\\d{4}))?${E}`, (m, t) => {
            const d = futureMonthDay(t, MO[m[1].toLowerCase()], +m[2], m[3] ? +m[3] : null); return d ? { due_date: iso(d) } : null;
        }],
        ["date", `${B}(?:on\\s+)?(\\d{1,2})${ORD}\\s+(?:of\\s+)?(${MO_RE})(?:,?\\s+(\\d{4}))?${E}`, (m, t) => {
            const d = futureMonthDay(t, MO[m[2].toLowerCase()], +m[1], m[3] ? +m[3] : null); return d ? { due_date: iso(d) } : null;
        }],
        ["date", `${B}(\\d{1,2})/(\\d{1,2})(?:/(\\d{2,4}))?${E}`, (m, t) => {
            const d = futureMonthDay(t, +m[1] - 1, +m[2], m[3] ? +m[3] : null); return d ? { due_date: iso(d) } : null;
        }],
        ["date", `${B}(?:(next|this)\\s+)?(?:on\\s+)?(${WD_RE})${E}`, (m, t) => {
            const wd = WD[m[2].toLowerCase()];
            let d = nextWeekday(t, wd, m[1]?.toLowerCase() === "this");
            if (m[1]?.toLowerCase() === "next") {
                // "next friday" = the friday of next week (Mon-Sun weeks)
                const monNext = nextWeekday(t, 1);
                d = addDays(monNext, (wd + 6) % 7);
            }
            return { due_date: iso(d) };
        }],

        // ---------- times ----------
        ["time", `${B}(?:at\\s+|@\\s*)?(\\d{1,2})(?::(\\d{2}))?\\s?(am|pm|a|p)${E}`, m => {
            let hh = +m[1]; const mm = m[2] ? +m[2] : 0; const ap = m[3].toLowerCase()[0];
            if (hh < 1 || hh > 12 || mm > 59) return null;
            if (ap === "p" && hh !== 12) hh += 12;
            if (ap === "a" && hh === 12) hh = 0;
            return { due_time: `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}` };
        }],
        ["time", `${B}(?:at\\s+|@\\s*)?([01]?\\d|2[0-3]):([0-5]\\d)${E}`, m => ({ due_time: `${m[1].padStart(2, "0")}:${m[2]}` })],
        ["time", `${B}(?:at\\s+)?(noon|midday|midnight)${E}`, m => ({ due_time: m[1].toLowerCase() === "midnight" ? "00:00" : "12:00" })],

        // ---------- priority & points ----------
        ["priority", `${B}p([1-4])${E}`, m => ({ priority: +m[1] })],
        ["points", `(?<![\\w])\\+(\\d+(?:\\.\\d{1,2})?)\\s?(?:pts?|points?)${E}`, m => ({ points: Number(m[1]) })],
    ];
    const COMPILED = MATCHERS.map(([type, src, fn]) => [type, new RegExp(src, "gi"), fn]);
    const SLOT = { recur: "date", date: "date", time: "time", priority: "priority", points: "points", section: "section" };

    function parse(text, { sections = [], dismissed = new Set(), today = null } = {}) {
        const t = today ? new Date(today) : new Date();
        t.setHours(0, 0, 0, 0);
        const out = { content: text, due_date: null, due_time: null, priority: null, points: null,
            recurrence: null, recurrence_text: null, section_id: null, tokens: [] };
        const taken = new Set();
        const overlaps = (s, e) => out.tokens.some(k => s < k.end && e > k.start);

        // Sections first: "/Name" with the longest matching section name.
        const byLen = [...sections].sort((a, b) => b.name.length - a.name.length);
        for (const sm of text.matchAll(/(?<![\w])\//g)) {
            const rest = text.slice(sm.index + 1).toLowerCase();
            const hit = byLen.find(s => {
                const n = s.name.toLowerCase();
                const alt = n.replace(/\s+/g, "-");
                const after = c => c === undefined || /\s/.test(c);
                return (rest.startsWith(n) && after(rest[n.length])) || (rest.startsWith(alt) && after(rest[alt.length]));
            });
            if (!hit) continue;
            const n = hit.name.toLowerCase();
            const len = rest.startsWith(n) ? n.length : n.replace(/\s+/g, "-").length;
            const tok = { start: sm.index, end: sm.index + 1 + len, type: "section" };
            tok.text = text.slice(tok.start, tok.end);
            if (dismissed.has(tok.text.toLowerCase())) continue;
            out.tokens.push(tok); out.section_id = hit.id; taken.add("section");
            break;
        }

        for (const [type, re, fn] of COMPILED) {
            const slot = SLOT[type];
            if (taken.has(slot)) continue;
            re.lastIndex = 0;
            for (const m of text.matchAll(re)) {
                const start = m.index, end = m.index + m[0].length;
                if (overlaps(start, end) || dismissed.has(m[0].toLowerCase())) continue;
                const res = fn(m, t);
                if (!res) continue;
                // a recurrence or date may carry a time ("tonight")
                if (res.due_time && type !== "time") { if (taken.has("time")) delete res.due_time; else taken.add("time"); }
                Object.assign(out, res);
                if (type === "recur") out.recurrence_text = m[0].trim().replace(/\s+/g, " ").toLowerCase();
                out.tokens.push({ start, end, type, text: m[0] });
                taken.add(slot);
                break;
            }
        }
        if (out.due_time && !out.due_date) out.due_date = iso(t);

        out.tokens.sort((a, b) => a.start - b.start);
        let content = "", last = 0;
        for (const k of out.tokens) { content += text.slice(last, k.start); last = k.end; }
        content += text.slice(last);
        out.content = content.replace(/\s+/g, " ").trim();
        return out;
    }

    function highlight(text, tokens) {
        const esc = s => s.replace(/[&<>]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));
        let html = "", last = 0;
        for (const k of [...tokens].sort((a, b) => a.start - b.start)) {
            html += esc(text.slice(last, k.start)) + `<mark class="${k.type}">${esc(text.slice(k.start, k.end))}</mark>`;
            last = k.end;
        }
        return html + esc(text.slice(last)) + " ";
    }

    function describeRule(rule) {
        if (!rule) return "";
        const n = rule.interval || 1;
        const names = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
        if (rule.freq === "week" && rule.days?.length) {
            const d = rule.days.join(",");
            if (d === "0,1,2,3,4") return n === 1 ? "every weekday" : `every ${n} weeks on weekdays`;
            if (d === "5,6") return "every weekend";
            const list = rule.days.map(i => names[i]).join(", ");
            return n === 1 ? `every ${list}` : n === 2 ? `every other ${list}` : `every ${n} weeks on ${list}`;
        }
        if (rule.freq === "month" && rule.monthday) {
            const d = rule.monthday, sfx = d % 10 === 1 && d !== 11 ? "st" : d % 10 === 2 && d !== 12 ? "nd" : d % 10 === 3 && d !== 13 ? "rd" : "th";
            return `every ${d}${sfx}`;
        }
        return n === 1 ? `every ${rule.freq}` : n === 2 ? `every other ${rule.freq}` : `every ${n} ${rule.freq}s`;
    }

    return { parse, highlight, describeRule, iso };
})();

if (typeof module !== "undefined") module.exports = FociNLP;
