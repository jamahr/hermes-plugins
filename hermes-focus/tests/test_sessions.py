"""Lineage resolution, last-activity meaning, and the picker's session filter, on a synthetic state.db."""
import json

import focus_core as core
from conftest import T0

S = T0 / 1000  # seconds


def chain(db):
    """root --compression--> mid --compression--> tip, plus a delegated child and a fork hanging off the root."""
    db.session("root", title="Original title", end_reason="compression", started=S - 5000)
    db.session("mid", title=None, parent="root", end_reason="compression", started=S - 3000)
    db.session("tip", title=None, parent="mid", started=S - 1000)
    db.msg("root", "user", "first question", S - 4900)
    db.msg("root", "assistant", "first answer", S - 4800)
    db.msg("mid", "user", "second question", S - 2900)
    db.msg("mid", "user", "[summary of earlier turns]", S - 2999, summary=1)
    db.msg("tip", "user", "third question", S - 900)
    db.msg("tip", "assistant", "third answer", S - 800)
    db.msg("tip", "assistant", "synthetic compaction note", S - 1, summary=1)  # must not count as activity
    db.session("kid", source="desktop", title="Subagent: dig", parent="root", end_reason="agent_close",
               mc=json.dumps({"_delegate_from": "root"}), started=S - 700)
    db.msg("kid", "user", "delegated work", S - 10)  # newer than the tip, still not part of the lineage
    db.session("fork", source="desktop", title="A branch", parent="mid", mc=json.dumps({"_branched_from": "mid"}), started=S - 600)
    db.msg("fork", "user", "branch question", S - 500)


def test_lineage_walks_compression_chain(db):
    chain(db)
    meta = core.lookup_sessions(["root"])["root"]
    assert meta["lineage"] == ["root", "mid", "tip"]
    assert meta["last_activity"] == int((S - 800) * 1000), "newest real user/assistant message of the whole lineage"
    assert meta["msg_count"] == 5  # 2 + 1 + 2, summaries excluded
    assert meta["title"] == "Original title", "untitled tip inherits the nearest titled segment"
    assert meta["exists"]


def test_lineage_title_prefers_tip(db):
    chain(db)
    import sqlite3
    con = sqlite3.connect(db.path)
    con.execute("UPDATE sessions SET title='Renamed' WHERE id='tip'")
    con.commit()
    con.close()
    assert core.lookup_sessions(["root"])["root"]["title"] == "Renamed"


def test_delegate_and_fork_are_not_the_lineage(db):
    chain(db)
    assert "kid" not in core.lookup_sessions(["root"])["root"]["lineage"]
    assert "fork" not in core.lookup_sessions(["root"])["root"]["lineage"]
    assert core.lookup_sessions(["fork"])["fork"]["last_activity"] == int((S - 500) * 1000)


def test_non_compression_parent_is_not_a_continuation(db):
    db.session("p", end_reason="session_reset", started=S - 100)
    db.session("c", parent="p", started=S - 50)
    db.msg("p", "user", "x", S - 90)
    db.msg("c", "user", "y", S - 40)
    assert core.lookup_sessions(["p"])["p"]["lineage"] == ["p"]


def test_unknown_id_does_not_exist(db):
    assert core.lookup_sessions(["ghost"])["ghost"] == {"exists": False}


def test_no_messages_falls_back_to_started_at(db):
    db.session("blank", started=S - 123)
    m = core.lookup_sessions(["blank"])["blank"]
    assert m["last_activity"] == int((S - 123) * 1000) and m["msg_count"] == 0


def test_tool_messages_and_state_moves_do_not_change_activity(db):
    db.session("w", started=S - 500)
    db.msg("w", "user", "q", S - 400)
    db.msg("w", "tool", "big tool output", S - 5)
    before = core.lookup_sessions(["w"])["w"]["last_activity"]
    assert before == int((S - 400) * 1000)
    core.add_item({"id": "w"})
    core.patch_item("w", {"status": "waiting", "note": "x"})
    assert core.read_state()["items"][0]["last_activity"] == before


def test_picker_filter_and_exclusions(db):
    chain(db)
    db.session("cronrun", source="cron", title="Nightly job", started=S - 100)
    db.msg("cronrun", "user", "run", S - 90)
    db.session("kb", source="kanban", title="Worker", started=S - 100)
    db.msg("kb", "user", "run", S - 90)
    db.session("tl", source="tool", title="tool run", started=S - 100)
    db.msg("tl", "user", "run", S - 90)
    db.session("msg", source="photon", title="iMessage thread", started=S - 100)
    db.msg("msg", "user", "run", S - 90)
    db.session("bot", source="desktop", title="Bot Chat", started=S - 100)
    db.msg("bot", "user", "hi", S - 90)
    db.session("hid", source="desktop", title="Hidden", hidden=1, started=S - 100)
    db.msg("hid", "user", "hi", S - 90)
    db.session("arch", source="desktop", title="Archived", archived=1, started=S - 100)
    db.msg("arch", "user", "hi", S - 90)
    db.session("empty", source="desktop", title="Never used", started=S - 100)
    out = core.list_sessions("", 100, {"alpha": "waiting"})
    ids = [s["id"] for s in out["sessions"]]
    assert set(ids) == {"alpha", "bravo", "charlie", "delta", "echo", "root", "fork"}
    for gone in ("cronrun", "kb", "tl", "msg", "bot", "hid", "arch", "empty", "mid", "tip", "kid"):
        assert gone not in ids
    assert ids.count("root") == 1, "a compressed chat appears once, as its root"
    by = {s["id"]: s for s in out["sessions"]}
    assert by["alpha"]["in_focus"] and by["alpha"]["status"] == "waiting" and not by["bravo"]["in_focus"]
    assert out["excluded"]["source cron"] == 1 and out["excluded"]["bot chat"] == 1
    assert [s["last_activity"] for s in out["sessions"]] == sorted((s["last_activity"] for s in out["sessions"]), reverse=True)


def test_picker_search_and_limit(db):
    out = core.list_sessions("CHAR", 10)
    assert [s["id"] for s in out["sessions"]] == ["charlie"]
    assert len(core.list_sessions("", 2)["sessions"]) == 2


def test_picker_uses_lineage_activity_for_order(db):
    chain(db)
    ids = [s["id"] for s in core.list_sessions("", 100)["sessions"]]
    # root's lineage activity (S-800) is newer than every ordinary chat (S-10000 and earlier)
    assert ids[0] in ("root", "fork") and ids.index("root") < ids.index("echo")
