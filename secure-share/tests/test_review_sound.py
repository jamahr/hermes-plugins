"""Checks the reviewer ran that PASSED on the reviewed code (what is sound), moved into the plugin's suite. Temp
HERMES_HOME only. Adapted for decision 3 (new allowed file roots): the two file: tests that used
``{proj}/<dir>/token`` now use ``{proj}/<dir>/secrets/token``; assertions are unchanged."""
import os
import shutil
import subprocess
import sys
import threading
from pathlib import Path

import pytest

from conftest import PLANTED, PLUGIN, split_url

PY = sys.executable


def _race(n, fn):
    results, barrier = [], threading.Barrier(n)

    def run():
        barrier.wait()
        try:
            results.append(("ok", fn()))
        except Exception as exc:  # noqa: BLE001
            results.append(("err", getattr(exc, "code", type(exc).__name__)))

    ths = [threading.Thread(target=run) for _ in range(n)]
    for t in ths:
        t.start()
    for t in ths:
        t.join(30)
    return results


def test_reveal_racing_reveal_threads_exactly_once(core):
    item_id, token = split_url(core.create_send("x", PLANTED)["url"])
    res = _race(12, lambda: core.reveal(item_id, token))
    oks = [r for r in res if r[0] == "ok"]
    assert len(oks) == 1 and oks[0][1]["value"] == PLANTED
    assert {r[1] for r in res if r[0] == "err"} == {"already_revealed"}
    assert not (core.state_dir() / "blobs" / f"{item_id}.enc").exists()


def test_reveal_racing_reveal_across_processes_exactly_once(core, home):
    item_id, token = split_url(core.create_send("x", PLANTED)["url"])
    script = (
        "import importlib.util,sys;"
        f"s=importlib.util.spec_from_file_location('c',{str(PLUGIN / 'secure_share_core.py')!r});"
        "m=importlib.util.module_from_spec(s);sys.modules['c']=m;s.loader.exec_module(m);"
        "import time;time.sleep(float(sys.argv[3]))\n"
        "try:\n m.reveal(sys.argv[1],sys.argv[2]);print('OK')\nexcept m.ShareError as e:\n print(e.code)")
    env = dict(os.environ, HERMES_HOME=str(home))
    procs = [subprocess.Popen([PY, "-c", script, item_id, token, "2.0"], env=env, stdout=subprocess.PIPE, text=True)
             for _ in range(4)]
    outs = [p.communicate(timeout=90)[0].strip() for p in procs]
    assert sorted(outs) == ["OK", "already_revealed", "already_revealed", "already_revealed"], outs


def test_submit_racing_submit_one_write(core):
    proj = Path(core.EXTRA_FILE_ROOTS[0])
    (proj / "a").mkdir()
    item_id, token = split_url(core.create_ask("x", f"file:{proj}/a/secrets/token")["url"])
    res = _race(10, lambda: core.submit(item_id, token, value=PLANTED))
    assert sum(r[0] == "ok" for r in res) == 1
    assert (proj / "a" / "secrets" / "token").read_text() == PLANTED
    assert (os.stat(proj / "a" / "secrets" / "token").st_mode & 0o777) == 0o600


def test_concurrent_bad_tokens_revoke_at_five_and_kill_the_good_token(core):
    item_id, token = split_url(core.create_send("x", PLANTED)["url"])
    res = _race(15, lambda: core.describe(item_id, "wrong-" + "x" * 40))
    assert all(r == ("err", "invalid") for r in res)
    assert core.status(item_id)["state"] == "revoked"
    with pytest.raises(core.ShareError) as exc:
        core.reveal(item_id, token)
    assert exc.value.code == "not_pending"
    assert not (core.state_dir() / "blobs" / f"{item_id}.enc").exists()


def test_expiry_deletes_blob_and_blocks_reveal(core, monkeypatch):
    item_id, token = split_url(core.create_send("x", PLANTED, ttl="1h")["url"])
    real = core._now
    monkeypatch.setattr(core, "_now", lambda: real() + 3601)
    with pytest.raises(core.ShareError):
        core.reveal(item_id, token)
    assert core.status(item_id)["state"] == "expired"
    assert not (core.state_dir() / "blobs" / f"{item_id}.enc").exists()


@pytest.mark.parametrize("path", ["{p}/../../etc/x", "{p}/a/../b", "relative/x", "{p}"])
def test_file_dest_lexical_rules(core, path):
    p = core.EXTRA_FILE_ROOTS[0]
    with pytest.raises(core.ShareError):
        core.parse_dest("file:" + path.format(p=p))


def test_file_dest_symlink_component_refused_at_submit(core, tmp_path):
    proj = Path(core.EXTRA_FILE_ROOTS[0])
    (proj / "d").mkdir()
    item_id, token = split_url(core.create_ask("x", f"file:{proj}/d/secrets/token")["url"])
    shutil.rmtree(proj / "d" / "secrets")  # (ask made it) swapped for a symlink between ask and submit
    os.symlink(tmp_path, proj / "d" / "secrets")
    with pytest.raises(core.ShareError):
        core.submit(item_id, token, value=PLANTED)
    assert core.status(item_id)["state"] == "pending"


def test_env_quotes_and_hash_round_trip_without_injection(core, home, monkeypatch):
    monkeypatch.delenv("SS_SOUND_KEY", raising=False)
    value = 'a"b\'c #d \\e =X OTHER_KEY=pwn'
    item_id, token = split_url(core.create_ask("x", "env:SS_SOUND_KEY")["url"])
    core.submit(item_id, token, value=value)
    from hermes_cli.config import load_env

    env = load_env()
    assert env["SS_SOUND_KEY"] == value and "OTHER_KEY" not in env
    assert len([l for l in (home / ".env").read_text().splitlines() if l.strip()]) == 1


def test_state_file_modes(core):
    core.create_send("x", PLANTED)
    d = core.state_dir()
    assert (d.stat().st_mode & 0o777) == 0o700
    assert ((d / "blobs").stat().st_mode & 0o777) == 0o700
    for name in ("key", "items.json", "audit.jsonl"):
        assert ((d / name).stat().st_mode & 0o777) == 0o600, name
    for blob in (d / "blobs").iterdir():
        assert (blob.stat().st_mode & 0o777) == 0o600


def test_dashboard_refuses_cross_site_and_same_site_cookie_posts():
    from starlette.requests import Request
    from hermes_cli.dashboard_auth import middleware as mw
    from hermes_cli.dashboard_auth.cookies import _common_attrs

    for site in ("cross-site", "same-site"):
        req = Request({"type": "http", "method": "POST", "path": "/api/plugins/secure-share/reveal",
                       "headers": [(b"sec-fetch-site", site.encode())], "query_string": b""})
        r = mw._cookie_write_refusal(req, own_origin=False, other_page=mw._browser_says_other_page(req),
                                     has_cookies=True)
        assert r is not None and r.status_code == 403
    attrs = _common_attrs(use_https=True, prefix="")
    assert attrs["samesite"] == "lax" and attrs["httponly"] and attrs["secure"]
    assert not mw._path_is_public("/api/plugins/secure-share/reveal")
    assert mw._path_is_public("/dashboard-plugins/secure-share/app/index.html")
