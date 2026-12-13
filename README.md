# FOCI

I discovered the pomodoro system back in high school, which helped me become more productive. However, the problem was that it felt like a never-ending cycle with no goal or point to it. This is the reason that I invented FOCI, A gamified productivity tracker that pays you in points. You log focus time and finish to-dos, you earn points, and you spend those points on rewards you set for yourself, like a movie night or a new game.

The central idea of FOCI is focus sessions. It was named after the plural form of focus in the field of mathematics, as a play on words to mean focuses or focus sessions.

This is version 2. Version 1 is here: https://youtu.be/c7SgNynQEfA?si=lYHbdrVIb43pXS4Y 

## The idea

Most productivity apps track what you did. FOCI also gives it a price.

Every minute of focus earns points. Deep work earns 2 points a minute and shallow work earns 1. Tasks have their own value based on priority. Rewards cost points, which could involve things like watching an episode of a show, getting yourself a coffee, shopping, etc.

You can change every number in Settings, and old entries keep the rate they were logged at. If I raise deep work to 3 points a minute tomorrow, last month's sessions don't suddenly get more valuable. This is something I found important in my usage. Making point-earning rate higher or lower depending on your motivation helps to prevent burnout, and keeping points ambiguous (instead of using focus minutes as currency) keeps the numbers fun and allows for other productivity functions like the to do list

## What's in it

### Home: the focus timer

The timer runs as a countdown (25, 50 or 90 minutes by default) or as a stopwatch. You pick deep or shallow, add a label like "coding" or "reading", and optionally link the session to a task.

It keeps running when you switch pages. The time shows in a small pill in the nav bar, and when it ends you get an alarm, a desktop notification, and a flashing tab title. If you're on another page when it finishes, a "Log it" button pops up so you don't have to go back.

You can also log a session by hand if you forgot to start the timer. The page shows how far you are toward your daily goal (4 hours by default), and the old "Completed a task" button from version 1 is still here because I use it.

### Tasks

A to-do list modelled on Todoist, since that's the app I was using before. There's one list, split into sections, and tasks can have sub-tasks nested as deep as you want. You can drag tasks between sections, and dropping a task slightly to the right of another one nests it as a sub-task.

The quick-add box reads what you type. "Essay draft friday 3pm p1" becomes a task called "Essay draft", due this Friday at 3pm, priority 1. The words it understood get highlighted as you type. If it guesses wrong, say "sat" in "sat exam", you click the x on that chip and it ignores the word.

| Type | Examples |
|------|----------|
| Dates | `today`, `tomorrow`, `friday`, `next friday`, `next week`, `this weekend`, `in 3 days`, `dec 20`, `20 dec 2027`, `12/20` |
| Times | `3pm`, `at 9:30am`, `15:00`, `noon` |
| Repeating | `every day`, `daily`, `every weekday`, `every mon, wed and fri`, `every other week`, `every 3 days`, `every 15th`, `monthly` |
| Priority | `p1` to `p4` |
| Points | `+10pts` sets a custom value for that task |
| Section | `/school` |

Finishing a task pays out its points right away. Finishing a repeating task moves it to its next date instead of closing it. Every completion has an Undo, and un-ticking a task takes the points back, because otherwise you could tick and un-tick forever.

### Statistics

The main stats page is meant to be quick to read. It has six numbers at the top (focus time, points earned, tasks done, average per day, average session, deep share) and one chart of minutes per day, stacked by work type. Periods longer than about four months switch to weekly bars. You can pick a period (7, 30 or 90 days, this week, month or year, all time, or custom dates) and filter by work type or label.

The in-depth page is where the longer analysis lives:

- totals and averages, compared with the previous period of the same length
- the deep vs shallow split
- current streak, longest streak, active days, and how many days I hit my goal
- a year-long calendar heatmap, like the GitHub contributions graph
- my most productive weekday and hour of the day
- focus time by label and by linked task
- points earned vs spent, and my balance over time
- achievements

There are 17 achievements, from "First Light" (log one session) to "Monk Mode" (500 hours). Locked ones show a progress bar.

### History

Everything that changed my balance, in one timeline: sessions, tasks, purchases and manual adjustments, grouped by day. You can click any entry to edit or delete it, and the balance recalculates. You can also search, filter by type, label or date, add a manual adjustment (it asks for a reason), and export everything to CSV.

### Purchase

The rewards shop. A reward has a name and a price. By default you can buy it as often as you like, but you can make it one-time only or limit it to so many per day, week or month. Buying takes two clicks, Buy and then Confirm, because one click felt too easy.

You can pin one reward as a saving goal, and it shows a progress bar at the top of the page. There's also a custom purchase for one-off things that aren't in the shop, and any purchase can be refunded.

### Settings

Point rates, task points per priority, whether sub-tasks earn points, timer presets, alarm sound and volume, daily goal, timezone, and label management. Renaming a label to one that already exists merges the two.

The Data card is for getting data in and out:

- **Download database backup** saves the whole SQLite file (`foci-backup-YYYY-MM-DD.db`).
- **Export history as CSV** saves the History timeline as a spreadsheet.
- **Import from file** takes either of those back. Drop a file on the box or click it to choose one.

Before anything changes, you see what's in the file: how many entries of each type, the date range, and what your balance will be afterwards.

A CSV can be imported two ways. **Add to my data** merges it with what's already there and skips rows that are already in the history, so importing the same file twice does nothing. **Replace my history** clears the current sessions, task completions, adjustments and purchases first, and leaves tasks, rewards and settings alone. If any row can't be read, nothing is imported, and the dialog tells you which rows failed and why (for example "Row 3: can't read the date").

A `.db` backup restores everything: history, tasks, rewards, achievements and settings.

At the bottom of the page, **Reset everything** deletes all sessions, tasks, sections, rewards, purchases, labels and achievements, so FOCI is back to a fresh install with a balance of 0. Settings are kept unless you tick "Also reset settings to their defaults". You have to type RESET to confirm.

## How it's built

- **Backend:** Python and Flask, split into blueprints, with a JSON API that the pages call.
- **Database:** SQLite with plain SQL, no ORM.
- **Frontend:** plain JavaScript (no framework), one script per page plus a few shared ones. Jinja templates.
- **Charts:** Plotly, drawn in the browser.
- **Tests:** 20 unittest tests.

It comes to roughly 6,000 lines across Python, JS, CSS and templates.

A few decisions I'd defend if asked:

**Points are stored as whole numbers, times 100.** 2.5 points is stored as 250. Floats drift (0.1 + 0.2 is not 0.3 in Python), and a points balance that's off by 0.0000001 looks broken. I made this change back in December 2025 and it saved me a lot of trouble later.

**The balance isn't stored anywhere.** It's calculated each time: all points from logs, minus every purchase that wasn't refunded. My first version kept a running total in a `state` table, and every edit or delete risked putting it out of sync. Now editing an old session just works.

**Each log keeps the rate it was earned at.** That's what lets you change rates in Settings without rewriting history. If you edit a session's minutes, it recalculates with its original rate. If you change its work type, it takes the new type's current rate.

**Database upgrades never delete data.** On startup the app checks a version number in the database and runs any upgrades it needs. Moving from my original tables to the new ones copied every row, checked that nothing was lost, and added one adjustment entry so my balance came out exactly the same as before.

**The timer lives in the browser's localStorage.** That way it survives page changes and refreshes, and it stays in sync if you have FOCI open in two tabs.

**Imports run inside one database transaction.** The preview runs the real import and then rolls it back, so the numbers it shows are exactly what you'll get. If any row fails, the whole import is rolled back too. Duplicates are matched on type, timestamp, duration and points for sessions, and on timestamp, name and price for purchases. The CSV doesn't include the rate a session was earned at, so it's worked out from its points and duration. Dates re-saved by Excel or Google Sheets (like `12/01/2026 9:30`) are accepted as well.

**Restoring a backup never touches the live file until the end.** The upload is written to a temporary file and checked: it has to be a SQLite database, pass an integrity check, and contain FOCI's tables. Then it's upgraded to the current schema if it came from an older version. Only after all that is it copied over the live database, using SQLite's backup API.

**The quick-add parser is hand-written.** It's about 230 lines of JavaScript and doesn't use a date library. I tested it against a fixed "today" so that weekday rules stay predictable, like "friday" always meaning the next Friday rather than today.

## How it was made

Version 1 was a smaller Flask app with a working timer & stopwatch, point logging and history, and a basic purchase page.

I started version 2 in November 2025 and worked on it on and off until March 2026, writing it by hand over 94 commits. That got me the database design, scaled-integer points, the focus forms, the "Completed a task" tracker, a dynamic query builder for filters, and the first statistics page with a chart. Then I got busy and it sat unfinished.

In December 2026 I finished it with Claude Code (Anthropic's AI coding tool). Before any code was written, it asked me 34 questions about how I wanted things to work: whether to sync with Todoist or build my own list (I built my own), whether un-ticking a task should take points back (yes), whether rewards could be bought on credit (no), what to do with my existing data, and so on. My answers became the spec.

Claude wrote most of the new code: the task list and its parser, the shop, history, the in-depth stats, achievements, settings, and the migration from my old database. It also restructured my original code into the layout below. I made the product decisions, reviewed the results, and tested it.

Testing happened in a real browser, with Claude driving Chrome and clicking through every page. That caught bugs that unit tests never would have:

- The full-width to-do bar on the home page made the whole page scroll sideways.
- Typing two tasks quickly and pressing Enter twice lost the second one.
- Notifications appeared behind open dialog windows instead of on top.
- The balance counter animated through decimals like "8,526.27" on its way to a whole number.
- The statistics chart went blank because my server was still serving an old cached page alongside a new script.

## My numbers so far

From January 7 to March 9, 2026, before the app was even finished, I logged:

- 102 hours of focus (95 deep, 7 shallow)
- 91 deep work sessions
- focus on 47 different days
- a best single day of 5.2 hours of deep work
- a longest streak of 16 days

Then I stopped logging around the same time I stopped working on the app.

## Running it

```bash
python3 -m venv venv && source venv/bin/activate
pip install -r requirements.txt
flask --app app run --debug
```

Then open http://127.0.0.1:5000.

The data goes in `productivity.db` in the project folder. To use a different file, set `FOCI_DB=/path/to/file.db`. The tables are created on first run.

If you're moving FOCI to another computer, download a backup in Settings on the old one and import it in Settings on the new one. Uploads can be up to 64 MB.

Run the tests with:

```bash
python -m unittest discover tests
```

## Project layout

```
app.py                  entry point
foci/
  __init__.py           creates the app, registers routes and error handling
  db.py                 SQLite connection helpers
  migrations.py         versioned schema upgrades, including the move off my old tables
  settings.py           user settings and their defaults
  points.py             point maths and the balance
  tasks.py              tasks, sub-tasks and sections
  recurrence.py         repeating tasks
  shop.py               rewards, purchases, limits, refunds
  history.py            the unified timeline, edits, CSV export
  stats.py              everything on the statistics pages
  achievements.py       the 17 achievements
  filters.py            period presets and work type / label filters
  data.py               CSV import, backup restore, and reset
  timeutil.py           timezone-aware dates
  routes/               Flask blueprints for pages and the JSON API
templates/              one Jinja page per screen, plus layout.html
static/css/style.css    the dark theme
static/js/              one script per page, plus common.js, timer.js, nlp.js, charts.js
tests/                  unit tests
```