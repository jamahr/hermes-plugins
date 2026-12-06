"""Fix round 1: behaviour added on top of the independent review's cases (tests/test_review.py)."""
import fcntl
import importlib.util
import io
import json
import os
import stat
import sys
import threading
import time
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path

import pytest

from conftest import HERE, PLANTED, assert_value_absent, split_url


def ask(core, dest, **kw):
    return split_url(core.create_ask("Label", dest, **kw)["url"])


def env_text(home):
    p = home / ".env"
    return p.read_text() if p.exists() else ""


# ---- env: values ---------------------------------------------------------------------------------------------------


@pytest.mark.parametrize("value", ["a\nb", "a\rb", "a\x00b", "pässwört", "日本語-key"])
def test_env_value_rejected_with_the_page_message_item_stays_pending(core, home, value):
    (home / ".env").write_text("SS_KEEP=untouched\n")
    item_id, token = ask(core, "env:SS_NEW_KEY")
    with pytest.raises(core.ShareError) as exc:
        core.submit(item_id, token, value=value)
    assert exc.value.code == "bad_input"
    assert exc.value.message == ("This value has a line break or special characters, so Hermes can't save it as a "
                                 "setting. Ask Hermes for a file link instead.")
    assert core.status(item_id)["state"] == "pending"
    assert env_text(home) == "SS_KEEP=untouched\n"
    core.submit(item_id, token, value="plain-ascii-value")  # the same link still works afterwards
    assert core.status(item_id)["state"] == "received"


def test_env_value_rejected_over_http_is_400_and_never_echoed(api, core):
    item_id, token = ask(core, "env:SS_NEW_KEY")
    r = api.post("/api/plugins/secure-share/submit", json={"id": item_id, "token": token, "value": "pässwört"})
    assert r.status_code == 400 and r.json()["code"] == "bad_input" and "pässwört" not in r.text


def test_env_trailing_newline_is_still_stripped(core, home):
    item_id, token = ask(core, "env:SS_NEW_KEY")
    core.submit(item_id, token, value="abc\n")
    from hermes_cli.config import load_env

    assert load_env()["SS_NEW_KEY"] == "abc"


def test_env_mismatch_after_save_restores_the_previous_value(core, home, monkeypatch):
    import hermes_cli.config as cfg

    (home / ".env").write_text("SS_KEEP2=OLD-VALUE\n")
    item_id, token = ask(core, "env:SS_KEEP2", overwrite=True)
    real = cfg.save_env_value_secure

    def corrupting(key, value):
        return real(key, value + "-corrupted") if "corrupted" not in value and value != "OLD-VALUE" else real(key, value)

    monkeypatch.setattr(cfg, "save_env_value_secure", corrupting)
    with pytest.raises(core.ShareError) as exc:
        core.submit(item_id, token, value="NEW-VALUE-123")
    assert exc.value.code == "store_failed" and "Nothing was stored" in exc.value.message
    assert cfg.load_env()["SS_KEEP2"] == "OLD-VALUE" and core.status(item_id)["state"] == "pending"


def test_env_mismatch_with_no_previous_value_removes_the_key(core, home, monkeypatch):
    import hermes_cli.config as cfg

    item_id, token = ask(core, "env:SS_FRESH")
    real = cfg.save_env_value_secure
    monkeypatch.setattr(cfg, "save_env_value_secure", lambda k, v: real(k, v + "x") if v != "" else real(k, v))
    with pytest.raises(core.ShareError):
        core.submit(item_id, token, value="NEW-VALUE-123")
    assert "SS_FRESH" not in cfg.load_env() and "SS_FRESH" not in env_text(home)


def test_env_save_exception_restores_too(core, home, monkeypatch):
    import hermes_cli.config as cfg

    (home / ".env").write_text("SS_KEEP3=OLD\n")
    item_id, token = ask(core, "env:SS_KEEP3", overwrite=True)
    real = cfg.save_env_value_secure
    calls = []

    def half_then_boom(key, value):
        calls.append(value)
        if value != "OLD":
            real(key, "half-written")
            raise RuntimeError("boom " + value)
        return real(key, value)

    monkeypatch.setattr(cfg, "save_env_value_secure", half_then_boom)
    with pytest.raises(core.ShareError) as exc:
        core.submit(item_id, token, value="NEW-ONE")
    assert exc.value.code == "store_failed" and "NEW-ONE" not in exc.value.message
    assert cfg.load_env()["SS_KEEP3"] == "OLD"


def test_env_existing_value_needs_overwrite_and_the_page_says_so(core, home):
    (home / ".env").write_text("SS_HAVE=1\n")
    with pytest.raises(core.ShareError) as exc:
        core.create_ask("x", "env:SS_HAVE")
    assert exc.value.code == "exists" and "--overwrite" in exc.value.message
    r = core.create_ask("x", "env:SS_HAVE", overwrite=True)
    assert r["dest_display"] == "Saved to Hermes as SS_HAVE (replaces the current value)"
    # created without overwrite while the key was absent, then the key appeared: refused at submit, nothing replaced
    item_id, token = ask(core, "env:SS_LATE")
    (home / ".env").write_text("SS_HAVE=1\nSS_LATE=mine\n")
    with pytest.raises(core.ShareError) as exc:
        core.submit(item_id, token, value="theirs")
    assert exc.value.code == "store_failed"
    from hermes_cli.config import load_env

    assert load_env()["SS_LATE"] == "mine" and core.status(item_id)["state"] == "pending"


# ---- env: names ----------------------------------------------------------------------------------------------------


@pytest.mark.parametrize("name", ["PATH", "HERMES_HOME", "HERMES_MANAGED_DIR", "LD_LIBRARY_PATH", "PYTHONHOME",
                                  "NO_PROXY", "HTTP_PROXY", "OPENAI_API_BASE", "AZURE_OPENAI_API_BASE",
                                  "GOOGLE_BASE_URL", "SSL_CERT_DIR", "CURL_CA_BUNDLE", "NODE_EXTRA_CA_CERTS",
                                  "HERMES_DASHBOARD_PASSWORD", "HERMES_DASHBOARD_PUBLIC_URL", "TELEGRAM_ALLOWED_USERS"])
def test_ask_time_refusals_point_at_hermes_config_set(core, name):
    with pytest.raises(core.ShareError) as exc:
        core.create_ask("x", f"env:{name}")
    assert exc.value.code == "bad_dest" and "hermes config set" in exc.value.message


def test_ordinary_secret_names_are_fine(core):
    for name in ("OPENAI_API_KEY", "ANTHROPIC_API_KEY", "VIEWER_PASSWORD", "MY_TEST_KEY", "GITHUB_TOKEN"):
        assert core.create_ask("x", f"env:{name}")["dest_display"] == f"Saved to Hermes as {name}"


def test_env_name_is_rechecked_at_submit(core, monkeypatch):
    item_id, token = ask(core, "env:SS_FINE_KEY")
    db = json.loads((core.state_dir() / "items.json").read_text())
    db["items"][item_id]["dest"]["var"] = "PATH"  # a hand-edited store must not get past submit
    (core.state_dir() / "items.json").write_text(json.dumps(db))
    with pytest.raises(core.ShareError):
        core.submit(item_id, token, value="x")


# ---- file: destinations --------------------------------------------------------------------------------------------


def test_file_write_is_openat_based_and_leaves_no_temp_files(core, home):
    target = home / "secrets" / "a.txt"
    item_id, token = ask(core, f"file:{target}")
    core.submit(item_id, token, value="line1\nline2\n")  # files may hold line breaks (a PEM, say)
    assert target.read_text() == "line1\nline2" and stat.S_IMODE(target.stat().st_mode) == 0o600
    assert sorted(p.name for p in target.parent.iterdir()) == ["a.txt"]


def test_file_overwrite_replaces_through_the_same_dir_fd_and_keeps_0600(core, home):
    (home / "secrets").mkdir(mode=0o700)
    target = home / "secrets" / "b.txt"
    target.write_text("old")
    os.chmod(target, 0o644)
    item_id, token = ask(core, f"file:{target}", overwrite=True)
    core.submit(item_id, token, value=PLANTED)
    assert target.read_text() == PLANTED and stat.S_IMODE(target.stat().st_mode) == 0o600
    assert [p.name for p in target.parent.iterdir()] == ["b.txt"]


def test_file_overwrite_refuses_a_symlink_or_folder_target(core, home, tmp_path):
    (home / "secrets").mkdir(mode=0o700)
    victim = tmp_path / "victim"
    victim.write_text("keep")
    item_id, token = ask(core, f"file:{home}/secrets/c.txt", overwrite=True)
    (home / "secrets" / "c.txt").symlink_to(victim)  # planted after the ask
    with pytest.raises(core.ShareError):
        core.submit(item_id, token, value=PLANTED)
    assert victim.read_text() == "keep"
    (home / "secrets" / "c.txt").unlink()
    (home / "secrets" / "c.txt").mkdir()
    with pytest.raises(core.ShareError):
        core.submit(item_id, token, value=PLANTED)
    assert core.status(item_id)["state"] == "pending"


def test_project_secrets_dir_gets_a_gitignore_and_keeps_an_existing_one(core):
    proj = Path(core.EXTRA_FILE_ROOTS[0])
    (proj / "app" / "secrets").mkdir(parents=True)
    (proj / "app" / "secrets" / ".gitignore").write_text("custom\n")
    item_id, token = ask(core, f"file:{proj}/app/secrets/k.txt")
    core.submit(item_id, token, value=PLANTED)
    assert (proj / "app" / "secrets" / ".gitignore").read_text() == "custom\n"
    assert stat.S_IMODE((proj / "app" / "secrets").stat().st_mode) == 0o700
    assert (proj / "app" / "secrets" / "k.txt").read_text() == PLANTED


def test_tilde_path_expands_into_the_same_allowlist(core, home, monkeypatch):
    monkeypatch.setattr(core.Path, "home", classmethod(lambda cls: home.parent))
    assert core.parse_dest(f"file:~/{home.name}/secrets/k.txt")["path"] == f"{home}/secrets/k.txt"
    with pytest.raises(core.ShareError):
        core.parse_dest(f"file:~/{home.name}/other/k.txt")


# ---- key, state dir ------------------------------------------------------------------------------------------------


def test_key_is_created_atomically_with_no_temp_left(core):
    core.create_send("x", "v")
    d = core.state_dir()
    assert stat.S_IMODE((d / "key").stat().st_mode) == 0o600 and (d / "key").read_bytes().strip()
    assert not [p for p in d.iterdir() if p.name.startswith(".key-")]


def test_empty_key_is_regenerated_only_when_nothing_depends_on_it(core):
    d = core.state_dir()
    (d / "key").write_bytes(b"")
    os.chmod(d / "key", 0o600)
    core.create_send("x", "v")
    assert (d / "key").read_bytes().strip()
    (d / "key").write_bytes(b"")  # now a blob exists: refuse, never silently swap the key
    with pytest.raises(core.ShareError) as exc:
        core.create_send("y", "v")
    assert exc.value.code == "key_unusable"


def test_key_and_state_dir_wrong_owner_fail_closed(core, monkeypatch):
    core.create_send("x", "v")
    fake = os.geteuid() + 1
    monkeypatch.setattr(core.os, "geteuid", lambda: fake)
    with pytest.raises(core.ShareError) as exc:
        core.create_send("y", "v")
    assert exc.value.code == "state_unsafe"


def test_state_dir_mode_is_enforced_every_load_and_symlink_refused(core, home, tmp_path):
    d = core.state_dir()
    os.chmod(d, 0o755)
    os.chmod(d / "blobs", 0o755)
    core.state_dir()
    assert stat.S_IMODE(d.stat().st_mode) == 0o700 and stat.S_IMODE((d / "blobs").stat().st_mode) == 0o700
    import shutil

    shutil.rmtree(d)
    (tmp_path / "elsewhere").mkdir()
    os.symlink(tmp_path / "elsewhere", d)
    with pytest.raises(core.ShareError) as exc:
        core.state_dir()
    assert exc.value.code == "state_unsafe"


def test_key_that_is_a_symlink_is_refused(core, tmp_path):
    d = core.state_dir()
    (tmp_path / "k").write_bytes(b"x")
    os.symlink(tmp_path / "k", d / "key")
    with pytest.raises(core.ShareError) as exc:  # O_NOFOLLOW
        core.create_send("x", "v")
    assert exc.value.code == "key_unusable"


# ---- lock ----------------------------------------------------------------------------------------------------------


def test_busy_lock_gives_a_clean_error_fast(core):
    item_id, token = ask(core, "env:SS_LOCKED")
    fh = open(core.state_dir() / ".lock", "a+")
    fcntl.flock(fh, fcntl.LOCK_EX)
    try:
        t0 = time.monotonic()
        with pytest.raises(core.ShareError) as exc:
            core.describe(item_id, token)
        assert exc.value.code == "busy" and time.monotonic() - t0 < core.LOCK_TIMEOUT + 1.5
    finally:
        fcntl.flock(fh, fcntl.LOCK_UN)
        fh.close()


def test_api_answers_503_when_busy(api, core, monkeypatch):
    monkeypatch.setattr(core, "LOCK_TIMEOUT", 0.3)
    item_id, token = ask(core, "env:SS_LOCKED2")
    fh = open(core.state_dir() / ".lock", "a+")
    fcntl.flock(fh, fcntl.LOCK_EX)
    try:
        r = api.post("/api/plugins/secure-share/describe", json={"id": item_id, "token": token})
    finally:
        fcntl.flock(fh, fcntl.LOCK_UN)
        fh.close()
    assert r.status_code == 503 and r.json()["code"] == "busy"


def test_destination_is_written_outside_the_lock_while_the_item_is_storing(core, monkeypatch):
    item_id, token = ask(core, "env:SS_SLOW")
    seen = {}
    release = threading.Event()
    started = threading.Event()
    real = core.write_secret_to_dest

    def slow_writer(spec, value):
        started.set()
        release.wait(10)
        seen["status"] = core.status(item_id)["state"]  # takes the lock: would deadlock if submit still held it
        return real(spec, value)

    monkeypatch.setattr(core, "write_secret_to_dest", slow_writer)
    result = {}
    th = threading.Thread(target=lambda: result.update(core.submit(item_id, token, value="v-12345")))
    th.start()
    assert started.wait(10)
    # the lock is free while the writer is busy: other calls work, and the item reads "storing"
    assert core.describe(item_id, token)["state"] == "storing"
    assert [r["state"] for r in core.list_items()] == ["storing"]
    with pytest.raises(core.ShareError) as exc:  # a second submit can't sneak in
        core.submit(item_id, token, value="other")
    assert exc.value.code == "not_pending"
    release.set()
    th.join(20)
    assert result == {"ok": True, "dest_display": "Saved to Hermes as SS_SLOW"}
    assert seen["status"] == "storing" and core.status(item_id)["state"] == "received"


def test_failed_write_puts_a_storing_item_back_to_pending(core, monkeypatch):
    item_id, token = ask(core, "env:SS_FAILS")
    monkeypatch.setattr(core, "write_secret_to_dest", lambda spec, value: (_ for _ in ()).throw(
        core.ShareError("store_failed", "no")))
    with pytest.raises(core.ShareError):
        core.submit(item_id, token, value="v-12345")
    assert core.status(item_id)["state"] == "pending"


def test_stale_storing_item_reverts_to_pending_after_two_minutes(core, monkeypatch):
    item_id, token = ask(core, "env:SS_STUCK")
    path = core.state_dir() / "items.json"
    db = json.loads(path.read_text())
    db["items"][item_id].update(state="storing", storing_ts=time.time() - 60)
    path.write_text(json.dumps(db))
    assert core.status(item_id)["state"] == "storing"  # one minute: still working
    db["items"][item_id]["storing_ts"] = time.time() - 121
    path.write_text(json.dumps(db))
    assert core.status(item_id)["state"] == "pending"
    core.submit(item_id, token, value="v-12345")
    assert core.status(item_id)["state"] == "received"


# ---- store corruption ----------------------------------------------------------------------------------------------


def test_corrupt_store_is_set_aside_with_its_blobs_and_audited(core):
    r = core.create_send("x", PLANTED)
    item_id, _ = split_url(r["url"])
    d = core.state_dir()
    (d / "items.json").write_text('{"items": {')
    with pytest.raises(core.ShareError) as exc:
        core.list_items()
    assert exc.value.code == "store_corrupt"
    moved = [p.name for p in d.iterdir()]
    assert any(n.startswith("items.json.corrupt-") for n in moved) and any(n.startswith("blobs.corrupt-") for n in moved)
    corrupt_blobs = next(p for p in d.iterdir() if p.name.startswith("blobs.corrupt-"))
    assert (corrupt_blobs / f"{item_id}.enc").exists()
    assert "store_corrupt" in (d / "audit.jsonl").read_text()
    assert core.list_items() == []  # a fresh empty store afterwards; the old blob is quarantined, not deleted


def test_missing_items_json_does_not_delete_blobs(core):
    r = core.create_send("x", PLANTED)
    item_id, _ = split_url(r["url"])
    (core.state_dir() / "items.json").unlink()
    core.list_items()
    assert (core.state_dir() / "blobs" / f"{item_id}.enc").exists()


def test_new_ids_never_collide(core, monkeypatch):
    ids = iter(["AAAAAAAAAAAA", "AAAAAAAAAAAA", "BBBBBBBBBBBB"])
    monkeypatch.setattr(core, "new_id", lambda: next(ids))
    a = core.create_ask("a", "env:SS_ONE")
    b = core.create_ask("b", "env:SS_TWO")
    assert a["id"] == "AAAAAAAAAAAA" and b["id"] == "BBBBBBBBBBBB"
    assert {r["label"] for r in core.list_items()} == {"a", "b"}


# ---- login: ----------------------------------------------------------------------------------------------------------


def test_login_origin_rules(core):
    assert core.parse_dest("login:https://GitHub.com:443/x")["origin"] == "https://github.com"
    assert core.parse_dest("login:http://localhost:8080")["origin"] == "http://localhost:8080"
    assert core.parse_dest("login:http://127.0.0.1")["origin"] == "http://127.0.0.1"
    for bad in ("login:http://example.com", "login:ftp://example.com", "login:javascript://x", "login:example.com",
                "login:https://"):
        with pytest.raises(core.ShareError):
            core.parse_dest(bad)


def test_login_idn_lookalike_shows_punycode_and_a_warning_on_describe(core):
    r = core.create_ask("x", "login:https://g\u0456thub.com")
    assert r["dest_display"].isascii() and "xn--" in r["dest_display"]
    d = core.describe(*split_url(r["url"]))
    assert "look-alike" in d["warning"] and d["warning"].isascii()
    assert "warning" not in core.describe(*split_url(core.create_ask("x", "login:https://github.com")["url"]))


# ---- api ------------------------------------------------------------------------------------------------------------


def test_api_content_type_rules(api, core):
    item_id, token = ask(core, "env:SS_CT")
    body = json.dumps({"id": item_id, "token": token})
    for ctype in ("text/plain", "application/x-www-form-urlencoded", "multipart/form-data"):
        assert api.post("/api/plugins/secure-share/describe", content=body, headers={"Content-Type": ctype}
                        ).status_code == 415
    assert api.post("/api/plugins/secure-share/describe", content=body).status_code == 415  # none at all
    for ctype in ("application/json", "Application/JSON; charset=utf-8"):
        assert api.post("/api/plugins/secure-share/describe", content=body, headers={"Content-Type": ctype}
                        ).status_code == 200


def test_api_rejects_a_huge_declared_body_without_reading_it(api, core):
    r = api.post("/api/plugins/secure-share/submit", content=b"{" + b" " * 300_000 + b"}",
                 headers={"Content-Type": "application/json"})
    assert r.status_code == 413 and r.json()["code"] == "too_large"


def test_api_stops_a_chunked_body_over_the_cap(api, core):
    def chunks():
        for _ in range(100):
            yield b" " * 4096

    r = api.post("/api/plugins/secure-share/submit", content=chunks(), headers={"Content-Type": "application/json"})
    assert r.status_code == 413


# ---- cli ------------------------------------------------------------------------------------------------------------


@pytest.fixture
def cli(home):
    spec = importlib.util.spec_from_file_location("secure_share_cli_fixes", HERE / "cli.py")
    mod = importlib.util.module_from_spec(spec)
    sys.modules["secure_share_cli_fixes"] = mod
    spec.loader.exec_module(mod)
    return mod


def run_cli(cli, *args):
    out, err = io.StringIO(), io.StringIO()
    with redirect_stdout(out), redirect_stderr(err):
        rc = cli.main(list(args))
    return rc, out.getvalue(), err.getvalue()


def test_send_from_file_refuses_symlinks_fifos_and_devices_before_creating_anything(cli, tmp_path):
    real = tmp_path / "real.txt"
    real.write_text(PLANTED)
    os.symlink(real, tmp_path / "link.txt")
    os.mkfifo(tmp_path / "pipe")
    for src in (tmp_path / "link.txt", tmp_path / "pipe", Path("/dev/null"), tmp_path):
        rc, out, err = run_cli(cli, "send", "--label", "x", "--from-file", str(src))
        assert rc == 1 and PLANTED not in out + err
        assert cli.core.list_items(include_all=True) == []
    assert real.read_text() == PLANTED


def test_send_from_file_failure_after_creation_revokes_the_link(cli, tmp_path, monkeypatch):
    src = tmp_path / "s.txt"
    src.write_text(PLANTED)
    monkeypatch.setattr(cli, "_destroy_file", lambda path, ident: (_ for _ in ()).throw(PermissionError(PLANTED)))
    rc, out, err = run_cli(cli, "send", "--label", "x", "--from-file", str(src), "--delete-source", "--json")
    assert rc == 1 and "link was cancelled" in err and PLANTED not in out + err and "url" not in out
    (row,) = cli.core.list_items(include_all=True)
    assert row["state"] == "revoked"
    assert not list((cli.core.state_dir() / "blobs").iterdir())
    assert src.read_text() == PLANTED


def test_delete_source_refuses_a_file_swapped_after_reading(cli, tmp_path, monkeypatch):
    src = tmp_path / "s.txt"
    src.write_text(PLANTED)
    real_read = cli._read_source_file

    def read_then_swap(path):
        got = real_read(path)
        other = tmp_path / "other"
        other.write_text("other file")
        os.replace(other, path)  # a different inode now sits at the path
        return got

    monkeypatch.setattr(cli, "_read_source_file", read_then_swap)
    rc, out, err = run_cli(cli, "send", "--label", "x", "--from-file", str(src), "--delete-source", "--json")
    assert rc == 1 and src.read_text() == "other file"  # the swapped-in file was not zeroed or deleted
    assert [r["state"] for r in cli.core.list_items(include_all=True)] == ["revoked"]


def test_send_from_file_happy_path_still_deletes_and_reports(cli, tmp_path):
    src = tmp_path / "s.txt"
    src.write_text(PLANTED + "\n")
    rc, out, err = run_cli(cli, "send", "--label", "x", "--from-file", str(src), "--delete-source", "--json")
    assert rc == 0 and json.loads(out)["source_deleted"] is True and not src.exists()
    assert PLANTED not in out + err


def test_send_save_to_env_needs_overwrite_when_the_key_exists(cli, home):
    (home / ".env").write_text("SS_PW=old\n")
    rc, out, err = run_cli(cli, "send", "--label", "x", "--generate", "--save-to", "env:SS_PW")
    assert rc == 1 and "--overwrite" in err and cli.core.list_items(include_all=True) == []
    rc, out, err = run_cli(cli, "send", "--label", "x", "--generate", "--save-to", "env:SS_PW", "--overwrite", "--json")
    assert rc == 0 and json.loads(out)["saved_to"] == "Saved to Hermes as SS_PW (replaces the current value)"


# ---- values stay out of everything ---------------------------------------------------------------------------------


def test_planted_values_are_nowhere_in_state_audit_cli_or_api(api, core, home, cli):
    item_id, token = ask(core, f"file:{home}/secrets/p.txt")
    r = api.post("/api/plugins/secure-share/submit", json={"id": item_id, "token": token, "value": PLANTED})
    assert r.status_code == 200 and PLANTED not in r.text
    out_id, out_token = ask(core, "env:SS_PLANTED")
    r = api.post("/api/plugins/secure-share/submit", json={"id": out_id, "token": out_token, "value": PLANTED + "é"})
    assert r.status_code == 400 and PLANTED not in r.text
    rc, out, err = run_cli(cli, "list", "--all", "--json")
    assert PLANTED not in out + err
    assert_value_absent(home / "secure-share", PLANTED)
    assert_value_absent(home / "secure-share", PLANTED + "é")
