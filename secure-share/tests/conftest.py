"""Shared fixtures. Every test runs against a temporary HERMES_HOME; nothing touches the real profile.

Use the Python from Hermes's prepared dependency environment (not the bare launcher
Python). Point PYTHONPATH at a pytest install if that environment does not have pytest:

    [HERMES_AGENT_ROOT=<hermes-agent checkout>] <Hermes dependency environment>/bin/python -m pytest -q -p no:cacheprovider tests
"""
import hashlib
import importlib.util
import os
import sys
from pathlib import Path

import pytest

HERMES_AGENT_ROOT = os.environ.get("HERMES_AGENT_ROOT") or str(Path.home() / ".hermes" / "hermes-agent")
sys.path.insert(0, HERMES_AGENT_ROOT)

HERE = Path(__file__).resolve().parent.parent
PLUGIN = HERE
REAL_HOME = Path.home() / ".hermes"
PLANTED = "PLANTED-9f3a!Zq7-secret/value=+x"  # distinctive: grepped for in every output, log and API body


def _fingerprint():
    """Hash of the real .env and the real vault listing, so the session can prove it never touched them."""
    out = {}
    env = REAL_HOME / ".env"
    out["env"] = hashlib.sha256(env.read_bytes()).hexdigest() if env.exists() else None
    vault = REAL_HOME / "vault"
    out["vault"] = sorted((p.name, p.stat().st_mtime_ns) for p in vault.iterdir()) if vault.is_dir() else None
    out["secure-share"] = (REAL_HOME / "secure-share").exists()
    return out


@pytest.fixture(scope="session", autouse=True)
def real_profile_untouched():
    before = _fingerprint()
    yield
    assert _fingerprint() == before, "a test touched the real ~/.hermes .env, vault or secure-share dir"


@pytest.fixture
def home(tmp_path, monkeypatch):
    h = tmp_path / "home"
    h.mkdir(mode=0o700)
    monkeypatch.setenv("HERMES_HOME", str(h))
    # CLI children already have dependencies via sys.executable. Keep Hermes from
    # selecting, repairing or syncing a PM environment (and uv cache) for each home.
    monkeypatch.setenv("HERMES_INSTALL_STATE_DIR", str(h / "install-state"))
    monkeypatch.setenv("HERMES_DISABLE_LAZY_INSTALLS", "1")
    monkeypatch.setenv("SECURE_SHARE_ROOT_HOME", str(h))  # pytest's tmp dir is under ~/.hermes: don't resolve the real root
    monkeypatch.setenv("SECURE_SHARE_BASE_URL", "https://hermes.example.test")
    monkeypatch.delenv("HERMES_REDACT_SECRETS", raising=False)
    return h


@pytest.fixture
def core(home, tmp_path):
    spec = importlib.util.spec_from_file_location("secure_share_core_test", HERE / "secure_share_core.py")
    mod = importlib.util.module_from_spec(spec)
    sys.modules["secure_share_core_test"] = mod
    spec.loader.exec_module(mod)
    proj = tmp_path / "projects"
    proj.mkdir()
    mod.EXTRA_FILE_ROOTS = (str(proj),)  # never the real projects folder
    return mod


@pytest.fixture
def api(core):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    spec = importlib.util.spec_from_file_location("secure_share_api_test", HERE / "dashboard" / "plugin_api.py")
    mod = importlib.util.module_from_spec(spec)
    sys.modules["secure_share_api_test"] = mod
    spec.loader.exec_module(mod)
    mod._core = core  # share the fixture's core so monkeypatches apply
    app = FastAPI()
    app.include_router(mod.router, prefix="/api/plugins/secure-share")
    return TestClient(app)


def split_url(url):
    frag = url.split("#", 1)[1]
    item_id, token = frag.split(".", 1)
    return item_id, token


def every_file_text(root: Path, skip=()):
    """Yield (path, bytes) for each regular file under root, skipping the given paths (the intended destinations)."""
    skip = {Path(s) for s in skip}
    for p in root.rglob("*"):
        if p.is_file() and p not in skip:
            yield p, p.read_bytes()


def assert_value_absent(root: Path, value: str, skip=()):
    needle = value.encode()
    hits = [str(p.relative_to(root)) for p, data in every_file_text(root, skip) if needle in data]
    assert not hits, f"planted value found in: {hits}"
