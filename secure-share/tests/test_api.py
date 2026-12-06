"""HTTP API (the plugin router mounted like the dashboard does) and static page hygiene."""
import importlib.util
import json
import re
import sys
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from conftest import HERE, PLANTED, assert_value_absent, split_url

PREFIX = "/api/plugins/secure-share"
SEC_HEADERS = {"cache-control": "no-store", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer"}


def post(api, route, **body):
    return api.post(f"{PREFIX}/{route}", json=body)


def check_headers(r):
    for k, v in SEC_HEADERS.items():
        assert r.headers.get(k) == v, (k, r.headers.get(k))


def test_describe_ask_and_send_never_contain_value(api, core):
    a = core.create_ask("OpenAI key", "env:MY_TEST_KEY", purpose="for the bot")
    s = core.create_send("Pass", PLANTED, note="use at https://x")
    ia, ta = split_url(a["url"])
    is_, ts = split_url(s["url"])
    r = post(api, "describe", id=ia, token=ta)
    assert r.status_code == 200
    check_headers(r)
    assert r.json() == {"ok": True, "mode": "ask", "kind": "secret", "label": "OpenAI key", "purpose": "for the bot",
                        "dest_display": "Saved to Hermes as MY_TEST_KEY", "expires_at": a["expires_at"],
                        "state": "pending", "profile": "default"}
    r = post(api, "describe", id=is_, token=ts)
    assert r.json()["note"] == "use at https://x" and r.json()["mode"] == "send"
    assert PLANTED not in r.text


def test_generic_404_for_bad_token_and_unknown_id(api, core):
    a = core.create_ask("Key", "env:MY_TEST_KEY")
    ia, ta = split_url(a["url"])
    bodies = []
    for route in ("describe", "submit", "decline", "reveal"):
        for payload in ({"id": ia, "token": "bad"}, {"id": "AAAAAAAAAAAA", "token": ta}, {}, {"id": 5, "token": [1]}):
            r = api.post(f"{PREFIX}/{route}", json={**payload, "value": PLANTED})
            assert r.status_code == 404, (route, payload)
            check_headers(r)
            bodies.append(r.text)
            assert PLANTED not in r.text
    assert len(set(bodies)) == 1 and json.loads(bodies[0]) == {"ok": False, "code": "invalid", "message": "invalid"}
    r = api.post(f"{PREFIX}/describe", content=b"not json", headers={"Content-Type": "application/json"})
    assert r.status_code == 404


def test_submit_flow_over_http(api, core, home):
    a = core.create_ask("Key", "env:MY_TEST_KEY")
    ia, ta = split_url(a["url"])
    r = post(api, "submit", id=ia, token=ta, value=PLANTED + "\n")
    assert r.status_code == 200 and r.json() == {"ok": True, "dest_display": "Saved to Hermes as MY_TEST_KEY"}
    check_headers(r)
    from hermes_cli.config import load_env

    assert load_env()["MY_TEST_KEY"] == PLANTED
    r = post(api, "submit", id=ia, token=ta, value=PLANTED)  # second time
    assert r.status_code == 409 and r.json()["code"] == "not_pending" and PLANTED not in r.text
    assert post(api, "describe", id=ia, token=ta).json()["state"] == "received"
    assert_value_absent(home / "secure-share", PLANTED)


def test_login_submit_over_http(api, core, tmp_path, monkeypatch):
    from agent.vault_store import VaultStore

    store = VaultStore(base_dir=tmp_path / "vault")
    monkeypatch.setattr(core, "_vault_store", lambda: store)
    a = core.create_ask("Site", "login:https://example.com")
    ia, ta = split_url(a["url"])
    r = post(api, "submit", id=ia, token=ta, identifier="alex", password=PLANTED)
    assert r.status_code == 200 and PLANTED not in r.text
    (meta,) = store.list_items()
    assert store.resolve_secret(meta.id)["password"] == PLANTED


def test_submit_errors_never_echo_value(api, core, monkeypatch):
    import hermes_cli.config as cfg

    monkeypatch.setattr(cfg, "save_env_value_secure", lambda k, v: (_ for _ in ()).throw(RuntimeError(f"bad {v}")))
    a = core.create_ask("Key", "env:MY_TEST_KEY")
    ia, ta = split_url(a["url"])
    r = post(api, "submit", id=ia, token=ta, value=PLANTED)
    assert r.status_code == 500 and r.json()["code"] == "store_failed" and PLANTED not in r.text
    check_headers(r)
    assert post(api, "describe", id=ia, token=ta).json()["state"] == "pending"  # stays pending
    big = post(api, "submit", id=ia, token=ta, value="x" * 70_000)
    assert big.status_code == 413 and big.json()["code"] == "too_large"
    huge = api.post(f"{PREFIX}/submit", content=b'{"value":"' + b"y" * 300_000 + b'"}',
                    headers={"Content-Type": "application/json"})
    assert huge.status_code == 413
    for payload in ({"id": ia, "token": ta, "value": 123}, {"id": ia, "token": ta, "value": ["a"]}):
        r = api.post(f"{PREFIX}/submit", json=payload)
        assert r.status_code == 400 and r.json()["code"] == "bad_input"


def test_reveal_once_over_http(api, core, home):
    s = core.create_send("Pass", PLANTED)
    i, t = split_url(s["url"])
    r = post(api, "reveal", id=i, token=t)
    assert r.status_code == 200 and r.json() == {"ok": True, "value": PLANTED}
    check_headers(r)
    r2 = post(api, "reveal", id=i, token=t)
    assert r2.status_code == 409 and r2.json()["code"] == "already_revealed" and PLANTED not in r2.text
    assert post(api, "describe", id=i, token=t).json()["state"] == "revealed"
    assert not list((home / "secure-share" / "blobs").iterdir())
    assert_value_absent(home / "secure-share", PLANTED)


def test_five_bad_tokens_over_http_revoke(api, core, home):
    s = core.create_send("Pass", PLANTED)
    i, t = split_url(s["url"])
    for _ in range(5):
        assert post(api, "reveal", id=i, token="nope").status_code == 404
    assert core.status(i)["state"] == "revoked"
    assert not list((home / "secure-share" / "blobs").iterdir())
    r = post(api, "reveal", id=i, token=t)
    assert r.status_code == 409 and PLANTED not in r.text


def test_decline_over_http(api, core):
    a = core.create_ask("Key", "env:MY_TEST_KEY")
    i, t = split_url(a["url"])
    assert post(api, "decline", id=i, token=t).json() == {"ok": True, "state": "declined"}
    assert post(api, "describe", id=i, token=t).json()["state"] == "declined"


def test_unexpected_error_is_generic(api, core, monkeypatch):
    def explode(*a, **k):
        raise ValueError(f"leaky {PLANTED}")

    monkeypatch.setattr(core, "describe", explode)
    r = post(api, "describe", id="AAAAAAAAAAAA", token="x")
    assert r.status_code == 500 and PLANTED not in r.text and r.json()["code"] == "error"


def test_get_is_not_allowed(api):
    assert api.get(f"{PREFIX}/describe").status_code == 405


# ---- static page hygiene ----------------------------------------------------------------------------------------------

APP = HERE / "dashboard" / "app"


def test_page_csp_and_no_inline_code():
    html = (APP / "index.html").read_text()
    csp = re.search(r'http-equiv="Content-Security-Policy" content="([^"]+)"', html).group(1)
    assert csp == ("default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; "
                   "object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'")
    assert '<meta name="referrer" content="no-referrer">' in html
    assert all(re.search(r"\bsrc=", tag) for tag in re.findall(r"<script\b[^>]*>", html))
    assert not re.search(r"<script\b(?![^>]*\bsrc=)", html)
    assert not re.search(r"\son[a-z]+\s*=", html) and "style=" not in html and "<style" not in html


def test_js_is_safe_by_construction():
    js = (APP / "app.js").read_text()
    for bad in ("innerHTML", "outerHTML", "insertAdjacentHTML", "document.write", "eval(", "new Function", "localStorage",
                "setAttribute(\"style\"", "setAttribute('style'", "on" + "click="):
        assert bad not in js, bad
    assert "sessionStorage" in js and 'credentials: "same-origin"' in js and '"Content-Type": "application/json"' in js
    assert "split(\"/dashboard-plugins/\")[0]" in js


def test_plugin_shape():
    root = HERE
    assert (root / "plugin.yaml").read_text().count("name: secure-share") == 1
    manifest = json.loads((root / "dashboard" / "manifest.json").read_text())
    assert manifest["name"] == "secure-share" and manifest["api"] == "plugin_api.py" and manifest["tab"]["hidden"]
    assert (root / "dashboard" / "dist" / "index.js").exists()
    # nothing under app/ may carry data or server code (it is served publicly)
    for p in APP.rglob("*"):
        assert p.suffix in {"", ".html", ".js", ".css", ".svg", ".png"}, p
    assert "def register(ctx)" in (root / "__init__.py").read_text()
