"""State transitions, validation per destination, snooze expiry, Undo, rev and duplicate conflicts."""
import json

import pytest

import focus_core as core
from conftest import T0

H = 3_600_000
D = 24 * H


def sod(ms):
    """Start of the (UTC, in these tests) day that ``ms`` falls on: how a review day is stored."""
    return core.start_of_day_ms(core.day_of(ms))


def add(id_="alpha", **kw):
    return core.add_item({"id": id_, **kw})["item"]


# ------------------------------------------------------------------ add / destinations
def test_add_defaults_to_now(db):
    it = add()
    assert it["status"] == "now" and it["note"] is None and it["until"] is None and it["review"] is None
    assert it["added_at"] == T0 and it["exists"] and it["title"] == "Chat alpha"


def test_add_unknown_session_404(db):
    with pytest.raises(core.Refused) as e:
        core.add_item({"id": "nope"})
    assert e.value.status == 404 and e.value.code == "no_session"


def test_waiting_requires_note(db):
    for body in ({"status": "waiting"}, {"status": "waiting", "note": "   "}):
        with pytest.raises(core.Refused) as e:
            core.add_item({"id": "alpha", **body})
        assert e.value.status == 400 and e.value.extra["field"] == "note"
    assert add(status="waiting", note="  Sam's   budget ")["note"] == "Sam's budget"


def test_waiting_note_length(db):
    with pytest.raises(core.Refused) as e:
        core.add_item({"id": "alpha", "status": "waiting", "note": "x" * 91})
    assert e.value.extra["field"] == "note"


def test_snoozed_requires_future_time(db):
    for until, field in ((None, "until"), (T0, "until"), (T0 - 1, "until"), ("tomorrow", "until")):
        body = {"id": "alpha", "status": "snoozed"}
        if until is not None:
            body["until"] = until
        with pytest.raises(core.Refused) as e:
            core.add_item(body)
        assert e.value.status == 400 and e.value.extra["field"] == field
    it = add(status="snoozed", until=T0 + H)
    assert it["until"] == T0 + H


def test_backlog_needs_note_or_review(db):
    with pytest.raises(core.Refused) as e:
        core.add_item({"id": "alpha", "status": "backlog"})
    assert e.value.extra["field"] == "note"
    assert add("alpha", status="backlog", note="After the plan")["review"] is None
    assert add("bravo", status="backlog", review=T0 + 3 * D)["note"] is None
    both = add("charlie", status="backlog", note="n", review=T0 + D)
    assert both["note"] == "n" and both["review"] == sod(T0 + D)


def test_backlog_review_in_past_refused(db):
    with pytest.raises(core.Refused) as e:
        core.add_item({"id": "alpha", "status": "backlog", "review": T0 - 3 * D})
    assert e.value.extra["field"] == "review"
    assert add(status="backlog", review=T0 - H)["review"] == sod(T0 - H)  # earlier today is fine


def test_invalid_status(db):
    with pytest.raises(core.Refused) as e:
        core.add_item({"id": "alpha", "status": "done"})
    assert e.value.extra["field"] == "status"


def test_now_clears_everything(db):
    add(status="waiting", note="x")
    it = core.patch_item("alpha", {"status": "now"})["item"]
    assert it["status"] == "now" and it["note"] is None and it["until"] is None and it["review"] is None
    for field, val in (("note", "ignored"), ("until", T0 + H)):  # a field that does not apply is refused, not ignored
        with pytest.raises(core.Refused) as e:
            core.patch_item("alpha", {"status": "now", field: val})
        assert e.value.extra["field"] == field


def test_move_between_destinations_clears_old_fields(db):
    add(status="waiting", note="Sam")
    it = core.patch_item("alpha", {"status": "snoozed", "until": T0 + H})["item"]
    assert it["note"] is None and it["until"] == T0 + H
    it = core.patch_item("alpha", {"status": "backlog", "note": "later"})["item"]
    assert it["until"] is None and it["note"] == "later"
    it = core.patch_item("alpha", {"status": "waiting", "note": "Jo"})["item"]
    assert it["status"] == "waiting" and it["review"] is None


def test_move_without_required_field_refused_and_unchanged(db):
    add(status="waiting", note="Sam")
    with pytest.raises(core.Refused):
        core.patch_item("alpha", {"status": "snoozed"})
    with pytest.raises(core.Refused):
        core.patch_item("alpha", {"status": "backlog"})  # does not inherit Sam as a backlog note
    assert core.read_state()["items"][0]["status"] == "waiting"


def test_edit_in_place_keeps_other_fields(db):
    add(status="backlog", note="n", review=T0 + 2 * D)
    it = core.patch_item("alpha", {"note": "new"})["item"]
    assert it["note"] == "new" and it["review"] == sod(T0 + 2 * D)
    it = core.patch_item("alpha", {"review": None})["item"]  # note still there, so valid
    assert it["review"] is None
    with pytest.raises(core.Refused):
        core.patch_item("alpha", {"note": None})  # neither note nor review left


def test_patch_unknown_404(db):
    with pytest.raises(core.Refused) as e:
        core.patch_item("alpha", {"status": "now"})
    assert e.value.status == 404


# ------------------------------------------------------------------ rev and duplicates
def test_rev_conflict_409(db):
    r = core.add_item({"id": "alpha"})
    rev = r["rev"]
    core.add_item({"id": "bravo", "rev": rev})  # fine, bumps rev
    with pytest.raises(core.Refused) as e:
        core.patch_item("alpha", {"status": "waiting", "note": "x", "rev": rev})  # stale
    assert e.value.status == 409 and e.value.code == "conflict"
    assert core.read_state()["items"][0]["status"] in ("now",)


def test_rev_bumps_once_per_write_and_missing_rev_is_allowed(db):
    r0 = core.read_state()["rev"]
    r1 = core.add_item({"id": "alpha"})["rev"]
    assert r1 == r0 + 1
    r2 = core.patch_item("alpha", {"status": "waiting", "note": "x"})["rev"]
    assert r2 == r1 + 1


def test_duplicate_add_409_returns_current_item(db):
    add(status="waiting", note="Sam")
    with pytest.raises(core.Refused) as e:
        core.add_item({"id": "alpha"})
    assert e.value.status == 409 and e.value.code == "exists"
    assert e.value.extra["item"]["status"] == "waiting" and e.value.extra["item"]["note"] == "Sam"


# ------------------------------------------------------------------ snooze expiry
def test_snooze_expiry_on_read_exactly_once(db, clock):
    add(status="snoozed", until=T0 + H)
    st = core.read_state()
    assert st["items"][0]["status"] == "snoozed"
    clock["now"] = T0 + H + 5
    st = core.read_state()
    it = st["items"][0]
    assert it["status"] == "now" and it["returned_at"] == T0 + H and it["until"] is None
    rev = st["rev"]
    clock["now"] += 10 * H
    again = core.read_state()
    assert again["rev"] == rev, "second read must not persist anything"
    assert again["items"][0]["returned_at"] == T0 + H, "marker keeps the original return time"


def test_expiry_is_persisted_in_file(db, clock, env):
    add(status="snoozed", until=T0 + 1000)
    clock["now"] = T0 + 2000
    core.read_state()
    saved = json.loads((env / "focus" / "state.json").read_text())
    assert saved["items"]["alpha"]["status"] == "now" and saved["items"]["alpha"]["returned_at"] == T0 + 1000


def test_expiry_boundary_is_inclusive(db, clock):
    add(status="snoozed", until=T0 + 1000)
    clock["now"] = T0 + 1000
    assert core.read_state()["items"][0]["status"] == "now"


def test_dismiss_return_clears_marker(db, clock):
    add(status="snoozed", until=T0 + 1000)
    clock["now"] = T0 + 2000
    assert core.read_state()["items"][0]["returned_at"] == T0 + 1000
    it = core.dismiss_return("alpha", {"returned_at": T0 + 1000})["item"]
    assert it["returned_at"] is None and it["status"] == "now"


def test_moving_returned_item_clears_marker(db, clock):
    add(status="snoozed", until=T0 + 1000)
    clock["now"] = T0 + 2000
    core.read_state()
    it = core.patch_item("alpha", {"status": "waiting", "note": "x"})["item"]
    assert it["returned_at"] is None


# ------------------------------------------------------------------ Undo of moves and Mark done
def test_undo_of_move_restores_status_and_note(db):
    add(status="waiting", note="Sam")
    op = core.patch_item("alpha", {"status": "backlog", "note": "later"})["op"]
    undone = core.undo_item("alpha", {"op": op})
    it = undone["item"]
    assert it["status"] == "waiting" and it["note"] == "Sam" and not it["can_undo"]
    with pytest.raises(core.Refused) as e:
        core.undo_item("alpha", {"op": op})  # that change is already undone: the item's latest op moved on
    assert e.value.status == 409


def test_undo_when_prev_snooze_has_expired_goes_to_now(db, clock):
    add(status="snoozed", until=T0 + H)
    op = core.patch_item("alpha", {"status": "waiting", "note": "x"})["op"]
    clock["now"] = T0 + 2 * H
    it = core.undo_item("alpha", {"op": op})["item"]
    assert it["status"] == "now" and it["returned_at"] == T0 + H


def test_mark_done_then_restore_keeps_status_and_note(db):
    add(status="waiting", note="Sam")
    out = core.delete_item("alpha")
    assert out["removed"]["note"] == "Sam"
    assert core.read_state()["items"] == []
    it = core.restore_item("alpha", {"op": out["op"]})["item"]
    assert it["status"] == "waiting" and it["note"] == "Sam"


def test_restore_when_timer_would_have_fired(db, clock):
    add(status="snoozed", until=T0 + H)
    op = core.delete_item("alpha")["op"]
    clock["now"] = T0 + 3 * H
    it = core.restore_item("alpha", {"op": op})["item"]
    assert it["status"] == "now" and it["returned_at"] == T0 + H and it["until"] is None


def test_restore_unknown_and_double_restore(db):
    with pytest.raises(core.Refused) as e:
        core.restore_item("alpha", {"op": "nothing"})
    assert e.value.status == 404
    add()
    op = core.delete_item("alpha")["op"]
    core.restore_item("alpha", {"op": op})
    with pytest.raises(core.Refused) as e:
        core.restore_item("alpha", {"op": op})
    assert e.value.status == 409


def test_delete_unknown_404(db):
    with pytest.raises(core.Refused) as e:
        core.delete_item("alpha")
    assert e.value.status == 404


def test_readd_after_done_drops_tombstone(db):
    add()
    op = core.delete_item("alpha")["op"]
    add()
    with pytest.raises(core.Refused):
        core.restore_item("alpha", {"op": op})


# ------------------------------------------------------------------ file handling
def test_state_file_is_atomic_json_and_survives_reload(db, env):
    add(status="waiting", note="Sam")
    p = env / "focus" / "state.json"
    assert json.loads(p.read_text())["items"]["alpha"]["note"] == "Sam"
    assert not [f for f in p.parent.iterdir() if f.suffix == ".tmp"]
    assert core.read_state()["items"][0]["note"] == "Sam"


def test_corrupt_state_is_not_overwritten(db, env):
    p = env / "focus" / "state.json"
    p.parent.mkdir(parents=True)
    p.write_text("{not json")
    with pytest.raises(core.Refused) as e:
        core.add_item({"id": "alpha"})
    assert e.value.status == 500 and p.read_text() == "{not json"


def test_blank_existing_state_file_is_refused_not_treated_as_new(db, env):
    p = env / "focus" / "state.json"
    p.parent.mkdir(parents=True)
    p.write_text("")
    with pytest.raises(core.Refused) as e:
        core.read_state()
    assert e.value.code == "state_corrupt" and p.read_text() == ""


def test_missing_session_still_listed_with_exists_false(db, env):
    add()
    import sqlite3
    con = sqlite3.connect(env / "state.db")
    con.execute("DELETE FROM sessions WHERE id='alpha'")
    con.commit()
    con.close()
    it = core.read_state()["items"][0]
    assert it["exists"] is False and it["title"] == "Chat no longer exists"


def test_plain_read_creates_nothing_on_disk(db, env):
    core.read_state()
    core.list_sessions("", 5)
    assert not (env / "focus").exists(), "a read must not create the state dir or lock file"
