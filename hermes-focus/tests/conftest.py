import importlib.util
import json
import os
import sqlite3
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
if os.environ.get("HERMES_AGENT_SRC"):  # optional: lets tests import Hermes' own modules (hermes_constants); nothing needs it
    sys.path.insert(0, os.environ["HERMES_AGENT_SRC"])

import focus_core as core  # noqa: E402

sys.modules["hermes_focus_core"] = core  # the route module loads the core under this name: share one instance

T0 = 1_800_000_000_000  # a fixed "now" (ms)

SCHEMA = """
CREATE TABLE sessions (
  id TEXT PRIMARY KEY, source TEXT NOT NULL, model_config TEXT, parent_session_id TEXT,
  started_at REAL NOT NULL, ended_at REAL, end_reason TEXT, message_count INTEGER DEFAULT 0,
  title TEXT, archived INTEGER NOT NULL DEFAULT 0, hidden INTEGER NOT NULL DEFAULT 0);
CREATE TABLE messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, role TEXT NOT NULL, content TEXT,
  timestamp REAL NOT NULL, _compressed_summary INTEGER NOT NULL DEFAULT 0);
"""


class FakeDb:
    def __init__(self, path: Path):
        self.path = path
        con = sqlite3.connect(path)
        con.executescript(SCHEMA)
        con.commit()
        con.close()

    def session(self, sid, source="desktop", title=None, parent=None, end_reason=None, started=1000.0, mc=None,
                hidden=0, archived=0):
        con = sqlite3.connect(self.path)
        con.execute("INSERT INTO sessions(id,source,model_config,parent_session_id,started_at,end_reason,title,hidden,archived) "
                    "VALUES (?,?,?,?,?,?,?,?,?)", (sid, source, mc, parent, started, end_reason, title, hidden, archived))
        con.commit()
        con.close()
        return sid

    def msg(self, sid, role, content, ts, summary=0):
        con = sqlite3.connect(self.path)
        con.execute("INSERT INTO messages(session_id,role,content,timestamp,_compressed_summary) VALUES (?,?,?,?,?)",
                    (sid, role, content, ts, summary))
        con.commit()
        con.close()


@pytest.fixture
def clock(monkeypatch):
    t = {"now": T0}
    monkeypatch.setattr(core, "now_ms", lambda: t["now"])
    return t


FAKE_SETTINGS = {"summaries": "on", "summary_provider": "fake-provider", "summary_model": "fake-small-model"}


def write_settings(env, data):
    """Write the plugin settings file of the test home (a dict, or raw text for the malformed cases)."""
    p = env / "home" / "hermes-focus" / "settings.json"
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(data if isinstance(data, str) else json.dumps(data))
    return p


@pytest.fixture
def env(tmp_path, monkeypatch, clock):
    import datetime
    import zoneinfo

    monkeypatch.setenv("HERMES_FOCUS_STATE", str(tmp_path / "focus" / "state.json"))
    monkeypatch.setenv("HERMES_FOCUS_DB", str(tmp_path / "state.db"))
    monkeypatch.setenv("HERMES_HOME", str(tmp_path / "home"))
    monkeypatch.setattr(core, "profile_tz", lambda: zoneinfo.ZoneInfo("UTC"))  # tests that care about zones set their own
    return tmp_path


@pytest.fixture
def summaries_on(env, monkeypatch):
    """Summaries enabled for a fake provider and model (the transport is always mocked). The fake provider is a key-and-endpoint
    provider as far as the route-type gate is concerned (the gate reads Hermes' registry, which has no such provider here)."""
    monkeypatch.setattr(core, "_route_type", lambda provider: "api_key")
    return write_settings(env, FAKE_SETTINGS)


@pytest.fixture
def db(env):
    d = FakeDb(env / "state.db")
    # five ordinary chats, activity in seconds (core multiplies by 1000)
    for i, name in enumerate(["alpha", "bravo", "charlie", "delta", "echo"]):
        d.session(name, title=f"Chat {name}", started=T0 / 1000 - 90_000 + i)
        d.msg(name, "user", f"hello {name}", T0 / 1000 - 10_000 + i * 100)
        d.msg(name, "assistant", f"hi {name}", T0 / 1000 - 9_990 + i * 100)
    return d


def api_client():
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    spec = importlib.util.spec_from_file_location("hermes_focus_plugin_api", ROOT / "dashboard" / "plugin_api.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    app = FastAPI()
    app.include_router(mod.router, prefix="/api/plugins/hermes-focus")
    return TestClient(app), mod


@pytest.fixture
def client(db):
    c, mod = api_client()
    c.base = "/api/plugins/hermes-focus"
    c.mod = mod
    return c


class FakeHermes:
    """A stand-in for ``agent.auxiliary_client`` that records every way a request could leave the plugin.

    ``resolved`` lists each (provider, model) the plugin asked to resolve; ``sent`` each request actually sent through a
    resolved client; ``other`` any use of the fallback-capable ``call_llm``, which would send to a provider nobody
    approved when the primary fails. ``behaviour`` decides what a send does: a callable, or text to return."""

    def __init__(self):
        import types

        self.resolved, self.sent, self.other = [], [], []
        self.behaviour = "A fine label"
        self.resolve_model = None  # answer with a different model than asked
        self.resolve_none = False
        outer = self

        class Completions:
            def create(self, **kw):
                outer.sent.append(kw)
                b = outer.behaviour
                if callable(b):
                    b = b(kw)
                msg = b if isinstance(b, types.SimpleNamespace) else types.SimpleNamespace(content=b)
                return types.SimpleNamespace(model=kw.get("model"), choices=[types.SimpleNamespace(message=msg)])

        class Client:
            base_url = "https://user:secret@fake.example/v1?token=abc"
            chat = types.SimpleNamespace(completions=Completions())

        self.Client = Client

        def resolve_provider_client(provider, model=None, **kw):
            self.resolved.append((provider, model))
            if self.resolve_none:
                return None, None
            return Client(), self.resolve_model or model

        def call_llm(**kw):  # the fallback-capable path: must never be used
            self.other.append(("call_llm", kw.get("provider"), kw.get("model")))
            raise AssertionError("call_llm (fallback-capable) must not be used")

        mod = types.ModuleType("agent.auxiliary_client")
        mod.resolve_provider_client, mod.call_llm = resolve_provider_client, call_llm
        mod._normalize_aux_provider = lambda p: (p or "auto").strip().lower()  # the real one also maps main/custom:*/aliases; tests/test_route_resolution.py uses it
        mod.extract_content_or_reasoning = lambda r: self.other.append(("extract", None, None)) or ""
        self.module = mod

    @property
    def dispatched(self):
        return len(self.sent) + len(self.other)


@pytest.fixture
def fake_hermes(monkeypatch):
    import types

    f = FakeHermes()
    monkeypatch.setitem(sys.modules, "agent", types.ModuleType("agent"))
    monkeypatch.setitem(sys.modules, "agent.auxiliary_client", f.module)
    monkeypatch.setattr(core, "_route_type", lambda provider: "api_key")  # a key-and-endpoint provider, the only kind that is attested
    monkeypatch.setattr(core, "_expected_endpoint", lambda provider: "https://fake.example/v1")  # what Hermes' registry would say for the fake provider
    f.expected = "https://fake.example/v1"
    return f
