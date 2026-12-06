"""Bots (Hermes profiles) make links; the single dashboard (root home) completes them.

Layout under test: <root>/ (the dashboard's HERMES_HOME) and <root>/profiles/botA/ (the asking bot's HERMES_HOME).
The state folder is always <root>/secure-share/; every destination follows the item's recorded profile_home.
"""
import json
import os

import pytest

from conftest import PLANTED, assert_value_absent, split_url

PREFIX = "/api/plugins/secure-share"


@pytest.fixture
def tree(home, core, monkeypatch):
    """home is the root. Returns an object that switches the process between 'bot' and 'dashboard' homes."""
    bot = home / "profiles" / "botA"
    bot.mkdir(parents=True, mode=0o700)

    class T:
        root = home
        botA = bot

        @staticmethod
        def as_bot(path=bot):
            monkeypatch.setenv("HERMES_HOME", str(path))

        @staticmethod
        def as_dashboard():
            monkeypatch.setenv("HERMES_HOME", str(home))

    T.as_dashboard()
    return T


def post(api, route, **payload):
    return api.post(f"{PREFIX}/{route}", json=payload)


def items(core):
    return json.loads((core.state_dir() / "items.json").read_text())["items"]


def test_state_dir_is_the_root_for_every_profile(core, tree):
    tree.as_bot()
    assert core.state_dir() == tree.root / "secure-share"
    assert not (tree.botA / "secure-share").exists()
    tree.as_dashboard()
    assert core.state_dir() == tree.root / "secure-share"


def test_state_dir_env_override(core, tree, tmp_path, monkeypatch):
    elsewhere = tmp_path / "elsewhere"
    monkeypatch.setenv("SECURE_SHARE_STATE_DIR", str(elsewhere))
    tree.as_bot()
    assert core.state_dir() == elsewhere


def test_ask_from_bot_is_visible_to_the_dashboard_api(core, api, tree):
    tree.as_bot()
    a = core.create_ask("Bot key", "env:BOT_API_KEY", purpose="for the bot")
    assert a["dest_display"] == "Saved to the botA bot as BOT_API_KEY"
    iid, tok = split_url(a["url"])
    assert not (tree.botA / "secure-share").exists()
    tree.as_dashboard()  # the API runs with the root home
    r = post(api, "describe", id=iid, token=tok)
    assert r.status_code == 200
    body = r.json()
    assert body["state"] == "pending" and body["profile"] == "botA"
    assert body["dest_display"] == "Saved to the botA bot as BOT_API_KEY"
    it = items(core)[iid]
    assert it["profile_home"] == str(tree.botA) and it["profile"] == "botA"


def test_env_submit_writes_the_bots_env_not_the_roots(core, api, tree):
    tree.as_bot()
    a = core.create_ask("Bot key", "env:BOT_API_KEY")
    iid, tok = split_url(a["url"])
    tree.as_dashboard()
    before = dict(os.environ)
    r = post(api, "submit", id=iid, token=tok, value=PLANTED)
    assert r.status_code == 200 and PLANTED not in r.text
    assert r.json()["dest_display"] == "Saved to the botA bot as BOT_API_KEY"
    assert f"BOT_API_KEY=" in (tree.botA / ".env").read_text()
    assert PLANTED in (tree.botA / ".env").read_text()
    root_env = tree.root / ".env"
    assert not root_env.exists() or "BOT_API_KEY" not in root_env.read_text()
    assert "BOT_API_KEY" not in os.environ and dict(os.environ) == before  # the dashboard's environment is untouched
    assert core.hermes_home() == tree.root  # and so is its home
    assert_value_absent(tree.root / "secure-share", PLANTED)
    assert core.status(iid)["state"] == "received"


def test_env_ask_checks_the_bots_env_for_existing_values(core, tree):
    tree.as_bot()
    (tree.botA / ".env").write_text("BOT_API_KEY=old\n")
    with pytest.raises(core.ShareError) as e:
        core.create_ask("Bot key", "env:BOT_API_KEY")
    assert e.value.code == "exists"
    tree.as_dashboard()
    core.create_ask("Root key", "env:BOT_API_KEY")  # the root has no such value


def test_file_submit_goes_to_the_bots_secrets(core, api, tree):
    tree.as_bot()
    target = tree.botA / "secrets" / "token.txt"
    a = core.create_ask("Token", f"file:{target}")
    assert a["dest_display"] == "Saved to a private file for the botA bot (token.txt)"
    assert (tree.botA / "secrets").is_dir()
    iid, tok = split_url(a["url"])
    tree.as_dashboard()
    r = post(api, "submit", id=iid, token=tok, value=PLANTED)
    assert r.status_code == 200
    assert target.read_text() == PLANTED and oct(target.stat().st_mode & 0o777) == "0o600"
    assert not (tree.root / "secrets").exists()


def test_file_dest_must_be_in_the_askers_own_secrets(core, tree):
    tree.as_bot()
    with pytest.raises(core.ShareError) as e:
        core.create_ask("Token", f"file:{tree.root / 'secrets' / 'x.txt'}")  # the root's folder, not the bot's
    assert e.value.code == "bad_dest"
    tree.as_dashboard()
    with pytest.raises(core.ShareError):
        core.create_ask("Token", f"file:{tree.botA / 'secrets' / 'x.txt'}")  # and the reverse


def test_file_in_a_project_secrets_folder_still_works_from_a_bot(core, api, tree, tmp_path):
    proj = tmp_path / "projects" / "demo"
    proj.mkdir(parents=True)
    tree.as_bot()
    a = core.create_ask("Token", f"file:{proj}/secrets/t.txt")
    iid, tok = split_url(a["url"])
    tree.as_dashboard()
    assert post(api, "submit", id=iid, token=tok, value=PLANTED).status_code == 200
    assert (proj / "secrets" / "t.txt").read_text() == PLANTED


def test_login_submit_goes_to_the_bots_vault(core, api, tree):
    from agent.vault_store import VaultStore

    tree.as_bot()
    a = core.create_ask("Site", "login:https://example.com")
    assert a["dest_display"] == "Saved to the botA bot's password vault for example.com"
    iid, tok = split_url(a["url"])
    tree.as_dashboard()
    r = post(api, "submit", id=iid, token=tok, identifier="alex", password=PLANTED)
    assert r.status_code == 200 and PLANTED not in r.text
    bot_store = VaultStore(base_dir=tree.botA / "vault")
    (meta,) = bot_store.list_items()
    assert bot_store.resolve_secret(meta.id)["password"] == PLANTED
    assert not (tree.root / "vault").exists()


@pytest.mark.parametrize("dest", ["env:BOT_API_KEY", "file:SECRETS", "login:https://example.com"])
def test_tampered_profile_home_is_refused(core, api, tree, tmp_path, dest):
    outside = tmp_path / "x"
    (outside / "secrets").mkdir(parents=True)
    tree.as_bot()
    a = core.create_ask("Thing", dest.replace("SECRETS", str(tree.botA / "secrets" / "t.txt")))
    iid, tok = split_url(a["url"])
    tree.as_dashboard()
    for bad in (str(outside), "/tmp/x", str(tree.root / "profiles" / ".." / "profiles" / "botA"),
                str(tree.root / "profiles" / "nope"), str(tree.botA / "sub")):
        db = json.loads((core.state_dir() / "items.json").read_text())
        db["items"][iid]["profile_home"] = bad
        (core.state_dir() / "items.json").write_text(json.dumps(db))
        r = post(api, "submit", id=iid, token=tok, value=PLANTED, identifier="a", password=PLANTED)
        assert r.status_code >= 400 and PLANTED not in r.text, bad
        assert core.status(iid)["state"] == "pending"
    assert not (outside / ".env").exists() and not list((outside / "secrets").iterdir())
    assert not (tree.botA / ".env").exists() and not (tree.botA / "vault").exists()
    assert not (tree.botA / "secrets" / "t.txt").exists()


def test_symlinked_profile_dir_is_refused(core, tree, tmp_path):
    (tmp_path / "real").mkdir()
    (tree.root / "profiles" / "linked").symlink_to(tmp_path / "real")
    assert core.valid_profile_home(str(tree.root / "profiles" / "linked")) is None
    assert core.valid_profile_home(str(tree.botA)) == tree.botA
    assert core.valid_profile_home(str(tree.root)) == tree.root
    assert core.valid_profile_home(None) is None and core.valid_profile_home("relative") is None


def test_caller_outside_the_profile_tree_cannot_make_links(core, tree, tmp_path):
    stray = tmp_path / "stray"
    stray.mkdir()
    tree.as_bot(stray)
    with pytest.raises(core.ShareError) as e:
        core.create_ask("Key", "env:BOT_API_KEY")
    assert e.value.code == "bad_profile"
    with pytest.raises(core.ShareError):
        core.create_send("Key", PLANTED)


def test_send_from_bot_reveals_through_the_dashboard(core, api, tree):
    tree.as_bot()
    s = core.create_send("Pass", PLANTED, note="for you")
    iid, tok = split_url(s["url"])
    assert items(core)[iid]["profile"] == "botA"
    tree.as_dashboard()
    d = post(api, "describe", id=iid, token=tok)
    assert d.status_code == 200 and d.json()["profile"] == "botA" and PLANTED not in d.text
    r = post(api, "reveal", id=iid, token=tok)
    assert r.status_code == 200 and r.json()["value"] == PLANTED
    assert post(api, "reveal", id=iid, token=tok).status_code != 200
    tree.as_bot()
    assert core.status(iid)["state"] == "revealed"


def test_status_list_revoke_work_from_any_profile_with_a_profile_column(core, tree):
    tree.as_bot()
    a = core.create_ask("Bot key", "env:BOT_API_KEY")
    tree.as_dashboard()
    b = core.create_ask("Root key", "env:ROOT_API_KEY")
    for who in (tree.as_dashboard, tree.as_bot):
        who()
        rows = {r["id"]: r for r in core.list_items(include_all=True)}
        assert rows[a["id"]]["profile"] == "botA" and rows[b["id"]]["profile"] == "default"
        assert core.status(a["id"])["profile"] == "botA"
    tree.as_bot()
    assert core.revoke(b["id"])["state"] == "revoked"  # cross-profile management is by design (one owner)


def test_legacy_item_without_profile_home_uses_the_root(core, api, tree):
    a = core.create_ask("Old", "env:OLD_API_KEY")
    iid, tok = split_url(a["url"])
    db = json.loads((core.state_dir() / "items.json").read_text())
    db["items"][iid].pop("profile_home")
    db["items"][iid].pop("profile")
    (core.state_dir() / "items.json").write_text(json.dumps(db))
    assert core.status(iid)["profile"] == "default"
    assert post(api, "describe", id=iid, token=tok).json()["profile"] == "default"
    assert post(api, "submit", id=iid, token=tok, value=PLANTED).status_code == 200
    assert "OLD_API_KEY=" in (tree.root / ".env").read_text()
    assert not (tree.botA / ".env").exists()


def test_concurrent_submits_for_two_profiles_do_not_cross(core, api, tree):
    import threading

    tree.as_bot()
    a = core.create_ask("A", "env:KEY_FROM_BOT")
    tree.as_dashboard()
    b = core.create_ask("B", "env:KEY_FROM_ROOT")
    out = []

    def go(res, val):
        i, t = split_url(res["url"])
        out.append(post(api, "submit", id=i, token=t, value=val).status_code)

    ts = [threading.Thread(target=go, args=(a, "bot-val-1")), threading.Thread(target=go, args=(b, "root-val-1"))]
    [t.start() for t in ts]
    [t.join() for t in ts]
    assert out == [200, 200]
    assert "KEY_FROM_BOT=" in (tree.botA / ".env").read_text() and "KEY_FROM_ROOT" not in (tree.botA / ".env").read_text()
    assert "KEY_FROM_ROOT=" in (tree.root / ".env").read_text() and "KEY_FROM_BOT" not in (tree.root / ".env").read_text()
