"""Core logic: tokens, one-time submit/reveal, expiry, strikes, destinations. Temp HERMES_HOME only."""
import hashlib
import json
import os
import stat
import sys
from pathlib import Path

import pytest

from conftest import PLANTED, assert_value_absent, split_url


def state_files(home):
    d = home / "secure-share"
    return json.loads((d / "items.json").read_text()), (d / "audit.jsonl").read_text()


def env_text(home):
    p = home / ".env"
    return p.read_text() if p.exists() else ""


# ---- tokens ------------------------------------------------------------------------------------------------


def test_token_is_hashed_and_compared_constant_time(core, home, monkeypatch):
    res = core.create_ask("Key", "env:MY_TEST_KEY")
    item_id, token = split_url(res["url"])
    assert len(item_id) == 12 and len(token) >= 43
    assert res["url"] == f"https://hermes.example.test/dashboard-plugins/secure-share/app/index.html#{item_id}.{token}"
    items, audit = state_files(home)
    stored = items["items"][item_id]
    assert stored["token_hash"] == hashlib.sha256(token.encode()).hexdigest()
    assert token not in json.dumps(items) and token not in audit
    calls = []
    real = core.hmac.compare_digest
    monkeypatch.setattr(core.hmac, "compare_digest", lambda a, b: calls.append(1) or real(a, b))
    assert core.describe(item_id, token)["ok"] is True
    with pytest.raises(core.ShareError) as exc:
        core.describe(item_id, "wrong")
    assert exc.value.code == "invalid" and calls


def test_unknown_id_and_bad_token_look_identical(core):
    res = core.create_ask("Key", "env:MY_TEST_KEY")
    item_id, _ = split_url(res["url"])
    errs = []
    for args in [(item_id, "nope"), ("AAAAAAAAAAAA", "nope"), (None, None), ("short", "x"), (item_id, 12345)]:
        with pytest.raises(core.ShareError) as exc:
            core.describe(*args)
        errs.append((exc.value.code, exc.value.message))
    assert len(set(errs)) == 1 and errs[0] == ("invalid", "invalid")


# ---- one-time submit / reveal ---------------------------------------------------------------------------------


def test_submit_is_one_time_and_goes_to_env(core, home):
    res = core.create_ask("OpenAI key", "env:MY_TEST_KEY", purpose="for tests")
    item_id, token = split_url(res["url"])
    d = core.describe(item_id, token)
    assert d["mode"] == "ask" and d["kind"] == "secret" and d["purpose"] == "for tests"
    assert d["dest_display"] == "Saved to Hermes as MY_TEST_KEY"
    out = core.submit(item_id, token, value=PLANTED + "\n")  # one trailing newline is stripped
    assert out == {"ok": True, "dest_display": "Saved to Hermes as MY_TEST_KEY"}
    assert f"MY_TEST_KEY={PLANTED}" in env_text(home).replace('"', "").replace("'", "") or PLANTED in env_text(home)
    from hermes_cli.config import load_env

    assert load_env()["MY_TEST_KEY"] == PLANTED
    assert core.status(item_id)["state"] == "received" and core.status(item_id)["received_at"]
    with pytest.raises(core.ShareError) as exc:
        core.submit(item_id, token, value="second")
    assert exc.value.code == "not_pending"
    assert load_env()["MY_TEST_KEY"] == PLANTED
    items, audit = state_files(home)
    assert PLANTED not in json.dumps(items) and PLANTED not in audit
    assert_value_absent(home / "secure-share", PLANTED)


def test_reveal_is_one_time_and_burns_blob(core, home):
    res = core.create_send("Viewer password", PLANTED, note="use it at https://x")
    item_id, token = split_url(res["url"])
    blob = home / "secure-share" / "blobs" / f"{item_id}.enc"
    assert blob.exists() and PLANTED.encode() not in blob.read_bytes()
    d = core.describe(item_id, token)
    assert d["mode"] == "send" and d["note"] == "use it at https://x" and PLANTED not in json.dumps(d)
    assert core.reveal(item_id, token) == {"ok": True, "value": PLANTED}
    assert not blob.exists()
    with pytest.raises(core.ShareError) as exc:
        core.reveal(item_id, token)
    assert exc.value.code == "already_revealed"
    assert core.status(item_id)["state"] == "revealed"
    assert_value_absent(home / "secure-share", PLANTED)


def test_key_and_state_permissions(core, home):
    core.create_send("x", "v")
    d = home / "secure-share"
    assert stat.S_IMODE(d.stat().st_mode) == 0o700
    assert stat.S_IMODE((d / "key").stat().st_mode) == 0o600
    assert stat.S_IMODE((d / "items.json").stat().st_mode) == 0o600
    assert stat.S_IMODE((d / "audit.jsonl").stat().st_mode) == 0o600
    for blob in (d / "blobs").iterdir():
        assert stat.S_IMODE(blob.stat().st_mode) == 0o600


def test_value_limits(core):
    res = core.create_ask("Key", "env:MY_TEST_KEY")
    item_id, token = split_url(res["url"])
    with pytest.raises(core.ShareError) as exc:
        core.submit(item_id, token, value="x" * (64 * 1024 + 1))
    assert exc.value.code == "too_large"
    with pytest.raises(core.ShareError) as exc:
        core.submit(item_id, token, value="")
    assert exc.value.code == "bad_input"
    assert core.status(item_id)["state"] == "pending"


# ---- expiry, strikes, revoke ----------------------------------------------------------------------------------


def _age(home, item_id):
    path = home / "secure-share" / "items.json"
    db = json.loads(path.read_text())
    db["items"][item_id]["expires_at_ts"] = 1.0
    path.write_text(json.dumps(db))


def test_expiry_sweep_deletes_blobs(core, home):
    res = core.create_send("x", PLANTED)
    item_id, token = split_url(res["url"])
    blob = home / "secure-share" / "blobs" / f"{item_id}.enc"
    assert blob.exists()
    _age(home, item_id)
    core.sweep()
    assert not blob.exists()
    assert core.status(item_id)["state"] == "expired"
    assert core.describe(item_id, token)["state"] == "expired"
    with pytest.raises(core.ShareError):
        core.reveal(item_id, token)


def test_expired_ask_cannot_be_submitted(core, home):
    res = core.create_ask("Key", "env:MY_TEST_KEY")
    item_id, token = split_url(res["url"])
    _age(home, item_id)
    with pytest.raises(core.ShareError) as exc:
        core.submit(item_id, token, value=PLANTED)
    assert exc.value.code == "not_pending"
    assert "MY_TEST_KEY" not in env_text(home)


def test_orphan_blob_is_swept(core, home):
    core.create_send("x", "v")
    orphan = home / "secure-share" / "blobs" / "ORPHANORPHAN.enc"
    orphan.write_bytes(b"junk")
    core.sweep()
    assert not orphan.exists()


def test_five_wrong_tokens_revoke_and_delete_blob(core, home):
    res = core.create_send("x", PLANTED)
    item_id, token = split_url(res["url"])
    blob = home / "secure-share" / "blobs" / f"{item_id}.enc"
    for n in range(4):
        with pytest.raises(core.ShareError):
            core.reveal(item_id, f"bad{n}")
    assert blob.exists() and core.status(item_id)["state"] == "pending"
    with pytest.raises(core.ShareError):
        core.reveal(item_id, "bad5")
    assert core.status(item_id)["state"] == "revoked" and not blob.exists()
    with pytest.raises(core.ShareError) as exc:  # the right token no longer helps
        core.reveal(item_id, token)
    assert exc.value.code == "not_pending"


def test_revoke_deletes_blob(core, home):
    res = core.create_send("x", PLANTED)
    item_id, _ = split_url(res["url"])
    assert core.revoke(item_id)["state"] == "revoked"
    assert not (home / "secure-share" / "blobs" / f"{item_id}.enc").exists()


def test_ttl_parsing(core):
    assert core.parse_ttl("30m") == 1800 and core.parse_ttl("24h") == 86400 and core.parse_ttl("2d") == 172800
    for bad in ("8d", "0", "-1h", "soon", "169h"):
        with pytest.raises(core.ShareError):
            core.parse_ttl(bad)


def test_decline(core):
    res = core.create_ask("Key", "env:MY_TEST_KEY")
    item_id, token = split_url(res["url"])
    assert core.decline(item_id, token)["state"] == "declined"
    assert core.status(item_id)["state"] == "declined"
    with pytest.raises(core.ShareError):
        core.submit(item_id, token, value="x")


# ---- destinations: env ------------------------------------------------------------------------------------------


@pytest.mark.parametrize("bad", ["env:lower", "env:A", "env:1ABC", "env:HAS-DASH", "env:" + "A" * 65, "env:", "nodest",
                                 "ftp:x"])
def test_env_dest_validation(core, bad):
    with pytest.raises(core.ShareError) as exc:
        core.create_ask("Key", bad)
    assert exc.value.code == "bad_dest"


def test_store_failure_leaves_item_pending_and_echoes_nothing(core, home, monkeypatch):
    import hermes_cli.config as cfg

    def boom(key, value):
        raise RuntimeError(f"disk exploded while saving {value}")

    monkeypatch.setattr(cfg, "save_env_value_secure", boom)
    res = core.create_ask("Key", "env:MY_TEST_KEY")
    item_id, token = split_url(res["url"])
    with pytest.raises(core.ShareError) as exc:
        core.submit(item_id, token, value=PLANTED)
    assert exc.value.code == "store_failed"
    assert PLANTED not in exc.value.message and PLANTED not in repr(exc.value)
    assert core.status(item_id)["state"] == "pending"
    items, audit = state_files(home)
    assert PLANTED not in json.dumps(items) and PLANTED not in audit
    assert "RuntimeError" in audit  # class name only


# ---- destinations: file -----------------------------------------------------------------------------------------


def test_file_dest_writes_0600_and_refuses_overwrite(core, home):
    target = home / "secrets" / "viewer.pass"
    res = core.create_ask("Pass", f"file:{target}")
    item_id, token = split_url(res["url"])
    assert core.describe(item_id, token)["dest_display"] == "Saved to a private file on the server (viewer.pass)"
    assert str(home) not in json.dumps(core.describe(item_id, token))
    core.submit(item_id, token, value=PLANTED)
    assert target.read_text() == PLANTED
    assert stat.S_IMODE(target.stat().st_mode) == 0o600
    with pytest.raises(core.ShareError) as exc:  # exists now: refused at ask time
        core.create_ask("Pass", f"file:{target}")
    assert exc.value.code == "exists"


def test_file_dest_refuses_existing_at_submit_time(core, home):
    target = home / "secrets" / "late.txt"
    res = core.create_ask("Pass", f"file:{target}")
    item_id, token = split_url(res["url"])
    target.write_text("someone else got here first")
    with pytest.raises(core.ShareError) as exc:
        core.submit(item_id, token, value=PLANTED)
    assert exc.value.code == "store_failed"
    assert target.read_text() == "someone else got here first"
    assert core.status(item_id)["state"] == "pending"


def test_file_dest_overwrite_flag_replaces_atomically(core, home):
    target = home / "secrets" / "replace.txt"
    target.parent.mkdir(mode=0o700)
    target.write_text("old")
    res = core.create_ask("Pass", f"file:{target}", overwrite=True)
    item_id, token = split_url(res["url"])
    core.submit(item_id, token, value=PLANTED)
    assert target.read_text() == PLANTED and stat.S_IMODE(target.stat().st_mode) == 0o600
    assert not [p for p in target.parent.iterdir() if p.name.startswith(".ss-")]


def test_file_dest_refuses_symlinked_parent(core, home, tmp_path):
    real = tmp_path / "elsewhere"
    real.mkdir()
    (home / "secrets").symlink_to(real)
    with pytest.raises(core.ShareError) as exc:
        core.create_ask("Pass", f"file:{home}/secrets/x.txt")
    assert exc.value.code == "bad_dest" and not (real / "x.txt").exists()
    (home / "secrets").unlink()
    # also a symlink swapped in between ask and submit
    res = core.create_ask("Pass", f"file:{home}/secrets/x.txt")
    item_id, token = split_url(res["url"])
    (home / "secrets").rmdir()
    (home / "secrets").symlink_to(real)
    with pytest.raises(core.ShareError) as exc:
        core.submit(item_id, token, value=PLANTED)
    assert exc.value.code == "store_failed"
    assert not (real / "x.txt").exists() and core.status(item_id)["state"] == "pending"


def test_file_dest_refuses_symlink_target(core, home, tmp_path):
    victim = tmp_path / "victim.txt"
    (home / "secrets").mkdir(mode=0o700)
    (home / "secrets" / "t.txt").symlink_to(victim)
    with pytest.raises(core.ShareError):
        core.create_ask("Pass", f"file:{home}/secrets/t.txt", overwrite=True)
    assert not victim.exists()


def test_file_dest_refuses_paths_outside_roots(core, home, tmp_path):
    outside = tmp_path / "outside" / "x.txt"
    for bad in [f"file:{outside}", "file:/etc/secure-share-test", f"file:{core.DEFAULT_PROJECTS_ROOT}X/a", "file:relative/x.txt",
                f"file:{home}/../escape.txt", "file:/", f"file:{home}"]:
        with pytest.raises(core.ShareError) as exc:
            core.create_ask("Pass", bad)
        assert exc.value.code in ("bad_dest",), bad
    assert not outside.parent.exists()


def test_file_dest_refuses_everything_but_the_two_secrets_locations(core, home):
    """Decision 3: an allowlist. Was a denylist of protected names (".env", "config.yaml", ...) under HERMES_HOME."""
    proj = Path(core.EXTRA_FILE_ROOTS[0])
    (proj / "app").mkdir()
    for name in [".env", "config.yaml", "vault/x", "secure-share/key", "plugins/p/x", ".hidden", "secrets",
                 "secrets/sub/x", "secrets/.hidden", "secrets/a b", "secrets/" + "x" * 101, "other/x.txt"]:
        with pytest.raises(core.ShareError):
            core.create_ask("Pass", f"file:{home}/{name}", overwrite=True)
    for name in ["x", "secrets", "secrets/x", "app/x", "app/secrets", "app/secrets/sub/x", "app/secrets/.x",
                 "app/other/x", ".hidden/secrets/x"]:
        with pytest.raises(core.ShareError):
            core.create_ask("Pass", f"file:{proj}/{name}", overwrite=True)


def test_file_dest_allowed_locations_and_folder_setup(core, home):
    proj = Path(core.EXTRA_FILE_ROOTS[0])
    (proj / "app").mkdir()
    spec = core.parse_dest(f"file:{home}/secrets/ok.txt")
    assert spec["type"] == "file" and spec["path"] == f"{home}/secrets/ok.txt"
    assert not (home / "secrets").exists()  # validating alone creates nothing
    core.create_ask("Pass", f"file:{home}/secrets/ok.txt")
    assert stat.S_IMODE((home / "secrets").stat().st_mode) == 0o700 and not (home / "secrets" / ".gitignore").exists()
    core.create_ask("Pass", f"file:{proj}/app/secrets/ok.txt")
    sd = proj / "app" / "secrets"
    assert stat.S_IMODE(sd.stat().st_mode) == 0o700 and (sd / ".gitignore").read_text() == "*\n"
    with pytest.raises(core.ShareError) as exc:  # a typo'd project doesn't create a folder
        core.create_ask("Pass", f"file:{proj}/typo/secrets/ok.txt")
    assert "doesn't exist" in exc.value.message and not (proj / "typo").exists()


def test_file_dest_loose_secrets_folder_is_tightened(core, home):
    (home / "secrets").mkdir(mode=0o755)
    os.chmod(home / "secrets", 0o755)
    core.create_ask("Pass", f"file:{home}/secrets/ok.txt")
    assert stat.S_IMODE((home / "secrets").stat().st_mode) == 0o700


def test_file_dest_default_roots_are_the_allowlist(core):
    # Pure validation against the real default root: nothing is created.
    core.EXTRA_FILE_ROOTS = (core.DEFAULT_PROJECTS_ROOT,)
    root = core.DEFAULT_PROJECTS_ROOT
    assert root == str(Path.home() / "projects")  # default when SECURE_SHARE_PROJECTS_ROOT is not set
    for bad in (f"{root}/x.txt", f"{root}/p/x.txt", f"{root}/p/secrets/sub/x"):
        with pytest.raises(core.ShareError):
            core.parse_dest("file:" + bad)
    with pytest.raises(core.ShareError) as exc:  # right shape; project folder missing
        core.parse_dest(f"file:{root}/__secure_share_probe__/secrets/x.txt")
    assert "doesn't exist" in exc.value.message


# ---- destinations: login -> VaultStore ----------------------------------------------------------------------------


def test_login_dest_writes_vault_and_resolves(core, home, tmp_path, monkeypatch):
    from agent.vault_store import VaultStore

    store = VaultStore(base_dir=tmp_path / "vault")
    monkeypatch.setattr(core, "_vault_store", lambda: store)
    res = core.create_ask("GitHub", "login:https://github.com/login")
    item_id, token = split_url(res["url"])
    d = core.describe(item_id, token)
    assert d["kind"] == "login" and d["dest_display"] == "Saved to Hermes's password vault for github.com"
    out = core.submit(item_id, token, identifier="alex@example.com", password=PLANTED, otp_secret="JBSWY3DPEHPK3PXP")
    assert out["ok"] is True
    (meta,) = store.list_items()
    assert meta.kind == "login" and meta.origin == "https://github.com" and meta.has_otp
    assert meta.identifier == "alex@example.com" and meta.identifier_type == "email"
    secret = store.resolve_secret(meta.id)
    assert secret["password"] == PLANTED and secret["otp_secret"]
    assert PLANTED not in json.dumps(state_files(home)[0]) and PLANTED not in state_files(home)[1]
    assert_value_absent(home / "secure-share", PLANTED)


def test_login_identifier_inference(core):
    f = core.infer_identifier_type
    assert f("a@example.com") == "email" and f("+1 (555) 010-2030") == "phone" and f("5550102030") == "phone"
    assert f("alex_m") == "username" and f("user123") == "username"


def test_login_requires_both_fields_and_bad_origin(core):
    with pytest.raises(core.ShareError):
        core.create_ask("x", "login:not a url")
    res = core.create_ask("x", "login:https://example.com")
    item_id, token = split_url(res["url"])
    with pytest.raises(core.ShareError) as exc:
        core.submit(item_id, token, identifier="a", password="")
    assert exc.value.code == "bad_input"
    assert core.status(item_id)["state"] == "pending"


# ---- generation / urls ------------------------------------------------------------------------------------------------


def test_generate_password_shape(core):
    seen = {core.generate_password(24) for _ in range(50)}
    assert len(seen) == 50
    for pw in seen:
        assert len(pw) == 24 and any(c.isdigit() for c in pw) and any(c.isupper() for c in pw)
    assert len(core.generate_password(5)) == 12 and len(core.generate_password(999)) == 128


def test_public_base_url_reads_only_its_key(core, tmp_path, monkeypatch):
    monkeypatch.delenv("SECURE_SHARE_BASE_URL")
    f = tmp_path / "dash.env"
    f.write_text("OTHER_KEY=hunter2\nHERMES_DASHBOARD_PUBLIC_URL=https://hermes.example.test/\n")
    monkeypatch.setenv("SECURE_SHARE_DASHBOARD_ENV", str(f))
    assert core.public_base_url() == "https://hermes.example.test"
    monkeypatch.setenv("SECURE_SHARE_BASE_URL", "https://override.test/")
    assert core.public_base_url() == "https://override.test"


def test_labels_are_clamped_and_cleaned(core):
    res = core.create_ask("a\x00b" + "x" * 500, "env:MY_TEST_KEY", purpose="p" * 1000)
    st = core.status(split_url(res["url"])[0])
    assert "\x00" not in st["label"] and len(st["label"]) <= 120
