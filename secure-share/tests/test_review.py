"""Independent security review of Secure Share (2026-12-03), moved into the plugin's suite. Every test here failed on
the reviewed code; each one names a defect from the review's FINDINGS.md. Temp HERMES_HOME and temp roots only.

Adapted for fix round 1 (no assertion weakened):
- ``_ask`` takes ``**kw`` (it already did) and F1 passes ``overwrite=True``: an env: destination whose variable
  already has a value now needs it (review item R5), and these cases start from an existing key.
- F6: the project folder must exist (decision 3), and the swap removes the ask-time ``secrets/`` folder before
  planting the symlink, so the race is real.
- F12: a response header can't be set from the plugin (decision 7). The header test is xfail(strict) with that
  reason, and the frame-buster that replaces it is tested below.
"""
import fcntl
import importlib.util
import io
import json
import os
import shutil
import sys
import threading
import time
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path

import pytest

from conftest import PLANTED, PLUGIN, split_url


def _ask(core, dest, **kw):
    r = core.create_ask("Review label", dest, **kw)
    return split_url(r["url"])


# ---------------------------------------------------------------------------------------------------------------
# F1  env: values with line breaks / non-ASCII are mangled INTO .env, then reported as "Nothing was stored"


@pytest.mark.parametrize("value", ["line1\nline2", "part1\rpart2", "pässwört-9Zq"], ids=["newline", "cr", "non_ascii"])
def test_env_value_stored_exactly_or_env_left_untouched(core, home, monkeypatch, value):
    monkeypatch.delenv("SS_REVIEW_KEY", raising=False)
    env = home / ".env"
    env.write_text("SS_REVIEW_KEY=OLD-WORKING-VALUE\n")
    os.chmod(env, 0o600)
    item_id, token = _ask(core, "env:SS_REVIEW_KEY", overwrite=True)
    try:
        core.submit(item_id, token, value=value)
        ok = True
    except core.ShareError as exc:
        ok = False
        assert "Nothing was stored" in exc.message or exc.code == "bad_input"
    from hermes_cli.config import load_env

    current = load_env().get("SS_REVIEW_KEY")
    if ok:
        assert current == value
    else:
        assert current == "OLD-WORKING-VALUE", (
            "submit failed and told the owner 'Nothing was stored', but the working key in .env was replaced "
            f"with a mangled copy of the value ({len(current or '')} chars)")


# F2  non-ASCII characters of the secret are printed (with positions) to the dashboard's stderr / journal


def test_env_submit_never_prints_value_characters(core, home, monkeypatch, capfd):
    monkeypatch.delenv("SS_REVIEW_KEY2", raising=False)
    item_id, token = _ask(core, "env:SS_REVIEW_KEY2")
    with pytest.raises(core.ShareError):
        core.submit(item_id, token, value="Kß9-pässwört-7Q")
    out, err = capfd.readouterr()
    both = out + err
    for leaked in ("ß", "ä", "ö", "U+00DF", "U+00E4", "U+00F6"):
        assert leaked not in both, f"secret characters reached stdout/stderr: {leaked!r}"


# ---------------------------------------------------------------------------------------------------------------
# F4  ask accepts env names Hermes's writer will always refuse -> a dead link the owner fills in for nothing


@pytest.mark.parametrize("name", ["PATH", "HERMES_HOME", "LD_PRELOAD", "PYTHONPATH", "HERMES_YOLO_MODE"])
def test_ask_refuses_env_names_on_hermes_writer_denylist(core, name):
    with pytest.raises(core.ShareError):
        core.create_ask("x", f"env:{name}")


# F5  (hardening) env names that redirect provider traffic / TLS trust are accepted


@pytest.mark.parametrize("name", ["OPENAI_BASE_URL", "ANTHROPIC_BASE_URL", "HTTPS_PROXY", "ALL_PROXY",
                                  "REQUESTS_CA_BUNDLE", "SSL_CERT_FILE"])
def test_ask_refuses_traffic_redirect_env_names(core, name):
    with pytest.raises(core.ShareError):
        core.create_ask("x", f"env:{name}")


# ---------------------------------------------------------------------------------------------------------------
# F3  file: protected-name check only looks at the FIRST path component (and single-component dotfiles)


@pytest.mark.parametrize("rel", [
    "profiles/work/.env", "profiles/work/config.yaml", "profiles/work/auth.json", "dashboard.env",
    "gateway-connections.json", "google_token.json", "cron/jobs.json", "mcp-tokens/github.json",
    "hooks/myhook/handler.py", "memories/MEMORY.md", ".ssh/authorized_keys",
])
def test_file_dest_refuses_hermes_control_files(core, home, rel):
    target = home / rel
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text("existing control file\n")
    with pytest.raises(core.ShareError):
        core.parse_dest(f"file:{target}", overwrite=True)


def test_file_dest_overwrite_clobbers_other_profile_env(core, home):
    target = home / "profiles" / "work" / ".env"
    target.parent.mkdir(parents=True)
    target.write_text("OPENAI_API_KEY=sk-working\n")
    try:
        item_id, token = _ask(core, f"file:{target}", overwrite=True)
        core.submit(item_id, token, value=PLANTED)
    except core.ShareError:
        pass
    assert target.read_text() == "OPENAI_API_KEY=sk-working\n", "another profile's .env was replaced"


# ---------------------------------------------------------------------------------------------------------------
# F6  check-then-use: the parent path is re-resolved by name after the check (no dirfd/openat walk)


def test_file_dest_parent_swapped_for_symlink_after_check_cannot_escape(core, tmp_path, monkeypatch):
    proj = Path(core.EXTRA_FILE_ROOTS[0])
    (proj / "app").mkdir()  # the project folder must exist (decision 3)
    outside = tmp_path / "outside"
    outside.mkdir()
    item_id, token = _ask(core, f"file:{proj}/app/secrets/token")
    real_check = core.check_file_dest

    def racing_check(path, overwrite, **kw):
        target = real_check(path, overwrite, **kw)
        shutil.rmtree(proj / "app" / "secrets")  # the folder ask made is swapped for a symlink after the check
        os.symlink(outside, proj / "app" / "secrets")
        return target

    monkeypatch.setattr(core, "check_file_dest", racing_check)
    try:
        core.submit(item_id, token, value=PLANTED)
    except core.ShareError:
        pass
    assert not (outside / "token").exists(), "secret written outside the allowed roots through a swapped parent"
    assert os.path.islink(proj / "app" / "secrets") and not list(outside.iterdir())


# ---------------------------------------------------------------------------------------------------------------
# F7  key file: non-atomic creation (a concurrent first use reads an empty key) and mode not enforced


def test_concurrent_first_use_never_sees_empty_key(core, monkeypatch):
    from cryptography.fernet import Fernet

    real = Fernet.generate_key

    def slow_generate():
        time.sleep(0.5)
        return real()

    monkeypatch.setattr(Fernet, "generate_key", staticmethod(slow_generate))
    errors = []

    def use():
        try:
            core.create_send("x", "value-1")
        except Exception as exc:  # noqa: BLE001
            errors.append(type(exc).__name__)

    threads = [threading.Thread(target=use) for _ in range(2)]
    for th in threads:
        th.start()
    for th in threads:
        th.join(20)
    assert not errors, f"a concurrent first use failed: {errors}"


def test_existing_key_file_mode_is_enforced(core):
    from cryptography.fernet import Fernet

    key = core.state_dir() / "key"
    key.write_bytes(Fernet.generate_key())
    os.chmod(key, 0o644)  # e.g. restored from a backup that lost modes
    core.create_send("x", "value-1")
    assert (key.stat().st_mode & 0o777) == 0o600


# ---------------------------------------------------------------------------------------------------------------
# F8  the global flock has no timeout: one stuck holder parks every dashboard threadpool worker


def test_api_operation_does_not_block_forever_on_held_lock(core):
    item_id, token = _ask(core, "env:SS_REVIEW_KEY3")
    fh = open(core.state_dir() / ".lock", "a+")
    fcntl.flock(fh, fcntl.LOCK_EX)
    th = threading.Thread(target=lambda: _swallow(core.describe, item_id, token), daemon=True)
    th.start()
    th.join(4)
    blocked = th.is_alive()
    fcntl.flock(fh, fcntl.LOCK_UN)
    fh.close()
    th.join(10)
    assert not blocked, "describe() waited >4 s on the lock with no timeout"


def _swallow(fn, *a):
    try:
        fn(*a)
    except Exception:  # noqa: BLE001
        pass


# ---------------------------------------------------------------------------------------------------------------
# F9  corrupt items.json is silently replaced: every pending link and blob is dropped without an error


def test_corrupt_items_json_is_not_silently_discarded(core):
    r = core.create_send("x", PLANTED)
    item_id, _ = split_url(r["url"])
    blob = core.state_dir() / "blobs" / f"{item_id}.enc"
    assert blob.exists()
    (core.state_dir() / "items.json").write_text('{"items": {')  # truncated write / disk-full / hand edit
    try:
        core.list_items()
    except Exception:  # noqa: BLE001  - refusing to run on a corrupt store is the acceptable outcome
        return
    assert blob.exists(), "a corrupt items.json made the next call delete every pending blob silently"


# ---------------------------------------------------------------------------------------------------------------
# F10 login: origins are normalized but not restricted to https, and IDN lookalikes are displayed in Unicode


@pytest.mark.parametrize("origin", ["http://example.com", "ftp://example.com", "javascript://example.com"])
def test_login_dest_requires_https(core, origin):
    with pytest.raises(core.ShareError):
        core.parse_dest(f"login:{origin}")


def test_login_dest_display_is_ascii_for_idn_lookalike(core):
    spec = core.parse_dest("login:https://g\u0456thub.com")  # Cyrillic i
    assert spec["display"].isascii(), f"lookalike shown to the owner as {spec['display']!r}"


# ---------------------------------------------------------------------------------------------------------------
# F11 API accepts non-JSON content types (CSRF defence in depth: a text/plain form POST needs no preflight)


def test_api_rejects_non_json_content_type(api, core):
    item_id, token = _ask(core, "env:SS_REVIEW_KEY4")
    r = api.post("/api/plugins/secure-share/describe", content=json.dumps({"id": item_id, "token": token}),
                 headers={"Content-Type": "text/plain"})
    assert r.status_code == 415, f"text/plain body accepted with {r.status_code}"


# ---------------------------------------------------------------------------------------------------------------
# F12 static page: no X-Frame-Options / CSP header (meta frame-ancestors is ignored by browsers)


@pytest.mark.xfail(strict=True, reason="a response header needs the dashboard (serve_plugin_asset) or a reverse proxy, which are out "
                   "of scope for this plugin (decision 7). The page carries a frame-buster instead; see "
                   "test_page_frame_buster below.")
def test_static_page_has_anti_framing_header(home):
    from fastapi.testclient import TestClient
    from hermes_cli import web_server
    from hermes_cli.web_routers import dashboard_ui

    orig_get, orig_consent = web_server._get_dashboard_plugins, dashboard_ui._plugin_consent_withheld
    web_server._get_dashboard_plugins = lambda force_rescan=False: [
        {"name": "secure-share", "_dir": str(PLUGIN / "dashboard")}]
    dashboard_ui._plugin_consent_withheld = lambda p: False
    try:
        r = TestClient(web_server.app, base_url="http://127.0.0.1").get(
            "/dashboard-plugins/secure-share/app/index.html")
    finally:
        web_server._get_dashboard_plugins, dashboard_ui._plugin_consent_withheld = orig_get, orig_consent
    assert r.status_code == 200
    csp = r.headers.get("content-security-policy", "")
    assert r.headers.get("x-frame-options") or "frame-ancestors" in csp, dict(r.headers)


# ---------------------------------------------------------------------------------------------------------------
# F13 CLI: --delete-source on a symlinked source creates a live link, then fails without printing it


def test_delete_source_failure_leaves_no_orphan_link(home, tmp_path):
    spec = importlib.util.spec_from_file_location("secure_share_cli_review", PLUGIN / "cli.py")
    cli = importlib.util.module_from_spec(spec)
    sys.modules["secure_share_cli_review"] = cli
    spec.loader.exec_module(cli)
    real = tmp_path / "real.txt"
    real.write_text(PLANTED + "\n")
    link = tmp_path / "link.txt"
    os.symlink(real, link)
    out, err = io.StringIO(), io.StringIO()
    with redirect_stdout(out), redirect_stderr(err):
        rc = cli.main(["send", "--label", "x", "--from-file", str(link), "--delete-source", "--json"])
    assert PLANTED not in out.getvalue() + err.getvalue()
    pending = cli.core.list_items()
    assert rc == 0 or not pending, f"exit {rc} ({err.getvalue().strip()}) but {len(pending)} unreported live link(s)"


# ---------------------------------------------------------------------------------------------------------------
# F12 (replacement for the header) the page refuses to render inside a frame, and keeps the meta CSP


def test_page_frame_buster():
    js = (PLUGIN / "dashboard" / "app" / "app.js").read_text()
    head = js[:js.index("var BASE")]
    assert "window.top !== window.self" in head and "Open this link directly" in head
    assert "return" in head[head.index("window.top !== window.self"):]  # nothing else runs when framed
    assert "frame-ancestors 'none'" in (PLUGIN / "dashboard" / "app" / "index.html").read_text()
