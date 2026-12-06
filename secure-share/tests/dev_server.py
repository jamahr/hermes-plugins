"""Local harness: serves the page and the plugin router like the dashboard does, WITHOUT its auth gate.

    HERMES_HOME=<temp dir> python tests/dev_server.py [port]      # loopback only; for screenshots and manual poking

Dev-only switches (not part of the plugin): GET /_dev/auth/off makes /api/... answer 401 like a signed-out
dashboard; GET /login?next=/path signs back in and redirects. Always run it with a temporary HERMES_HOME.
"""
import importlib.util
import os
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent.parent
if not os.environ.get("HERMES_HOME") or Path(os.environ["HERMES_HOME"]).resolve() == (Path.home() / ".hermes").resolve():
    sys.exit("refusing to run: set HERMES_HOME to a temporary directory")


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    sys.modules[name] = mod
    spec.loader.exec_module(mod)
    return mod


core = load("secure_share_core_dev", HERE / "secure_share_core.py")  # also bootstraps the Hermes venv
api = load("secure_share_api_dev", HERE / "dashboard" / "plugin_api.py")
api._core = core

import uvicorn  # noqa: E402
from fastapi import FastAPI, Request  # noqa: E402
from fastapi.responses import FileResponse, JSONResponse, PlainTextResponse, RedirectResponse  # noqa: E402

STATE = {"signed_in": True}
PUBLIC_SUFFIXES = {".js", ".mjs", ".css", ".json", ".html", ".svg", ".png", ".jpg", ".gif", ".webp", ".ico", ".map"}

app = FastAPI()


@app.middleware("http")
async def dev_auth(request: Request, call_next):
    if request.url.path.startswith("/api/plugins/") and not STATE["signed_in"]:
        return JSONResponse({"login_url": "/login"}, status_code=401)
    return await call_next(request)


app.include_router(api.router, prefix="/api/plugins/secure-share")


@app.get("/dashboard-plugins/secure-share/{file_path:path}")
def asset(file_path: str):
    root = (HERE / "dashboard").resolve()
    target = (root / file_path).resolve()
    if not target.is_relative_to(root) or not target.is_file() or target.suffix not in PUBLIC_SUFFIXES:
        return PlainTextResponse("Not found", status_code=404)
    return FileResponse(target, headers={"Cache-Control": "no-store"})


@app.get("/_dev/framed")
def dev_framed():  # dev-only: the page inside a same-origin frame, to check the frame-buster
    from fastapi.responses import HTMLResponse

    link = core.create_ask("OpenAI API key", "env:OPENAI_API_KEY", overwrite=True)["url"].split("#", 1)[1]
    return HTMLResponse('<iframe width="400" height="400" src="/dashboard-plugins/secure-share/app/index.html#' + link + '"></iframe>')


@app.get("/_dev/auth/{mode}")
def dev_auth_toggle(mode: str):
    STATE["signed_in"] = mode != "off"
    return {"signed_in": STATE["signed_in"]}


@app.get("/login")
def login(next: str = "/"):
    STATE["signed_in"] = True
    return RedirectResponse(next if next.startswith("/") and not next.startswith("//") else "/")


if __name__ == "__main__":
    uvicorn.run(app, host="127.0.0.1", port=int(sys.argv[1]) if len(sys.argv) > 1 else 9822, log_level="warning")
