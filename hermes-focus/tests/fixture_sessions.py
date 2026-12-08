"""A throwaway Hermes ``state.db`` full of invented chats, for tests and the browser E2E.

Nothing here comes from a real install: the titles and messages are made up. The schema is the slice of Hermes'
``sessions`` / ``messages`` tables that the plugin reads (it opens the real file read-only and never writes to it).

    python tests/fixture_sessions.py /tmp/focus-fixture/state.db     # builds the file, prints the ids

What the 10 interactive chats, 3 excluded rows and 1 compression lineage are for:

* ``INTERACTIVE``: ten ordinary chats, newest activity first, so the picker lists them in this order.
* ``LISBON_*``: one chat whose context was compressed twice. The picker shows it once (the root), its activity and
  message count come from the whole chain, and a card for it keeps working after a compression.
* ``CRON_ID`` (source ``cron``), ``HIDDEN_ID`` (hidden) and ``BOT_ID`` (titled "Bot Chat"): rows the picker must
  leave out.
* ``DELETED_ID``: an id that is *not* in the database, the state of a chat that was deleted after it was added to
  Focus. ``delete_session()`` removes a row the same way, for a test that adds a chat first and deletes it second.
"""

from __future__ import annotations

import sqlite3
import sys
import time
from pathlib import Path

SCHEMA = """
CREATE TABLE sessions (
  id TEXT PRIMARY KEY, source TEXT NOT NULL, model_config TEXT, parent_session_id TEXT,
  started_at REAL NOT NULL, ended_at REAL, end_reason TEXT, message_count INTEGER DEFAULT 0,
  title TEXT, archived INTEGER NOT NULL DEFAULT 0, hidden INTEGER NOT NULL DEFAULT 0);
CREATE TABLE messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, role TEXT NOT NULL, content TEXT,
  timestamp REAL NOT NULL, _compressed_summary INTEGER NOT NULL DEFAULT 0);
CREATE INDEX idx_messages_session_id ON messages(session_id);
"""

# (id, title, hours since the last message, [(role, text), ...])
INTERACTIVE = [
    ("fx_budget", "Quarterly budget review", 1, [
        ("user", "Can you help me compare Q3 spend against the plan for the marketing and tooling lines?"),
        ("assistant", "Yes. Tooling is 12% over plan, mostly seat growth; marketing is 4% under. Want a one-page summary?"),
        ("user", "Please, and flag anything above 10%."),
        ("assistant", "Done: one table, with tooling highlighted and two notes on what drove it.")]),
    ("fx_lisbon", "Trip planning: Lisbon", 2, []),  # filled by the compression lineage below
    ("fx_login", "Debug flaky login test", 3, [
        ("user", "The login test passes locally but fails about one run in five on CI."),
        ("assistant", "That pattern usually means a race between the redirect and the assertion. Can you share the wait logic?"),
        ("user", "It sleeps for 500 ms and then checks the URL."),
        ("assistant", "Replace the sleep with a wait for the dashboard heading; that removes the timing dependency.")]),
    ("fx_onboarding", "Draft the onboarding checklist", 5, [
        ("user", "Draft a first-week checklist for a new analyst joining the team."),
        ("assistant", "Here is a draft in four parts: accounts, introductions, first tasks and a Friday check-in.")]),
    ("fx_invoice", "Refactor the invoice export script", 8, [
        ("user", "The invoice export script is one 400-line function. Where would you split it?"),
        ("assistant", "Three seams: loading rows, formatting amounts, and writing the file. I would start with the formatter."),
        ("user", "Go ahead with the formatter."),
        ("assistant", "Extracted format_amount() with tests for rounding and negative values.")]),
    ("fx_meals", "Weekly meal plan and shopping list", 14, [
        ("user", "Plan five dinners that use leftovers well, and make the shopping list."),
        ("assistant", "Roast chicken, chicken fried rice, a soup from the carcass, pasta night and a sheet-pan fish dinner.")]),
    ("fx_offsite", "Plan the team offsite agenda", 22, [
        ("user", "We have a day and a half for the offsite. What should the agenda look like?"),
        ("assistant", "Day one: goals and a working session after lunch. Day two morning: decisions and owners.")]),
    ("fx_vendor", "Summarise the vendor contract", 30, [
        ("user", "Summarise the renewal terms in this contract in five bullets."),
        ("assistant", "Term, price increase cap, notice period, termination for convenience, and data return.")]),
    ("fx_reading", "Reading list for the winter", 52, [
        ("user", "Suggest six books on systems thinking that are not too dry."),
        ("assistant", "Start with a short classic, then two case-study books, then one on feedback loops.")]),
    ("fx_photos", "Photo backup cleanup", 96, [
        ("user", "What is a safe way to dedupe a photo library before backing it up?"),
        ("assistant", "Hash first, review the near-duplicates by eye, and move rather than delete until the backup verifies.")]),
]

LISBON_ROOT, LISBON_MID, LISBON_TIP = "fx_lisbon", "fx_lisbon_c1", "fx_lisbon_c2"
CRON_ID, HIDDEN_ID, BOT_ID = "fx_cron_digest", "fx_hidden", "fx_bot"
DELETED_ID = "fx_deleted_chat"  # never in the database
EXCLUDED_TITLES = {CRON_ID: "Nightly report digest", HIDDEN_ID: "Scratch notes", BOT_ID: "Bot Chat"}
TOTAL_SESSION_ROWS = len(INTERACTIVE) + 2 + 3  # + the two extra lineage rows + three excluded rows


def _add_session(con, sid, title, *, source="desktop", parent=None, end_reason=None, started, hidden=0, ended=None):
    con.execute("INSERT INTO sessions(id,source,parent_session_id,started_at,ended_at,end_reason,title,hidden) VALUES (?,?,?,?,?,?,?,?)",
                (sid, source, parent, started, ended, end_reason, title, hidden))


def _add_msgs(con, sid, msgs, last_ts):
    ts = last_ts - 60 * len(msgs)
    for role, text in msgs:
        ts += 60
        con.execute("INSERT INTO messages(session_id,role,content,timestamp) VALUES (?,?,?,?)", (sid, role, text, ts))


def build(path: str | Path, now: float | None = None) -> Path:
    """Create the file (parents too). Refuses to overwrite: pass a fresh path."""
    path = Path(path)
    if path.exists():
        raise FileExistsError(f"{path} exists; use a fresh path")
    path.parent.mkdir(parents=True, exist_ok=True)
    now = time.time() if now is None else now
    h = 3600.0
    con = sqlite3.connect(path)
    con.executescript(SCHEMA)
    for sid, title, hours, msgs in INTERACTIVE:
        last = now - hours * h
        if sid == LISBON_ROOT:
            # compressed twice: the root and the middle link end with "compression", the tip is the live chat
            _add_session(con, LISBON_ROOT, title, started=now - 80 * h, ended=now - 70 * h, end_reason="compression")
            _add_msgs(con, LISBON_ROOT, [("user", "I want four days in Lisbon in March. Where should we stay?"),
                                         ("assistant", "Alfama for atmosphere, Baixa for convenience. With four days, Baixa.")], now - 75 * h)
            _add_session(con, LISBON_MID, None, parent=LISBON_ROOT, started=now - 70 * h, ended=now - 40 * h, end_reason="compression")
            _add_msgs(con, LISBON_MID, [("user", "Draft a day-by-day outline with one long lunch each day."),
                                        ("assistant", "Day 1 neighbourhood walk, day 2 Belem, day 3 Sintra, day 4 slow morning and the airport.")], now - 45 * h)
            _add_session(con, LISBON_TIP, None, parent=LISBON_MID, started=now - 40 * h)
            _add_msgs(con, LISBON_TIP, [("user", "Swap Sintra and Belem, and add a note about booking tickets ahead."),
                                        ("assistant", "Swapped. Tickets for Sintra's palace are worth booking a week early.")], last)
            continue
        _add_session(con, sid, title, started=last - 2 * h)
        _add_msgs(con, sid, msgs, last)
    # rows the picker must leave out
    _add_session(con, CRON_ID, EXCLUDED_TITLES[CRON_ID], source="cron", started=now - 6 * h)
    _add_msgs(con, CRON_ID, [("user", "Run the nightly digest."), ("assistant", "Digest sent: 3 items.")], now - 6 * h)
    _add_session(con, HIDDEN_ID, EXCLUDED_TITLES[HIDDEN_ID], started=now - 7 * h, hidden=1)
    _add_msgs(con, HIDDEN_ID, [("user", "scratch"), ("assistant", "ok")], now - 7 * h)
    _add_session(con, BOT_ID, EXCLUDED_TITLES[BOT_ID], started=now - 9 * h)
    _add_msgs(con, BOT_ID, [("user", "hello"), ("assistant", "hi")], now - 9 * h)
    con.commit()
    con.close()
    return path


def delete_session(path: str | Path, sid: str) -> None:
    """Delete one session row and its messages, as Hermes does when a chat is deleted (the plugin never does this)."""
    con = sqlite3.connect(path)
    con.execute("DELETE FROM messages WHERE session_id=?", (sid,))
    con.execute("DELETE FROM sessions WHERE id=?", (sid,))
    con.commit()
    con.close()


def interactive_ids() -> list[str]:
    return [s[0] for s in INTERACTIVE]


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit("usage: python tests/fixture_sessions.py PATH/state.db   (PATH must not exist yet)")
    out = build(sys.argv[1])
    print(out)
    print("interactive:", ", ".join(interactive_ids()))
    print("excluded:", ", ".join(EXCLUDED_TITLES), "| deleted id (not in file):", DELETED_ID)
