"""CLI end to end against a TEMP HERMES_HOME: ask -> simulated submit through the core -> status; send -> reveal."""
import json
import os
import subprocess
import sys
import time
from pathlib import Path

import pytest

from conftest import HERE, PLANTED, assert_value_absent, split_url

WRAPPER = str(HERE / "bin" / "secure-share")
CLI = str(HERE / "cli.py")


@pytest.fixture
def run(home):
    env = {**os.environ, "HERMES_HOME": str(home), "SECURE_SHARE_BASE_URL": "https://hermes.example.test",
           "SECURE_SHARE_PYTHON": sys.executable}
    outputs = []

    def _run(*args, wrapper=False, expect=None, timeout=60):
        cmd = [WRAPPER, *args] if wrapper else [sys.executable, CLI, *args]
        p = subprocess.run(cmd, capture_output=True, text=True, env=env, timeout=timeout, stdin=subprocess.DEVNULL)
        outputs.append(p.stdout + p.stderr)
        if expect is not None:
            assert p.returncode == expect, (args, p.returncode, p.stderr[-300:])
        return p

    _run.outputs = outputs
    return _run


def test_wrapper_help_works(run):
    p = run("--help", wrapper=True, expect=0)
    assert "ask" in p.stdout and "send" in p.stdout and "wait" in p.stdout
    p = run("ask", "--help", wrapper=True, expect=0)
    assert "--to" in p.stdout and "login:https://origin" in p.stdout


def test_ask_roundtrip_to_env(run, core, home):
    p = run("ask", "--label", "OpenAI API key", "--purpose", "for the digest bot", "--to", "env:MY_TEST_KEY", "--json",
            expect=0)
    out = json.loads(p.stdout)
    assert set(out) == {"id", "url", "expires_at", "dest_display"}
    assert out["dest_display"] == "Saved to Hermes as MY_TEST_KEY"
    item_id, token = split_url(out["url"])
    assert item_id == out["id"]
    assert json.loads(run("status", out["id"], "--json", expect=0).stdout)["state"] == "pending"
    assert run("status", out["id"], expect=0).stdout.splitlines()[0] == "pending"
    # The owner's side: simulated through the core API
    core.submit(item_id, token, value=PLANTED)
    st = json.loads(run("status", out["id"], "--json", expect=0).stdout)
    assert st["state"] == "received" and st["received_at"] and st["dest_display"] == out["dest_display"]
    assert run("wait", out["id"], "--timeout", "5", expect=0).stdout.strip() == "received"
    env_file = (home / ".env").read_text()
    assert PLANTED in env_file  # landed in the TEMP profile .env
    assert PLANTED not in "".join(run.outputs)
    assert_value_absent(home / "secure-share", PLANTED)


def test_ask_text_output_has_link_and_id(run):
    p = run("ask", "--label", "k", "--to", "env:MY_TEST_KEY", expect=0)
    assert "link: https://hermes.example.test/dashboard-plugins/secure-share/app/index.html#" in p.stdout
    assert "id: " in p.stdout


def test_wait_exit_codes(run, core):
    ask = json.loads(run("ask", "--label", "k", "--to", "env:MY_TEST_KEY", "--json", expect=0).stdout)
    t0 = time.time()
    p = run("wait", ask["id"], "--timeout", "1", expect=3)
    assert p.stdout.strip() == "timeout" and time.time() - t0 < 15
    i, t = split_url(ask["url"])
    core.decline(i, t)
    assert run("wait", ask["id"], "--timeout", "5", expect=2).stdout.strip() == "declined"
    ask2 = json.loads(run("ask", "--label", "k", "--to", "env:MY_TEST_KEY", "--json", expect=0).stdout)
    run("revoke", ask2["id"], expect=0)
    assert run("wait", ask2["id"], "--timeout", "5", expect=3).stdout.strip() == "revoked"
    p = run("status", "AAAAAAAAAAAA", expect=1)
    assert "no such item" in p.stderr


def test_ask_rejects_bad_destinations(run, tmp_path):
    for dest in ["env:lower", f"file:{tmp_path}/x", "file:/etc/x", "login:nonsense", "bogus"]:
        p = run("ask", "--label", "k", "--to", dest, expect=1)
        assert p.stderr.startswith("error:") and "Traceback" not in p.stderr


def test_send_generate_save_to_env_then_reveal_once(run, core, home):
    p = run("send", "--label", "Remote browser viewer password", "--note", "Use it at https://x", "--generate",
            "--length", "24", "--save-to", "env:VIEWER_PASSWORD", "--json", expect=0)
    out = json.loads(p.stdout)
    assert out["saved_to"] == "Saved to Hermes as VIEWER_PASSWORD"
    env_lines = [ln for ln in (home / ".env").read_text().splitlines() if ln.startswith("VIEWER_PASSWORD")]
    assert len(env_lines) == 1
    from hermes_cli.config import load_env

    generated = load_env()["VIEWER_PASSWORD"]
    assert len(generated) == 24
    assert generated not in p.stdout + p.stderr  # the generated value is never printed
    item_id, token = split_url(out["url"])
    assert core.reveal(item_id, token)["value"] == generated  # the owner gets the same value the service has
    with pytest.raises(core.ShareError) as exc:
        core.reveal(item_id, token)
    assert exc.value.code == "already_revealed"
    assert run("status", item_id, expect=0).stdout.splitlines()[0] == "revealed"
    assert run("wait", item_id, "--timeout", "3", expect=0).stdout.strip() == "revealed"
    assert not list((home / "secure-share" / "blobs").iterdir())
    assert generated not in "".join(run.outputs)
    assert_value_absent(home / "secure-share", generated)


def test_send_generate_save_to_file(run, core, home):
    target = home / "secrets" / "viewer.pass"
    out = json.loads(run("send", "--label", "p", "--generate", "--save-to", f"file:{target}", "--json", expect=0).stdout)
    val = target.read_text()
    assert len(val) == 24 and oct(target.stat().st_mode & 0o777) == "0o600"
    assert core.reveal(*split_url(out["url"]))["value"] == val
    p = run("send", "--label", "p", "--generate", "--save-to", f"file:{target}", expect=1)  # refuses to overwrite
    assert "already exists" in p.stderr
    assert not any(r["label"] == "p" and r["state"] == "pending" for r in core.list_items())


def test_send_from_file_delete_source(run, core, home, tmp_path):
    src = home / "viewer-password.txt"
    src.write_text(PLANTED + "\n")
    p = run("send", "--label", "Pass", "--from-file", str(src), "--delete-source", "--json", expect=0)
    assert json.loads(p.stdout)["source_deleted"] is True
    assert not src.exists()
    assert PLANTED not in p.stdout + p.stderr
    out = json.loads(p.stdout)
    assert core.reveal(*split_url(out["url"]))["value"] == PLANTED  # trailing newline stripped
    assert_value_absent(home, PLANTED)


def test_send_from_file_keeps_source_without_flag(run, home):
    src = home / "keep.txt"
    src.write_text("abc")
    run("send", "--label", "x", "--from-file", str(src), expect=0)
    assert src.read_text() == "abc"
    run("send", "--label", "x", "--from-file", str(home / "missing.txt"), expect=1)


def test_send_from_env(run, core, home):
    (home / ".env").write_text(f"SOME_TEST_TOKEN={PLANTED}\n")
    out = json.loads(run("send", "--label", "tok", "--from-env", "SOME_TEST_TOKEN", "--json", expect=0).stdout)
    assert core.reveal(*split_url(out["url"]))["value"] == PLANTED
    p = run("send", "--label", "tok", "--from-env", "NOT_THERE_AT_ALL", expect=1)
    assert "isn't set" in p.stderr
    assert PLANTED not in "".join(run.outputs)


def test_send_argument_combinations_are_checked(run, home):
    run("send", "--label", "x", expect=1)
    run("send", "--label", "x", "--generate", "--from-env", "ABC", expect=1)
    run("send", "--label", "x", "--from-env", "ABC", "--delete-source", expect=1)
    run("send", "--label", "x", "--from-env", "ABC", "--save-to", "env:XYZ", expect=1)
    run("send", "--label", "x", "--generate", "--ttl", "9d", expect=1)


def test_list_and_revoke_show_metadata_only(run, core, home):
    run("send", "--label", "Pass", "--from-env", "NOPE", expect=1)
    out = json.loads(run("ask", "--label", "A", "--to", "env:MY_TEST_KEY", "--json", expect=0).stdout)
    (home / "x.txt").write_text(PLANTED)
    sent = json.loads(run("send", "--label", "B", "--from-file", str(home / "x.txt"), "--json", expect=0).stdout)
    rows = json.loads(run("list", "--json", expect=0).stdout)
    assert {r["id"] for r in rows} == {out["id"], sent["id"]}
    assert all("token" not in json.dumps(r) and PLANTED not in json.dumps(r) for r in rows)
    assert "no items" not in run("list", expect=0).stdout
    run("revoke", sent["id"], expect=0)
    assert [r["id"] for r in json.loads(run("list", "--json", expect=0).stdout)] == [out["id"]]
    assert {r["state"] for r in json.loads(run("list", "--all", "--json", expect=0).stdout)} == {"pending", "revoked"}
    assert PLANTED not in "".join(run.outputs)
    assert_value_absent(home / "secure-share", PLANTED)


def test_ask_file_dest_and_login_dest_via_cli(run, core, home):
    out = json.loads(run("ask", "--label", "f", "--to", f"file:{home}/secrets/a.txt", "--json", expect=0).stdout)
    assert out["dest_display"] == "Saved to a private file on the server (a.txt)"
    assert str(home) not in out["dest_display"]
    out = json.loads(run("ask", "--label", "GitHub login", "--to", "login:https://github.com", "--ttl", "2h", "--json",
                         expect=0).stdout)
    assert out["dest_display"] == "Saved to Hermes's password vault for github.com"
    assert core.describe(*split_url(out["url"]))["kind"] == "login"
