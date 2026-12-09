#!/usr/bin/env python3
"""Serve the web viewer + API over an EXISTING store (no seeding): for screenshots of a migrated copy of the live store.

    python3 plugin/tests/serve_store.py PORT STORE_DIR [--projects-root ~/projects]

STORE_DIR must be a copy, never the live store: opening pages refreshes them (new versions when a source file changed).
The harness refuses a STORE_DIR under ~/.hermes.
"""
import argparse
import importlib.util
import os
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
PLUGIN = HERE.parent
sys.path.insert(0, str(PLUGIN))
ALLOWED_SUFFIXES = {".js", ".mjs", ".css", ".json", ".html", ".svg", ".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".woff2", ".woff", ".ttf", ".otf", ".map"}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("port", type=int)
    ap.add_argument("store")
    ap.add_argument("--projects-root", default=str(Path.home() / "projects"))
    a = ap.parse_args()
    store = Path(a.store).resolve()
    if not (store / "items").is_dir():
        raise SystemExit(f"{store} is not a store")
    if store.is_relative_to((Path.home() / ".hermes").resolve()):
        raise SystemExit("refusing a store under ~/.hermes: serve a copy outside it")
    os.environ["ARTIFACT_HUB_ROOT"] = str(store)
    os.environ["ARTIFACT_HUB_ALLOWED_ROOTS"] = a.projects_root
    os.environ["ARTIFACT_HUB_PUBLIC_BASE"] = f"http://127.0.0.1:{a.port}"
    spec = importlib.util.spec_from_file_location("artifact_hub_plugin_api", PLUGIN / "dashboard" / "plugin_api.py")
    api = importlib.util.module_from_spec(spec)
    sys.modules["artifact_hub_plugin_api"] = api
    spec.loader.exec_module(api)
    from fastapi import FastAPI
    from fastapi.responses import FileResponse, JSONResponse
    app = FastAPI()
    app.include_router(api.router, prefix="/api/plugins/artifact-hub")
    static = PLUGIN / "dashboard"

    @app.get("/dashboard-plugins/artifact-hub/{file_path:path}")
    def asset(file_path: str):
        base = static.resolve()
        target = (base / file_path).resolve()
        if not target.is_relative_to(base) or not target.is_file() or target.suffix.lower() not in ALLOWED_SUFFIXES:
            return JSONResponse({"detail": "Not found"}, status_code=404)
        return FileResponse(target, headers={"Cache-Control": "no-store"})

    print(f"READY port={a.port} store={store}", flush=True)
    import uvicorn
    uvicorn.run(app, host="127.0.0.1", port=a.port, log_level="warning")


if __name__ == "__main__":
    main()
