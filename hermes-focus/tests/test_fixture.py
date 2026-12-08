"""The synthetic state.db used by the browser E2E: it must look like real data to the plugin, and only to the plugin."""
import re
import sqlite3
import time

import pytest

import fixture_sessions as fx
import focus_core as core


@pytest.fixture
def fxdb(env):
    return fx.build(env / "state.db")


def test_builds_ten_interactive_chats_and_the_excluded_rows(fxdb):
    con = sqlite3.connect(fxdb)
    assert con.execute("SELECT COUNT(*) FROM sessions").fetchone()[0] == fx.TOTAL_SESSION_ROWS
    assert len(fx.interactive_ids()) == 10
    con.close()


def test_refuses_to_overwrite(fxdb):
    with pytest.raises(FileExistsError):
        fx.build(fxdb)


def test_picker_lists_the_ten_chats_newest_first_and_excludes_the_rest(fxdb):
    out = core.list_sessions("", 40)
    ids = [s["id"] for s in out["sessions"]]
    assert ids == fx.interactive_ids()
    for gone in (fx.CRON_ID, fx.HIDDEN_ID, fx.BOT_ID, fx.LISBON_MID, fx.LISBON_TIP):
        assert gone not in ids
    assert sum(out["excluded"].values()) >= 3


def test_compression_lineage_counts_as_one_chat_with_the_whole_chains_activity(fxdb):
    meta = core.lookup_sessions([fx.LISBON_ROOT])[fx.LISBON_ROOT]
    assert meta["lineage"] == [fx.LISBON_ROOT, fx.LISBON_MID, fx.LISBON_TIP]
    assert meta["msg_count"] == 6 and meta["title"] == "Trip planning: Lisbon"
    hours_ago = (time.time() * 1000 - meta["last_activity"]) / 3_600_000
    assert 1.9 < hours_ago < 2.1  # the tip's newest message, not the root's


def test_a_deleted_chat_reports_that_it_no_longer_exists(fxdb):
    assert core.lookup_sessions([fx.DELETED_ID])[fx.DELETED_ID] == {"exists": False}
    core.add_item({"id": "fx_photos"})
    fx.delete_session(fxdb, "fx_photos")
    item = next(i for i in core.read_state()["items"] if i["id"] == "fx_photos")
    assert item["exists"] is False


def test_nothing_in_the_fixture_looks_like_a_real_install(fxdb):
    con = sqlite3.connect(fxdb)
    text = " ".join(r[0] or "" for r in con.execute("SELECT title FROM sessions UNION ALL SELECT content FROM messages")).lower()
    assert not re.search(r"(^|\s)/[a-z]", text), "a path-like string"  # no home or install paths
    for needle in ("http", "@", "password", "token"):
        assert needle not in text
