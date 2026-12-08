"""Regression tests for the low-severity security findings L1, L2, L4, L5 and L7 (independent review, Dec 2026)."""
import os
import threading
import time
from pathlib import Path

import pytest

from conftest import HERE, split_url

JS = (HERE / "dashboard" / "app" / "app.js").read_text("utf-8")


# ---- L1: a slow submit can't be accepted twice ----------------------------------------------------------------

def test_l1_slow_submit_is_not_reopened_by_the_sweep(core, monkeypatch):
    """The first write outlives STORING_TIMEOUT. A second submit must be refused, so there is one write only."""
    monkeypatch.setattr(core, "STORING_TIMEOUT", 0.3)
    res = core.create_ask("Key", "env:MY_TEST_KEY")
    item_id, token = split_url(res["url"])
    writes, started, release = [], threading.Event(), threading.Event()

    def slow_write(spec, value):
        writes.append(value)
        started.set()
        release.wait(10)

    monkeypatch.setattr(core, "write_secret_to_dest", slow_write)
    first = threading.Thread(target=lambda: core.submit(item_id, token, value="first-value"))
    first.start()
    assert started.wait(5)
    time.sleep(0.5)  # now older than STORING_TIMEOUT
    with pytest.raises(core.ShareError) as exc:
        core.submit(item_id, token, value="second-value")
    assert exc.value.code == "not_pending"
    release.set()
    first.join(10)
    assert writes == ["first-value"]
    assert core.status(item_id)["state"] == "received"
    assert not list((core.state_dir() / "blobs").glob("*.writing")), "the write-lock file is cleaned up"


def test_l1_dead_writer_does_not_block_the_revert(core, monkeypatch):
    """A crashed submit leaves 'storing' and an unlocked .writing file: the next sweep puts the link back to pending."""
    monkeypatch.setattr(core, "STORING_TIMEOUT", 0.1)
    res = core.create_ask("Key", "env:MY_TEST_KEY")
    item_id, token = split_url(res["url"])
    with core._locked() as db:
        db["items"][item_id].update(state="storing", storing_ts=time.time() - 5, storing_nonce="x")
    (core.state_dir() / "blobs" / f"{item_id}.writing").write_bytes(b"")  # no flock held: its process is gone
    assert core.status(item_id)["state"] == "pending"
    assert not (core.state_dir() / "blobs" / f"{item_id}.writing").exists()


def test_l1_failed_write_releases_the_lock(core, monkeypatch):
    res = core.create_ask("Key", "env:MY_TEST_KEY")
    item_id, token = split_url(res["url"])

    def boom(spec, value):
        raise core.ShareError("store_failed", "nope")

    monkeypatch.setattr(core, "write_secret_to_dest", boom)
    with pytest.raises(core.ShareError):
        core.submit(item_id, token, value="v")
    assert core.status(item_id)["state"] == "pending"
    assert not list((core.state_dir() / "blobs").glob("*.writing"))


# ---- L4: plain http on a remote host is flagged ---------------------------------------------------------------

@pytest.mark.parametrize("base,warns", [("http://hermes.example.test", True), ("https://hermes.example.test", False),
                                        ("http://127.0.0.1:9119", False), ("http://localhost:9119", False)])
def test_l4_warns_only_for_plain_http_on_a_remote_host(core, monkeypatch, base, warns):
    monkeypatch.setenv("SECURE_SHARE_BASE_URL", base)
    assert bool(core.insecure_base_url_warning()) is warns


def test_l4_cli_warns_on_stderr_and_keeps_json_clean(home, monkeypatch):
    import json
    import subprocess
    import sys

    env = dict(os.environ, SECURE_SHARE_BASE_URL="http://hermes.example.test")
    cli = str(HERE / "cli.py")
    p = subprocess.run([sys.executable, cli, "ask", "--label", "Key", "--to", "env:MY_TEST_KEY", "--json"],
                       env=env, capture_output=True, text=True, timeout=60)
    assert p.returncode == 0, p.stderr
    assert "plain http" in p.stderr
    assert json.loads(p.stdout)["url"].startswith("http://hermes.example.test/")


def test_l4_page_refuses_plain_http_on_a_remote_host():
    assert 'location.protocol === "http:"' in JS and "isPlainHttpRemote()" in JS
    start = JS.index("function start()")
    assert JS.index("isPlainHttpRemote()", start) < JS.index("readHash()", start), "the check runs before the link is read"


# ---- L2 / L5: the page --------------------------------------------------------------------------------------------

def test_l2_link_is_dropped_from_the_address_bar_when_read():
    body = JS[JS.index("function readHash()"):JS.index("function isPlainHttpRemote()")]
    assert "dropFragment();" in body
    assert 'replaceState(null, "", location.pathname + location.search + "#"' not in JS, "never writes the link back"


def test_l2_retry_does_not_need_the_address_bar():
    assert "!linkId && !readHash()" in JS


def test_l5_secret_fields_do_not_trigger_password_save():
    assert 'autocomplete: "one-time-code"' in JS
    assert 'type: "password", autocomplete: "off"' not in JS


# ---- L7: quarantined ciphertext is swept ----------------------------------------------------------------------------

def test_l7_old_quarantined_blobs_are_deleted_new_ones_kept(core):
    d = core.state_dir()
    old = d / "blobs.corrupt-20200101T000000"
    new_stamp = time.strftime("%Y%m%dT%H%M%S", time.gmtime(time.time() - 3600))
    new = d / f"blobs.corrupt-{new_stamp}"
    for q in (old, new):
        q.mkdir()
        (q / "abcdefghijkl.enc").write_bytes(b"ciphertext")
    meta = d / "items.json.corrupt-20200101T000000"
    meta.write_text("{}")
    core.sweep()
    assert not old.exists()
    assert (new / "abcdefghijkl.enc").exists()
    assert meta.exists(), "metadata holds only hashes and is kept"


def test_l7_odd_names_and_symlinks_are_left_alone(core, tmp_path):
    d = core.state_dir()
    outside = tmp_path / "outside"
    outside.mkdir()
    (outside / "keep.enc").write_bytes(b"x")
    (d / "blobs.corrupt-20200101T000001").symlink_to(outside)
    (d / "blobs.corrupt-notadate").mkdir()
    core.sweep()
    assert (outside / "keep.enc").exists()
    assert (d / "blobs.corrupt-notadate").exists()
