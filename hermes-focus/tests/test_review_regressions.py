"""Regression tests for the independent pre-publication review (B3, B4, S1, S3 server half, S5, S6).

Each test reproduces the probe the reviewer ran; every one fails on the 0.1.0 code that was reviewed."""
import json
import os
import sqlite3
import subprocess
import sys
import threading
from pathlib import Path

import pytest

import focus_core as core
from conftest import SCHEMA, T0, FakeDb

H = 3_600_000
D = 24 * H
S = T0 / 1000
HERE = Path(__file__).resolve().parent


def add(id_="alpha", **kw):
    return core.add_item({"id": id_, **kw})


# ------------------------------------------------------------------ B3: the database path is a path, not a URI
@pytest.mark.parametrize("dirname,fname", [("plain", "state.db"), ("plain", "room#1.db"), ("plain", "a?b.db"), ("plain", "100%25.db"),
                                          ("plain", "my room.db"), ("d#1 ?x%41", "state.db"), ("plain", "room#frag?mode=rw.db")])
def test_db_names_with_uri_characters_open_the_exact_file_and_create_nothing(tmp_path, monkeypatch, dirname, fname):
    d = tmp_path / dirname
    d.mkdir()
    target = d / fname
    FakeDb(target).session("only", title="Only chat")
    monkeypatch.setenv("HERMES_FOCUS_DB", str(target))
    before = sorted(p.name for p in tmp_path.rglob("*"))
    con = core._connect()
    try:
        opened = con.execute("PRAGMA database_list").fetchone()["file"]
        assert Path(opened).resolve() == target.resolve(), "the exact requested file was opened"
        assert con.execute("SELECT id FROM sessions").fetchall()[0]["id"] == "only"
        # read-only is enforced by SQLite itself (mode=ro), independently of the query_only pragma
        con.execute("PRAGMA query_only=OFF")
        with pytest.raises(sqlite3.OperationalError):
            con.execute("CREATE TABLE intruder (a)")
        with pytest.raises(sqlite3.OperationalError):
            con.execute("DELETE FROM sessions")
    finally:
        con.close()
    assert sorted(p.name for p in tmp_path.rglob("*")) == before, "no sibling file was created"
    assert core.lookup_sessions(["only"])["only"]["title"] == "Only chat"


def test_missing_or_non_database_paths_are_unavailable_and_create_nothing(tmp_path, monkeypatch):
    monkeypatch.setenv("HERMES_FOCUS_DB", str(tmp_path / "nope#.db"))
    with pytest.raises(core.DbUnavailable):
        core._connect()
    assert list(tmp_path.iterdir()) == []
    (tmp_path / "junk.db").write_text("this is not sqlite at all")
    monkeypatch.setenv("HERMES_FOCUS_DB", str(tmp_path / "junk.db"))
    with pytest.raises(core.DbUnavailable):
        core._connect()
    (tmp_path / "adir").mkdir()
    monkeypatch.setenv("HERMES_FOCUS_DB", str(tmp_path / "adir"))
    with pytest.raises(core.DbUnavailable):
        core._connect()


def test_a_symlinked_database_is_followed_to_a_regular_file(tmp_path, monkeypatch):
    real = tmp_path / "real#.db"
    FakeDb(real).session("s", title="Via link")
    (tmp_path / "link.db").symlink_to(real)
    monkeypatch.setenv("HERMES_FOCUS_DB", str(tmp_path / "link.db"))
    assert core.lookup_sessions(["s"])["s"]["title"] == "Via link"


# ------------------------------------------------------------------ B4: an Undo undoes one specific change
def test_undo_reverses_only_the_change_it_belongs_to(db):
    add()
    a = core.patch_item("alpha", {"status": "waiting", "note": "A's note"})  # client A moves it
    b = core.patch_item("alpha", {"status": "backlog", "note": "B's note"})  # client B moves it again
    rev = core.read_state()["rev"]
    with pytest.raises(core.Refused) as e:  # A, refreshed to the current rev, presses Undo
        core.undo_item("alpha", {"op": a["op"], "rev": rev})
    assert e.value.status == 409 and e.value.code == "changed_since"
    assert core.read_state()["items"][0]["status"] == "backlog", "B's move was not unwound"
    out = core.undo_item("alpha", {"op": b["op"]})  # B can undo B
    assert out["item"]["status"] == "waiting" and out["item"]["note"] == "A's note"


def test_undo_survives_unrelated_changes_to_other_cards(db):
    add("alpha")
    add("bravo")
    moved = core.patch_item("alpha", {"status": "waiting", "note": "x"})
    core.patch_item("bravo", {"status": "waiting", "note": "y"})
    core.add_item({"id": "charlie"})
    out = core.undo_item("alpha", {"op": moved["op"]})  # no rev: unrelated board changes do not matter
    assert out["item"]["status"] == "now"


def test_undo_needs_an_op(db):
    add()
    core.patch_item("alpha", {"status": "waiting", "note": "x"})
    with pytest.raises(core.Refused) as e:
        core.undo_item("alpha", {})
    assert e.value.status == 400 and e.value.extra["field"] == "op"


def test_every_acknowledged_mutation_returns_a_distinct_op_stored_on_the_item(db):
    ops = []
    ops.append(add()["op"])
    assert core.read_state()["items"][0]["op"] == ops[-1]
    ops.append(core.patch_item("alpha", {"status": "waiting", "note": "x"})["op"])
    ops.append(core.undo_item("alpha", {"op": ops[-1]})["op"])
    removed = core.delete_item("alpha")
    ops.append(removed["op"])
    ops.append(core.restore_item("alpha", {"op": removed["op"]})["op"])
    assert all(ops) and len(set(ops)) == len(ops)
    assert core.read_state()["items"][0]["op"] == ops[-1]


def test_undo_add_deletes_only_if_nobody_touched_the_card(db):
    first = add()
    core.patch_item("alpha", {"status": "waiting", "note": "B moved it"})
    with pytest.raises(core.Refused) as e:
        core.delete_item("alpha", op=first["op"])  # A's "Undo add"
    assert e.value.code == "changed_since" and core.read_state()["items"][0]["status"] == "waiting"
    other = add("bravo")
    core.patch_item("alpha", {"status": "now"})
    assert core.delete_item("bravo", op=other["op"])["removed"]["id"] == "bravo"  # untouched: removed


def test_undo_remove_restores_only_the_removal_it_belongs_to(db):
    add()
    r1 = core.delete_item("alpha")
    add()
    r2 = core.delete_item("alpha")  # the latest tombstone is a different removal
    with pytest.raises(core.Refused) as e:
        core.restore_item("alpha", {"op": r1["op"]})
    assert e.value.code == "changed_since"
    assert core.read_state()["items"] == []
    assert core.restore_item("alpha", {"op": r2["op"]})["item"]["id"] == "alpha"


def test_a_snooze_that_ends_makes_an_older_undo_stale(db, clock):
    add()
    moved = core.patch_item("alpha", {"status": "snoozed", "until": T0 + 1000})
    clock["now"] = T0 + 5000
    core.read_state()  # the snooze fires: a change of its own
    with pytest.raises(core.Refused) as e:
        core.undo_item("alpha", {"op": moved["op"]})
    assert e.value.code == "changed_since"


def test_dismiss_return_only_clears_the_marker_the_caller_saw(db, clock):
    add()
    core.patch_item("alpha", {"status": "snoozed", "until": T0 + 1000})
    clock["now"] = T0 + 2000
    first = core.read_state()["items"][0]["returned_at"]
    core.patch_item("alpha", {"status": "snoozed", "until": T0 + 5000})
    clock["now"] = T0 + 9000
    second = core.read_state()["items"][0]["returned_at"]
    assert first != second
    with pytest.raises(core.Refused) as e:  # the delayed acknowledgement of the first dismissal
        core.dismiss_return("alpha", {"returned_at": first})
    assert e.value.code == "changed_since"
    assert core.read_state()["items"][0]["returned_at"] == second, "the newer marker survived"
    assert core.dismiss_return("alpha", {"returned_at": second})["item"]["returned_at"] is None
    assert core.dismiss_return("alpha", {"returned_at": second})["item"]["returned_at"] is None  # idempotent
    with pytest.raises(core.Refused) as e:
        core.dismiss_return("alpha", {})
    assert e.value.status == 400


def test_two_clients_over_http(client):
    b = client.base
    a = client.post(f"{b}/desktop/items", json={"id": "alpha"}).json()
    ra = client.patch(f"{b}/desktop/items/alpha", json={"status": "waiting", "note": "from A", "rev": a["rev"]}).json()
    rb = client.patch(f"{b}/desktop/items/alpha", json={"status": "backlog", "note": "from B", "rev": ra["rev"]}).json()
    r = client.post(f"{b}/desktop/items/alpha/undo", json={"op": ra["op"], "rev": rb["rev"]})
    assert r.status_code == 409 and r.json()["error"] == "changed_since"
    assert client.get(f"{b}/desktop/state").json()["items"][0]["status"] == "backlog"


# ------------------------------------------------------------------ S1: an edit never vanishes into an expiry
def test_reschedule_after_the_snooze_expired_is_a_conflict_not_a_silent_success(db, clock):
    item = add(status="snoozed", until=T0 + 1000)["item"]
    rev = core.read_state()["rev"]  # the dialog was opened on this view
    clock["now"] = T0 + 5000  # the snooze ends while the dialog is open; nobody reads the board
    with pytest.raises(core.Refused) as e:
        core.patch_item("alpha", {"until": T0 + 10 * H, "rev": rev})  # a status-less Reschedule
    assert e.value.status == 409 and e.value.code == "conflict" and e.value.extra["rev"] > rev
    st = core.read_state()["items"][0]
    assert st["status"] == "now" and st["returned_at"] == T0 + 1000, "the expiry was persisted, so the client reloads and sees it"
    assert item["until"] == T0 + 1000


def test_a_timer_for_an_item_that_is_not_snoozed_is_refused_even_without_a_rev(db, clock):
    add(status="snoozed", until=T0 + 1000)
    clock["now"] = T0 + 5000
    with pytest.raises(core.Refused) as e:
        core.patch_item("alpha", {"until": T0 + 10 * H})
    assert e.value.status == 400 and e.value.extra["field"] == "until"


def test_reschedule_with_an_explicit_target_applies_after_expiry(db, clock):
    add(status="snoozed", until=T0 + 1000)
    clock["now"] = T0 + 5000
    out = core.patch_item("alpha", {"status": "snoozed", "until": T0 + 10 * H})["item"]
    assert out["status"] == "snoozed" and out["until"] == T0 + 10 * H and out["returned_at"] is None


# ------------------------------------------------------------------ S3 (server): review days
def zone(monkeypatch, name):
    import zoneinfo

    monkeypatch.setattr(core, "profile_tz", lambda: zoneinfo.ZoneInfo(name))


def test_review_day_is_a_calendar_day_in_the_profile_zone(db, monkeypatch, clock):
    zone(monkeypatch, "Pacific/Auckland")  # T0 is 2027-01-15 08:00 UTC = 21:00 on the 15th in Auckland
    it = add(status="backlog", review="2027-01-15")["item"]
    assert it["review_day"] == "2027-01-15" and it["review_due"] is True
    assert it["review"] == core.start_of_day_ms(core.day_of(it["review"]))
    later = add("bravo", status="backlog", review="2027-01-16")["item"]
    assert later["review_day"] == "2027-01-16" and later["review_due"] is False
    st = core.read_state()
    assert st["today"] == "2027-01-15" and st["tz"] in ("NZDT", "+13")


def test_two_zones_agree_what_day_a_review_falls_on(db, monkeypatch, clock):
    zone(monkeypatch, "America/Los_Angeles")  # still the 15th (00:00 UTC-8... T0 is 00:00 on the 15th in LA)
    add(status="backlog", review="2027-01-15")
    first = core.read_state()["items"][0]
    zone(monkeypatch, "Pacific/Auckland")
    second = core.read_state()["items"][0]
    assert first["review_day"] == "2027-01-15" and second["review_day"] == "2027-01-15", (first["review_day"], second["review_day"])  # one saved day, one answer in every zone
    # the stored value is one instant; the day it shows is decided by the server's zone alone, never by the browser
    assert "review_day" in first and "review_due" in first


def test_the_review_cutoff_is_the_start_of_today_not_24_hours_ago(db, monkeypatch, clock):
    clock["now"] = T0 + 4 * H  # 12:00 UTC on 2027-01-15
    now = clock["now"]
    add("alpha", status="backlog", review=now - 3 * H)  # 09:00 today: fine
    add("bravo", status="backlog", review="2027-01-15")
    with pytest.raises(core.Refused) as e:
        add("charlie", status="backlog", review=now - 16 * H)  # 20:00 yesterday: under 24 h ago, but yesterday
    assert e.value.extra["field"] == "review"
    with pytest.raises(core.Refused):
        add("delta", status="backlog", review="2027-01-14")


def test_editing_only_the_note_keeps_an_old_review_date(db, clock):
    add(status="backlog", note="n", review="2027-01-16")
    clock["now"] = T0 + 5 * D  # the review day is now long past
    kept = core.read_state()["items"][0]["review"]
    out = core.patch_item("alpha", {"note": "new note"})["item"]
    assert out["note"] == "new note" and out["review"] == kept and out["review_due"] is True
    out = core.patch_item("alpha", {"note": "again", "review": "2027-01-16"})["item"]  # the unchanged date sent back is fine
    assert out["review"] == kept
    with pytest.raises(core.Refused):
        core.patch_item("alpha", {"review": "2027-01-17"})  # a different past date is not


@pytest.mark.parametrize("bad", ["2027-02-30", "2027-13-01", "12/15", "tomorrow", "2027-1-5", 5.5, True, 10 ** 30, -5, 0, "2027-01-15T10:00"])
def test_review_input_is_validated(db, bad):
    with pytest.raises(core.Refused) as e:
        add(status="backlog", review=bad)
    assert e.value.status == 400 and e.value.extra["field"] == "review"


# ------------------------------------------------------------------ S5: one identity per chat, and Hermes' own lineage rules
def lineage(db, parent_end="compression"):
    db.session("root", title="Original", end_reason=parent_end, started=S - 500)
    db.session("mid", parent="root", end_reason="compression", started=S - 300)
    db.session("tip", parent="mid", started=S - 100)
    for sid, t in (("root", 450), ("mid", 250), ("tip", 50)):
        db.msg(sid, "user", f"q {sid}", S - t)
        db.msg(sid, "assistant", f"a {sid}", S - t + 1)


def test_adding_by_segment_id_stores_the_lineage_root_and_never_duplicates(db):
    lineage(db)
    out = add("tip")
    assert out["item"]["id"] == "root" and [i["id"] for i in core.read_state()["items"]] == ["root"]
    with pytest.raises(core.Refused) as e:
        add("root")
    assert e.value.code == "exists"
    with pytest.raises(core.Refused) as e:
        add("mid")
    assert e.value.code == "exists" and e.value.extra["item"]["id"] == "root"
    assert core.patch_item("tip", {"status": "waiting", "note": "x"})["item"]["id"] == "root", "a segment id finds its card"


def test_existing_root_and_tip_duplicates_collapse_to_the_root(db, env):
    lineage(db)
    add("root")
    p = core.state_path()
    st = json.loads(p.read_text())
    dup = dict(st["items"]["root"], id="tip", status="waiting", note="from the tip card", moved_at=T0 + 5)
    st["items"]["tip"] = dup
    p.write_text(json.dumps(st))
    ids = [i["id"] for i in core.read_state()["items"]]
    assert ids == ["root"], "shown once"
    core.add_item({"id": "alpha"})  # the next write repairs the file
    assert sorted(json.loads(p.read_text())["items"]) == ["alpha", "root"]


def test_competing_tips_follow_hermes_ordering(db):
    db.session("p", end_reason="compression", started=S - 500)
    db.session("open", parent="p", started=S - 100)
    db.session("ended_comp", parent="p", end_reason="compression", started=S - 300)
    db.session("tip2", parent="ended_comp", started=S - 50)
    for sid in ("p", "open", "ended_comp", "tip2"):
        db.msg(sid, "user", "x", S - 10)
    with core.open_graph() as g:
        assert g.lineage("p") == ["p", "ended_comp", "tip2"], "the child that itself ended by compression is preferred"
        assert g.root_of("tip2") == "p" and g.root_of("ended_comp") == "p"
        assert g.root_of("open") == "open", "the losing sibling is not part of the chain"


def test_most_recently_active_wins_a_tie(db):
    db.session("p", end_reason="compression", started=S - 500)
    db.session("older", parent="p", started=S - 300)
    db.session("newer", parent="p", started=S - 200)
    db.msg("older", "user", "late message", S - 5)  # older start, but active more recently
    db.msg("newer", "user", "early message", S - 150)
    with core.open_graph() as g:
        assert g.lineage("p") == ["p", "older"]


@pytest.mark.parametrize("child_kwargs", [
    {"mc": json.dumps({"_branched_from": "p"})}, {"mc": json.dumps({"_delegate_from": "p"})}, {"mc": json.dumps({"_reset_from": "p"})},
    {"source": "tool"}])
def test_branch_delegate_reset_and_tool_children_are_not_continuations(db, child_kwargs):
    db.session("p", end_reason="compression", started=S - 500)
    db.session("c", parent="p", started=S - 100, **child_kwargs)
    with core.open_graph() as g:
        assert g.lineage("p") == ["p"] and g.root_of("c") == "c"


def test_one_malformed_model_config_does_not_break_the_graph(db):
    db.session("broken", title="Broken config", mc="{this is not json", started=S - 10)
    db.msg("broken", "user", "hello", S - 5)
    db.session("weird", title="List config", mc="[1,2]", started=S - 10)
    db.msg("weird", "user", "hello", S - 5)
    ids = {s["id"] for s in core.list_sessions("", 100)["sessions"]}
    assert {"alpha", "broken", "weird"} <= ids
    assert core.lookup_sessions(["alpha"])["alpha"]["exists"]
    add("broken")


@pytest.mark.parametrize("tip_kwargs,why", [({"archived": 1}, "archived"), ({"hidden": 1}, "hidden"), ({"source": "cron"}, "cron"),
                                           ({"title": "Bot Chat"}, "bot")])
def test_an_exclusion_on_the_effective_tip_applies_to_the_whole_chat(db, tip_kwargs, why):
    db.session("r", title="Fine chat", end_reason="compression", started=S - 500)
    db.session("t", parent="r", started=S - 100, **tip_kwargs)
    db.msg("r", "user", "q", S - 400)
    db.msg("t", "user", "q2", S - 50)
    assert "r" not in {s["id"] for s in core.list_sessions("", 100)["sessions"]}
    with pytest.raises(core.Refused) as e:
        add("t")
    assert e.value.code == "not_eligible"


def test_add_refuses_excluded_chats_the_picker_would_never_show(db):
    db.session("cronrun", source="cron", title="Nightly", started=S - 100)
    db.msg("cronrun", "user", "run", S - 90)
    with pytest.raises(core.Refused) as e:
        add("cronrun")
    assert e.value.status == 422 and e.value.code == "not_eligible"


def _parity_db(path):
    con = sqlite3.connect(path)
    con.executescript(SCHEMA)
    for ddl in ("ALTER TABLE sessions ADD COLUMN created_source TEXT", "ALTER TABLE sessions ADD COLUMN last_activity_at REAL",
                "ALTER TABLE sessions ADD COLUMN session_key TEXT",
                "CREATE INDEX idx_messages_session ON messages(session_id, timestamp)"):
        con.execute(ddl)
    n = {"i": 0}

    def row(sid, parent=None, end=None, started=1000.0, mc=None, source="desktop", created=None, last=None, ended=None, key=None):
        con.execute("INSERT INTO sessions(id,source,model_config,parent_session_id,started_at,ended_at,end_reason,created_source,last_activity_at,session_key) "
                    "VALUES (?,?,?,?,?,?,?,?,?,?)", (sid, source, mc, parent, started, ended, end, created, last, key))

    row("P1", end="compression"); row("P1a", "P1", started=10); row("P1b", "P1", end="compression", started=5); row("P1c", "P1", started=20, ended=30, end="user_exit")
    row("P2", end="compression"); row("P2a", "P2", started=50, last=900); row("P2b", "P2", started=60, last=100)
    row("P3", end="compression"); row("P3a", "P3", started=50); row("P3b", "P3", started=50)
    row("P4", end="compression"); row("P4a", "P4", mc=json.dumps({"_branched_from": "x"})); row("P4b", "P4", mc=json.dumps({"_delegate_from": "x"}))
    row("P4c", "P4", mc=json.dumps({"_reset_from": "x"})); row("P4d", "P4", source="tool")
    row("P5", end="compression"); row("P5a", "P5", created="subagent")
    row("P6", end="compression", created="subagent"); row("P6a", "P6", created="subagent")
    row("P7", end="session_reset"); row("P7a", "P7", started=2000)
    row("P8", end="compression"); row("P8a", "P8", mc="{broken json"); row("P8b", "P8", mc="[1]", started=3000)
    row("P9", end="compression", mc=json.dumps({"_delegate_from": "z"})); row("P9a", "P9", created="subagent")
    row("PA", end="compression", mc=json.dumps({"_delegate_from": "z", "_chat_adopted": True})); row("PAa", "PA", created="subagent")
    row("PB", end="compression"); row("PBa", "PB", started=100, last=None); row("PBb", "PB", started=100, last=50.0)
    con.execute("INSERT INTO messages(session_id,role,content,timestamp) VALUES ('P3a','user','x',700), ('P3b','user','y',800)")
    con.commit()
    con.close()


def test_forward_chain_matches_hermes_own_sql(tmp_path, monkeypatch):
    """Parity: the plugin's chain step gives the same answer as Hermes' ``_CHAIN_STEP_SQL`` on every row of a scenario database."""
    src, py = os.environ.get("HERMES_AGENT_SRC"), os.environ.get("HERMES_PYTHON", "python3")
    if not src or not (Path(src) / "persistence").is_dir():
        pytest.skip("HERMES_AGENT_SRC is not set (needed only for this parity check against Hermes' own SQL)")
    path = tmp_path / "parity.db"
    _parity_db(path)
    r = subprocess.run([py, str(HERE / "hermes_chain_probe.py"), str(path)], capture_output=True, text=True, timeout=100)
    if r.returncode != 0:
        pytest.skip(f"{py} cannot import Hermes' persistence layer: {r.stderr.strip().splitlines()[-1:]}")
    theirs = json.loads(r.stdout.strip().splitlines()[-1])
    monkeypatch.setenv("HERMES_FOCUS_DB", str(path))
    with core.open_graph() as g:
        ours = {sid: g.next(sid) for sid in theirs}
    assert ours == theirs
    assert any(v for v in theirs.values()) and sum(1 for v in theirs.values() if v) >= 6, "the scenarios do exercise the walk"


# ------------------------------------------------------------------ S6: input, files and failures
def test_revision_numbers_must_be_whole_numbers(db):
    first = add()
    for bad in (first["rev"] + 0.75, True, "1", -1, [1]):
        with pytest.raises(core.Refused) as e:
            core.patch_item("alpha", {"status": "waiting", "note": "x", "rev": bad})
        assert e.value.status == 400 and e.value.code == "bad_rev"
    assert core.patch_item("alpha", {"status": "waiting", "note": "x", "rev": first["rev"]})["item"]["status"] == "waiting"


@pytest.mark.parametrize("until", [10 ** 30, 2 ** 63, core.MAX_MS + 1, -1, 0, 1.5, True, float("nan"), float("inf")])
def test_snooze_times_are_bounded_whole_milliseconds(db, until):
    with pytest.raises(core.Refused) as e:
        add(status="snoozed", until=until)
    assert e.value.status == 400 and e.value.extra["field"] == "until"


def test_non_standard_json_is_a_400_not_a_500(client):
    for raw in ('{"id":"alpha","status":"snoozed","until":Infinity}', '{"id":"alpha","x":NaN}', '{"id":"alpha","x":-Infinity}'):
        r = client.post(f"{client.base}/desktop/items", content=raw, headers={"content-type": "application/json"})
        assert r.status_code == 400 and r.json()["error"] == "bad_json"


def test_a_huge_body_is_refused_while_it_streams(client):
    def chunks():
        for _ in range(4000):
            yield b"x" * 1024  # 4 MB, no Content-Length

    r = client.post(f"{client.base}/desktop/items", content=chunks(), headers={"content-type": "application/json"})
    assert r.status_code == 413
    r = client.post(f"{client.base}/desktop/items", content=b'{"id":"alpha","pad":"' + b"y" * 70_000 + b'"}', headers={"content-type": "application/json"})
    assert r.status_code == 413


def test_state_schema_is_validated_and_never_overwritten(db, env):
    p = env / "focus" / "state.json"
    p.parent.mkdir(parents=True)
    bad_files = ['{"rev": "x", "items": {}}', '{"items": []}', '{"items": {"a": 5}}', '{"items": {"a": {"status": "bogus"}}}',
                 '{"items": {"a": {"status": "now", "until": "soon"}}}', '{"removed": {"a": {"item": {"status": "now"}}}}', "[]", '{"rev": 1.5}']
    for raw in bad_files:
        p.write_text(raw)
        for fn in (core.read_state, lambda: core.add_item({"id": "alpha"})):
            with pytest.raises(core.Refused) as e:
                fn()
            assert e.value.code == "state_corrupt" and e.value.status == 500
        assert p.read_text() == raw, "a damaged file is left exactly as it was"


def test_a_missing_database_is_unavailable_not_deleted(db, env):
    add()
    (env / "state.db").rename(env / "moved.db")
    st = core.read_state()
    it = st["items"][0]
    assert st["sessions_ok"] is False and it["exists"] is True and it["meta_unavailable"] is True and it["title"] != "Chat no longer exists"
    with pytest.raises(core.Refused) as e:
        add("bravo")
    assert e.value.status == 503 and e.value.code == "sessions_unavailable"
    with pytest.raises(core.DbUnavailable):
        core.list_sessions()


def test_a_database_failure_after_a_committed_mutation_does_not_report_failure(db, monkeypatch):
    add()
    real = core.lookup_sessions

    def flaky(ids):
        if flaky.armed:
            raise core.DbUnavailable("disk went away")
        return real(ids)

    flaky.armed = False
    monkeypatch.setattr(core, "lookup_sessions", flaky)
    flaky.armed = True  # the write below commits first; the metadata lookup after it fails
    out = core.patch_item("alpha", {"status": "waiting", "note": "kept"})
    assert out["item"]["status"] == "waiting" and out["item"]["meta_unavailable"] is True and out["op"]
    flaky.armed = False
    assert core.read_state()["items"][0]["note"] == "kept"


def test_errors_are_public_and_redacted(client, monkeypatch, env):
    def boom(*a, **k):
        raise RuntimeError(f"cannot open {env}/secret/place.db")

    with monkeypatch.context() as m:
        m.setattr(core, "read_state", boom)
        r = client.get(f"{client.base}/desktop/state")
    assert r.status_code == 500 and r.json()["error"] == "internal" and str(env) not in r.text and "secret" not in r.text
    (env / "focus").mkdir(exist_ok=True)
    (env / "focus" / "state.json").write_text("{nope")
    r = client.get(f"{client.base}/desktop/state")
    assert r.status_code == 500 and r.json()["error"] == "state_corrupt" and str(env) not in r.text


def test_the_health_route_does_not_reveal_the_state_path(client, env):
    assert str(env) not in client.get(f"{client.base}/health").text


def test_state_files_are_private_and_the_parent_directory_is_synced(db, env, monkeypatch):
    synced = []
    real = os.fsync
    monkeypatch.setattr(os, "fsync", lambda fd: (synced.append(os.fstat(fd).st_mode), real(fd))[1])
    add()
    p = env / "focus" / "state.json"
    assert oct(p.stat().st_mode & 0o777) == "0o600" and oct(p.parent.stat().st_mode & 0o777) == "0o700"
    import stat as st

    assert any(st.S_ISDIR(m) for m in synced), "the directory was fsynced after the rename"
    assert any(st.S_ISREG(m) for m in synced)


def test_symlinked_or_non_regular_state_and_lock_are_refused(db, env, tmp_path):
    d = env / "focus"
    d.mkdir()
    target = tmp_path / "elsewhere.json"
    target.write_text("{}")
    (d / "state.json").symlink_to(target)
    with pytest.raises(core.Refused) as e:
        add()
    assert e.value.code == "state_unsafe" and target.read_text() == "{}"
    (d / "state.json").unlink()
    (d / "state.json.lock").symlink_to(target)
    with pytest.raises(core.Refused) as e:
        add()
    assert e.value.code == "state_unsafe"
    (d / "state.json.lock").unlink()
    (d / "state.json").mkdir()
    with pytest.raises(core.Refused):
        core.read_state()


def test_a_state_override_may_not_alias_other_hermes_files(db, env, monkeypatch):
    for target in (env / "state.db", env / "home" / "hermes-focus" / "settings.json", env / "home" / "config.yaml"):
        target.parent.mkdir(parents=True, exist_ok=True)
        if not target.exists():
            target.write_text("{}")
        before = target.read_bytes()
        monkeypatch.setenv("HERMES_FOCUS_STATE", str(target))
        with pytest.raises(core.Refused) as e:
            add()
        assert e.value.code == "state_unsafe" and target.read_bytes() == before


def test_two_processes_writing_with_the_same_rev_yield_one_winner(db, env):
    code = ("import sys; sys.path.insert(0, %r); import focus_core as c; "
            "rev=int(sys.argv[1]); "
            "\ntry:\n c.patch_item('alpha', {'status':'waiting','note':sys.argv[2],'rev':rev}); print('ok')\n"
            "except c.Refused as e:\n print(e.status)") % str(HERE.parent)
    first = add()["rev"]
    envv = dict(os.environ, HERMES_FOCUS_STATE=str(env / "focus" / "state.json"), HERMES_FOCUS_DB=str(env / "state.db"), HERMES_HOME=str(env / "home"))
    outs = []

    def run(name):
        r = subprocess.run([sys.executable, "-c", code, str(first), name], capture_output=True, text=True, env=envv, timeout=60)
        outs.append(r.stdout.strip())

    ts = [threading.Thread(target=run, args=(n,)) for n in ("A", "B")]
    [t.start() for t in ts]
    [t.join() for t in ts]
    assert sorted(outs) == ["409", "ok"]


# ================================================================== Sol review 2
# ------------------------------------------------------------------ F1: the default database stays inside the profile
def test_default_db_outside_the_home_is_refused_and_an_override_is_trusted(tmp_path, monkeypatch):
    home, other = tmp_path / "home", tmp_path / "sibling-profile"
    home.mkdir()
    other.mkdir()
    FakeDb(other / "state.db").session("theirs", title="Not mine")
    (home / "state.db").symlink_to(other / "state.db")  # the default location points at a sibling profile
    monkeypatch.setenv("HERMES_HOME", str(home))
    monkeypatch.delenv("HERMES_FOCUS_DB", raising=False)
    with pytest.raises(core.DbUnavailable) as e:
        core._connect()
    assert "outside" in str(e.value)
    assert core.lookup_sessions.__name__ and core._meta(["theirs"]) == ({}, False), "treated as unavailable, not as 'chat deleted'"
    monkeypatch.setenv("HERMES_FOCUS_DB", str(other / "state.db"))  # an explicitly trusted override still works
    assert core.lookup_sessions(["theirs"])["theirs"]["exists"] is True


def test_a_wal_database_gets_sqlite_sidecars_but_is_never_written(tmp_path, monkeypatch):
    """Documented behaviour (README): opening a WAL-mode database read-only still lets SQLite manage -wal/-shm files; the main
    file is untouched and ``immutable=1`` is not used."""
    p = tmp_path / "state.db"
    db = FakeDb(p)
    db.session("a", title="A")
    db.msg("a", "user", "hi", 100.0)
    con = sqlite3.connect(p)
    con.execute("PRAGMA journal_mode=WAL")
    con.commit()
    con.close()
    for sidecar in (tmp_path / "state.db-wal", tmp_path / "state.db-shm"):
        sidecar.unlink(missing_ok=True)
    monkeypatch.setenv("HERMES_FOCUS_DB", str(p))
    before = p.read_bytes()
    assert core.lookup_sessions(["a"])["a"]["exists"] is True
    assert p.read_bytes() == before, "the database file itself is never modified"
    assert "immutable" not in Path(core.__file__).read_text(), "immutable=1 is unsafe on a live database and is not used"


# ------------------------------------------------------------------ F2: a dismissal cannot be undone by an older Undo token
def test_undo_cannot_bring_back_a_dismissed_return_marker(db, clock):
    add()
    core.patch_item("alpha", {"status": "snoozed", "until": T0 + 1000})
    clock["now"] = T0 + 2000
    marker = core.read_state()["items"][0]["returned_at"]
    assert marker
    patched = core.patch_item("alpha", {"status": "now"})  # Now -> Now keeps the marker and returns an Undo token
    assert patched["item"]["returned_at"] == marker
    assert core.dismiss_return("alpha", {"returned_at": marker})["item"]["returned_at"] is None  # another client dismisses it
    with pytest.raises(core.Refused) as e:
        core.undo_item("alpha", {"op": patched["op"]})
    assert e.value.code == "changed_since"
    assert core.read_state()["items"][0]["returned_at"] is None, "the dismissed marker stayed dismissed"


# ------------------------------------------------------------------ F6: legacy tip-only cards
def _compressed(db):
    db.session("root1", title="Planning", started=S, end_reason="compression")
    db.msg("root1", "user", "first", S + 1)
    db.session("tip1", title=None, parent="root1", started=S + 10)
    db.msg("tip1", "user", "second", S + 11)
    db.msg("tip1", "assistant", "ok", S + 12)


def _seed_legacy(env, ids):
    now = T0
    items = {i: {"id": i, "status": "waiting", "note": "n", "until": None, "review": None, "returned_at": None, "added_at": now, "moved_at": now,
                 "summary": None, "prev": None, "op": "op-" + i, "inc": "inc-" + i, "summary_gen": 0} for i in ids}
    (env / "focus").mkdir(exist_ok=True)
    (env / "focus" / "state.json").write_text(json.dumps({"version": 1, "rev": 3, "items": items, "removed": {}}))


def test_a_tip_only_legacy_card_is_listed_with_its_title_and_can_be_edited_and_undone(db, env, clock):
    _compressed(db)
    _seed_legacy(env, ["tip1"])
    first = core.read_state()  # the very first GET, before any write
    (card,) = first["items"]
    assert card["id"] == "root1" and card["exists"] is True and card["title"] == "Planning", card
    out = core.patch_item("root1", {"note": "edited"})  # the displayed id must be usable
    assert out["item"]["id"] == "root1" and out["item"]["note"] == "edited"
    stored = json.loads((env / "focus" / "state.json").read_text())
    assert list(stored["items"]) == ["root1"] and stored["items"]["root1"]["id"] == "root1" and stored["items"]["root1"]["prev"]["id"] == "root1"
    undone = core.undo_item("root1", {"op": out["op"]})
    assert undone["item"]["id"] == "root1" and undone["item"]["note"] == "n"


def test_a_migrated_tombstone_restores_under_the_root_with_the_root_id(db, env, clock):
    _compressed(db)
    db.session("other", title="Other", started=S + 50)
    db.msg("other", "user", "x", S + 51)
    _seed_legacy(env, ["tip1"])
    st = json.loads((env / "focus" / "state.json").read_text())
    st["removed"]["tip1"] = {"item": st["items"].pop("tip1"), "removed_at": T0, "op": "tomb-op"}  # removed before the fix: keyed by the tip
    (env / "focus" / "state.json").write_text(json.dumps(st))
    add("other")  # an unrelated add migrates the tombstone key
    stored = json.loads((env / "focus" / "state.json").read_text())
    assert list(stored["removed"]) == ["root1"] and stored["removed"]["root1"]["item"]["id"] == "root1"
    back = core.restore_item("root1", {"op": "tomb-op"})
    assert back["item"]["id"] == "root1"
    assert json.loads((env / "focus" / "state.json").read_text())["items"]["root1"]["id"] == "root1"


# ------------------------------------------------------------------ F7: persisted values are bounded; a post-rename failure is "uncertain", not "failed"
@pytest.mark.parametrize("field,value", [("review", 10 ** 30), ("until", -5), ("returned_at", 10 ** 30), ("added_at", 1.5), ("summary_gen", 10 ** 30)])
def test_out_of_range_persisted_values_are_corrupt_not_an_overflow(db, env, field, value):
    _seed_legacy(env, ["alpha"])
    st = json.loads((env / "focus" / "state.json").read_text())
    st["items"]["alpha"]["status"] = "backlog"
    st["items"]["alpha"][field] = value
    (env / "focus" / "state.json").write_text(json.dumps(st))
    with pytest.raises(core.Refused) as e:
        core.read_state()
    assert e.value.code == "state_corrupt"
    assert json.loads((env / "focus" / "state.json").read_text())["items"]["alpha"][field] == value, "left untouched"


def test_status_specific_fields_and_nested_records_are_validated(db, env):
    _seed_legacy(env, ["alpha"])
    for mutate in (lambda i: i.update(status="waiting", until=T0), lambda i: i.update(status="snoozed", until=None),
                   lambda i: i.update(prev={"status": "now", "prev": {"status": "now"}}), lambda i: i.update(summary={"text": 7})):
        st = json.loads((env / "focus" / "state.json").read_text())
        mutate(st["items"]["alpha"])
        (env / "focus" / "state.json").write_text(json.dumps(st))
        with pytest.raises(core.Refused) as e:
            core.read_state()
        assert e.value.code == "state_corrupt"
        _seed_legacy(env, ["alpha"])


def test_a_directory_sync_failure_after_the_rename_is_reported_as_committed_unconfirmed(db, env, monkeypatch):
    add()
    real_fsync = os.fsync
    calls = {"n": 0}

    def flaky(fd):
        calls["n"] += 1
        if calls["n"] == 2:  # the first is the temp file, the second the parent directory
            raise OSError(5, "I/O error")
        return real_fsync(fd)

    monkeypatch.setattr(os, "fsync", flaky)
    with pytest.raises(core.Refused) as e:
        core.patch_item("alpha", {"status": "waiting", "note": "landed"})
    assert e.value.code == "committed_unconfirmed" and e.value.status == 500
    monkeypatch.setattr(os, "fsync", real_fsync)
    cur = core.read_state()["items"][0]
    assert cur["status"] == "waiting" and cur["note"] == "landed", "read-back shows the change IS stored"


# ------------------------------------------------------------------ S3 (review 3): housekeeping is not the requested write; dates must fit the zone
def _fail_dir_sync(monkeypatch, which):
    """Fail the Nth directory fsync (every write does a file fsync then a directory fsync, in that order)."""
    real = os.fsync
    seen = {"n": 0, "dirs": 0}

    def flaky(fd):
        seen["n"] += 1
        if stat_is_dir(fd):
            seen["dirs"] += 1
            if seen["dirs"] == which:
                raise OSError(5, "I/O error")
        return real(fd)

    monkeypatch.setattr(os, "fsync", flaky)
    return lambda: monkeypatch.setattr(os, "fsync", real)


def stat_is_dir(fd):
    import stat as _s

    return _s.S_ISDIR(os.fstat(fd).st_mode)


def test_a_failed_sync_of_the_migration_write_is_not_reported_as_the_requested_edit(db, env, clock, monkeypatch):
    """Sol's repro: a note edit on a tip-only legacy card first migrates the key (write 1), then applies the note (write 2).
    A directory-sync failure on write 1 used to answer ``committed_unconfirmed`` ("The change was saved") while the stored
    note was still the old one."""
    _compressed(db)
    _seed_legacy(env, ["tip1"])
    restore = _fail_dir_sync(monkeypatch, 1)
    out = core.patch_item("root1", {"note": "edited"})  # the requested write's own sync succeeds: the edit is confirmed
    restore()
    assert out["item"]["note"] == "edited"
    assert core.read_state()["items"][0]["note"] == "edited"


def test_a_failed_sync_of_the_requested_write_after_a_migration_is_still_reported(db, env, clock, monkeypatch):
    _compressed(db)
    _seed_legacy(env, ["tip1"])
    restore = _fail_dir_sync(monkeypatch, 2)  # write 1 (migration) is fine, write 2 (the edit) is not confirmed durable
    with pytest.raises(core.Refused) as e:
        core.patch_item("root1", {"note": "edited"})
    restore()
    assert e.value.code == "committed_unconfirmed"
    item = core.read_state()["items"][0]
    assert item["id"] == "root1" and item["note"] == "edited", "read-back shows the requested change IS stored under the root"


def test_a_failed_sync_of_an_expiry_write_is_not_reported_as_the_requested_edit(db, clock, monkeypatch):
    add(status="snoozed", until=T0 + 1000)
    clock["now"] = T0 + 5000  # the snooze ended: the next write first moves the card to Now (write 1), then edits it (write 2)
    restore = _fail_dir_sync(monkeypatch, 1)
    out = core.patch_item("alpha", {"status": "waiting", "note": "new"})
    restore()
    assert out["item"]["note"] == "new" and out["item"]["status"] == "waiting"
    assert core.read_state()["items"][0]["note"] == "new"


def test_over_http_a_migration_sync_failure_does_not_say_the_change_was_saved(client, env, db, clock, monkeypatch):
    _compressed(db)
    _seed_legacy(env, ["tip1"])
    restore = _fail_dir_sync(monkeypatch, 1)
    r = client.patch(f"{client.base}/desktop/items/root1", json={"note": "edited"})
    restore()
    assert r.status_code == 200 and r.json()["item"]["note"] == "edited", r.text
    assert client.get(f"{client.base}/desktop/state").json()["items"][0]["note"] == "edited"


@pytest.mark.parametrize("zone_name", ["Pacific/Auckland", "Pacific/Kiritimati", "America/Los_Angeles"])
def test_a_persisted_review_at_the_limit_is_not_an_overflow_in_any_zone(db, env, monkeypatch, zone_name):
    """A review equal to MAX_MS passed validation but could not be shown in a zone ahead of UTC: GET raised OverflowError
    (a generic 500). A persisted date the profile's zone cannot represent is a corrupt state file, reported as such and
    left untouched."""
    zone(monkeypatch, zone_name)
    _seed_legacy(env, ["alpha"])
    st = json.loads((env / "focus" / "state.json").read_text())
    st["items"]["alpha"].update(status="backlog", review=core.MAX_MS)
    (env / "focus" / "state.json").write_text(json.dumps(st))
    try:
        out = core.read_state()  # a zone behind UTC can show it
    except core.Refused as exc:
        assert exc.code == "state_corrupt"
    else:
        assert out["items"][0]["review_day"] == "9999-12-31"
    assert json.loads((env / "focus" / "state.json").read_text())["items"]["alpha"]["review"] == core.MAX_MS


def test_a_review_the_zone_cannot_represent_is_refused_on_input(db, monkeypatch):
    zone(monkeypatch, "Pacific/Auckland")
    for review in (core.MAX_MS, "9999-12-31", 253_402_214_400_000):
        try:
            out = add(status="backlog", review=review)
        except core.Refused as exc:
            assert exc.status == 400 and exc.extra["field"] == "review", exc
        else:  # accepted only if it can be read back
            assert core.read_state()["items"][0]["review_day"] == out["item"]["review_day"]
        if core.read_state()["items"]:
            core.delete_item("alpha")
