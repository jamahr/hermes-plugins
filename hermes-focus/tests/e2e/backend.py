"""Test host for the REAL plugin_api router, used by the live E2E.

Why: `hermes webapp` is served by the running gateway, whose environment cannot carry HERMES_FOCUS_STATE, so a write
through it would land in your real state file. This process mounts the same `dashboard/plugin_api.py` (same routes, same
core) under the same URL prefix, with HERMES_FOCUS_STATE pointing at a scratch file and HERMES_FOCUS_DB at a
throwaway synthetic state.db built next to it (tests/fixture_sessions.py). Playwright forwards
/api/plugins/hermes-focus/* here; the renderer itself stays real.

Opt in to your real sessions with FOCUS_E2E_REAL_SESSIONS=1: then the real state.db is opened read-only instead.

usage: python3 backend.py STATE_FILE PORT [REAL_MODEL_BUDGET]
"""
import importlib.util
import os
import sys
import time
from pathlib import Path

state, port = sys.argv[1], int(sys.argv[2])
budget = int(sys.argv[3]) if len(sys.argv) > 3 else 0
real = Path(os.environ.get("HERMES_HOME") or Path.home() / ".hermes") / "hermes-focus" / "state.json"
assert Path(state).resolve() != real.resolve(), "refusing to use the real state file"
os.environ["HERMES_FOCUS_STATE"] = state
root = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(root))
sys.path.insert(0, str(root / "tests"))
if os.environ.get("HERMES_AGENT_SRC"):
    sys.path.insert(0, os.environ["HERMES_AGENT_SRC"])

if os.environ.get("FOCUS_E2E_REAL_SESSIONS") == "1":
    print("MODE real sessions: reading the real state.db read-only", flush=True)
else:
    import fixture_sessions  # noqa: E402

    db = Path(state).parent / "state.db"
    if not db.exists():
        fixture_sessions.build(db)
    os.environ["HERMES_FOCUS_DB"] = str(db)
    print(f"MODE synthetic sessions: {db}", flush=True)

if budget:
    import hermes_bootstrap  # noqa: E402,F401 - activates the managed deps first (needed for the real model call)
import uvicorn  # noqa: E402
from fastapi import FastAPI  # noqa: E402

spec = importlib.util.spec_from_file_location("hermes_focus_plugin_api", root / "dashboard" / "plugin_api.py")
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
core = mod.core

real_calls = {"n": 0}
original = core.llm_call


def metered(prompt):
    if real_calls["n"] < budget:
        real_calls["n"] += 1
        text, info = original(prompt)
        print(f"REAL_MODEL_CALL {real_calls['n']}/{budget} model={info.get('model')} provider={info.get('provider')} text={text!r}", flush=True)
        return text, info
    time.sleep(float(os.environ.get("FOCUS_FAKE_DELAY", "0")))  # lets the E2E see "Summarizing…"
    real_calls["canned"] = real_calls.get("canned", 0) + 1
    title = prompt.split("\n", 1)[0].replace("Chat title: ", "").strip()
    return f"Recap of {title}"[:88], {"model": "mock", "provider": "mock"}


core.llm_call = metered
if not budget:  # canned mode: there is no Hermes here, so stand in for the one thing it supplies: a verified destination for the fake provider
    def canned_destination():
        r = core.summary_route()
        if r["state"] == "off":
            raise core.Refused("summaries_off", "Summaries are off. Nothing was sent.", 409)
        if not r["enabled"]:
            raise core._unverifiable(r["reason"] or "not a concrete provider")
        return {"provider": r["provider"], "model": r["model"], "endpoint": "https://canned.example", "verified": True}, None

    core.verified_destination = canned_destination
    core._route_type = lambda provider: "api_key"  # the route-type gate reads Hermes' registry, which has no fake provider
app = FastAPI()
app.include_router(mod.router, prefix="/api/plugins/hermes-focus")


@app.get("/__blank")  # a same-origin empty page, for the renderer tests (tests/renderer) that load plugin.js into it
def blank():
    from fastapi.responses import HTMLResponse

    return HTMLResponse("<!doctype html><title>hermes-focus renderer test</title><body></body>")

uvicorn.run(app, host="127.0.0.1", port=port, log_level="warning")
