"""Local harness: the artifact-hub router plus the static app, like the dashboard serves them, without its auth gate.

    python plugin/tests/dev_server.py PORT [--root DIR] [--static DIR] [--fake-jobs]

* API at   /api/plugins/artifact-hub/...            (no auth; 127.0.0.1 only)
* App at   /dashboard-plugins/artifact-hub/<file>   from <plugin>/dashboard, or --static DIR (a ``dashboard`` folder)
* --root   store root (default: a fresh temp dir). Fixtures are copied to <root>/seed/ and published on start.
* --fake-jobs  comment jobs reply "Done (fake)" and edit nothing (no model calls).
* --spaces-root DIR  also mounts a REAL hermes-spaces router (the plugin_api.py named by $ARTIFACT_HUB_TEST_SPACES_API,
  loaded by path under a private module name) at /api/plugins/hermes-spaces/, with its bot ask runner and approval-job
  runner replaced by fakes (no model calls). HERMES_SPACES_ROOT is DIR, which gets a COPY of the synthetic
  sample-space fixture (tests/fixtures/sample-space; override with $ARTIFACT_HUB_TEST_SPACE_SOURCE; the source Space is
  read, never written, and no other Space is ever copied). The copy gets one synthetic approval so the approve -> run -> receipt path can be driven.
Prints one JSON line starting with READY with the seeded ids and URLs.
"""
import argparse
import json
import os
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
PLUGIN = HERE.parent
ALLOWED_SUFFIXES = {".js", ".mjs", ".css", ".json", ".html", ".svg", ".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico",
                    ".woff2", ".woff", ".ttf", ".otf", ".map"}

SEEDS = [("explainer.html", "How a bill becomes law", "docs"), ("deck.html", "Q4 roadmap deck", None),
         ("chart.html", "Signups chart", "docs")]
# One multi-page deliverable (the 0.4.0 model): published with deliverable=, cover = the page named *walkthrough*.
WALKTHROUGH = ("Board walkthrough", ["00-walkthrough-cover.html", "01-ask.html", "02-risks.html", "03-plan.html"])

# A 14-page deliverable (a real board walkthrough has 14): pages 1 and 2 have long, near-identical titles that a truncated tab label cannot tell apart.
LONG_TITLE = "Long walkthrough"
LONG_PAGES = ["Board walkthrough: the situation in the sites we run today and what changes",
              "Board walkthrough: the situation in the sites we run today and what changes next year",
              "The ask", "Where the money goes", "Risks to the schedule", "Staffing the move", "Timeline",
              "What we need from the board", "Sites in the first wave", "Sites in the second wave", "Vendor contracts",
              "Open questions", "Decision record", "Appendix: numbers behind the plan"]
LONG_PAGE_HTML = """<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>{title}</title><meta name="viewport" content="width=device-width, initial-scale=1">
<style>html,body{{margin:0;font:20px/1.5 system-ui,sans-serif;color:#1c1b19;background:#fbfaf8}}header{{background:#1d4b7a;color:#fff;padding:10vh 8vw}}h1{{margin:0;font-size:2rem}}main{{padding:5vh 8vw}}</style>
</head><body><header><h1>{title}</h1></header><main><p>Page {n} of the long walkthrough.</p></main></body></html>
"""

SPACE_ID = "sample-space"
SPACE_SOURCE = Path(os.environ.get("ARTIFACT_HUB_TEST_SPACE_SOURCE") or HERE / "fixtures" / SPACE_ID)


def real_spaces_api():
    """Path of the hermes-spaces ``dashboard/plugin_api.py`` to mount, from ``ARTIFACT_HUB_TEST_SPACES_API`` (None when unset)."""
    env = os.environ.get("ARTIFACT_HUB_TEST_SPACES_API")
    return Path(env) if env and Path(env).is_file() else None


def mount_spaces(app, spaces_root: Path):
    """Mount the real hermes-spaces router on ``app`` against a disposable copy of one Space, with fake runners."""
    import copy
    import importlib.util
    import shutil
    import time

    spaces_api = real_spaces_api()
    if spaces_api is None:
        raise SystemExit("--spaces-root needs ARTIFACT_HUB_TEST_SPACES_API to point at a hermes-spaces dashboard/plugin_api.py")
    spaces_root = spaces_root.resolve()
    if SPACE_SOURCE.resolve() == spaces_root or SPACE_SOURCE.resolve().is_relative_to(spaces_root) or spaces_root.is_relative_to(SPACE_SOURCE.resolve()):
        raise SystemExit("--spaces-root must not overlap the Space source (read-only)")
    spaces_root.mkdir(parents=True, exist_ok=True)
    os.environ["HERMES_SPACES_ROOT"] = str(spaces_root)
    target = spaces_root / SPACE_ID
    if not target.exists():
        target.mkdir()
        for name in ("space.json", "brief.json", "artifact.html"):
            if (SPACE_SOURCE / name).is_file():
                shutil.copy2(SPACE_SOURCE / name, target / name)
        for name in ("data", "versions"):
            if (SPACE_SOURCE / name).is_dir():
                shutil.copytree(SPACE_SOURCE / name, target / name, symlinks=True)
        brief = json.loads((target / "brief.json").read_text())
        brief["items"] = [{"title": "Synthetic harness fix", "status": "warn", "detail": "Safe test fixture.", "fix_summary": "Fake repair",
                           "effort": "one minute", "approve": "I approve a fake local job. Change nothing."}]
        brief["decision"] = {"call": "act", "headline": "Test approval", "effort": "one minute", "cost_of_waiting": "None in this test"}
        (target / "brief.json").write_text(json.dumps(brief))

    name = "_artifact_hub_harness_hermes_spaces"
    spec = importlib.util.spec_from_file_location(name, spaces_api)
    api = importlib.util.module_from_spec(spec)
    sys.modules[name] = api  # before exec_module, as the dashboard loader does
    spec.loader.exec_module(api)

    def fake_ask(base, meta, path, record, prompt):
        try:
            record["state"] = "answering"
            for chunk in ("**Fake**", " ans", "wer"):
                record["answer"] += chunk
                api._write_json(path, record)
                time.sleep(0.8)
            record["state"] = "done"
            record["finished_at"] = time.time()
            api._write_json(path, record)
        finally:
            api._running.pop(base.name, None)

    def fake_job(base, meta, path, record, prompt, lease):
        try:
            record["state"] = "running"
            api._write_json(path, record)
            time.sleep(0.4)
            record.update(state="done", result="DONE: Fake job", finished_at=time.time())
            api._write_json(path, record)
        finally:
            os.close(lease)

    api._run_ask = fake_ask
    api._run_job = fake_job
    app.include_router(api.router, prefix="/api/plugins/hermes-spaces")

    @app.post("/__harness/spaces/reset")
    def reset_spaces():
        """Test-only: set aside the copy's asks/ and jobs/ (renamed, not deleted) so each journey starts with no approvals or answers."""
        moved = []
        fb = target / "feedback.jsonl"
        if fb.is_file():
            fb.rename(target / f"feedback.jsonl.{time.time_ns()}")
            moved.append("feedback.jsonl")
        for name in ("asks", "jobs"):
            d = target / name
            if d.is_dir():
                d.rename(target / f"{name}.{time.time_ns()}")
                moved.append(name)
        return {"ok": True, "moved": moved}

    @app.get("/__harness/spaces/feedback")
    def spaces_feedback_lines():
        """Test-only: the feedback log the copy has written (the journeys prove a write reached the file, or that a refusal wrote nothing)."""
        f = target / "feedback.jsonl"
        return {"lines": f.read_text().splitlines() if f.is_file() else [], "mode": (f.stat().st_mode & 0o777) if f.is_file() else None}

    return api


def build_app(root: Path, static: Path, port: int, fake_jobs: bool, spaces_root: Path | None = None):
    seed_dir = root / "seed"
    os.environ["ARTIFACT_HUB_ROOT"] = str(root)
    os.environ["ARTIFACT_HUB_ALLOWED_ROOTS"] = str(seed_dir)
    os.environ["ARTIFACT_HUB_PUBLIC_BASE"] = f"http://127.0.0.1:{port}"
    import importlib.util
    spec = importlib.util.spec_from_file_location("artifact_hub_plugin_api", PLUGIN / "dashboard" / "plugin_api.py")
    api = importlib.util.module_from_spec(spec)
    sys.modules["artifact_hub_plugin_api"] = api
    spec.loader.exec_module(api)
    from artifact_hub_core import jobs, store

    if fake_jobs:
        jobs.set_runner(jobs.fake_runner)

    import shutil
    import time
    seed_dir.mkdir(parents=True, exist_ok=True)
    shutil.copytree(HERE / "fixtures" / "assets", seed_dir / "assets", dirs_exist_ok=True)
    seeded = []
    s = store.get_store()
    # a 14-page deliverable goes in before everything else (oldest card): the page-switcher journey needs more pages than a tab strip holds
    (seed_dir / "long").mkdir(exist_ok=True)
    for i, ptitle in enumerate(LONG_PAGES):
        dst = seed_dir / "long" / f"{i:02d}-long-walkthrough.html"
        if not dst.exists():
            dst.write_text(LONG_PAGE_HTML.format(title=ptitle, n=i + 1), encoding="utf-8")
        s.publish(str(dst), origin={"session_id": "dev-long", "platform": "harness", "tool": "seed"}, deliverable=LONG_TITLE)
    time.sleep(1.2)
    # the walkthrough goes in next: it is the oldest card after that, so "the first card" in the journeys stays a one-page artifact
    wt_title, wt_files = WALKTHROUGH
    (seed_dir / "walkthrough").mkdir(exist_ok=True)
    for name in wt_files:
        dst = seed_dir / "walkthrough" / name
        if not dst.exists():
            shutil.copy2(HERE / "fixtures" / "walkthrough" / name, dst)
        s.publish(str(dst), origin={"session_id": "dev-walkthrough", "platform": "harness", "tool": "seed"}, deliverable=wt_title)
    wt = next(d for d in s.list_deliverables() if d["title"] == wt_title)
    deliverables = [{"id": wt["id"], "title": wt["title"], "pages": [p["id"] for p in wt["pages"]], "viewer_url": f"http://127.0.0.1:{port}/dashboard-plugins/artifact-hub/app/index.html#/d/{wt['id']}"}]

    time.sleep(1.2)  # timestamps are whole seconds: keep the walkthrough strictly older than the seeds below
    for name, title, project in SEEDS:
        dst = seed_dir / name
        if not dst.exists():
            shutil.copy2(HERE / "fixtures" / name, dst)
        # one session per seed: these are three separate deliverables (pages of one session + folder would group)
        meta, _ = s.publish(str(dst), title=title, project=project, origin={"session_id": "dev-" + name, "platform": "harness", "tool": "seed"})
        seeded.append({"id": meta["id"], "title": title, "viewer_url": f"http://127.0.0.1:{port}/dashboard-plugins/artifact-hub/app/index.html#/a/{meta['id']}"})
    from fastapi import FastAPI
    from fastapi.responses import FileResponse, JSONResponse
    app = FastAPI()
    app.include_router(api.router, prefix="/api/plugins/artifact-hub")
    if spaces_root:
        mount_spaces(app, spaces_root)

    @app.get("/dashboard-plugins/artifact-hub/{file_path:path}")
    def asset(file_path: str):
        base = static.resolve()
        target = (base / file_path).resolve()
        if not target.is_relative_to(base) or not target.is_file() or target.suffix.lower() not in ALLOWED_SUFFIXES:
            return JSONResponse({"detail": "Not found"}, status_code=404)
        return FileResponse(target, headers={"Cache-Control": "no-store, no-cache, must-revalidate"})

    app.state.deliverables = deliverables  # build_app keeps returning (app, seeded) for the other harness callers
    return app, seeded


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("port", type=int, nargs="?", default=9830)
    ap.add_argument("--root")
    ap.add_argument("--static")
    ap.add_argument("--fake-jobs", action="store_true")
    ap.add_argument("--spaces-root", help="mount the real hermes-spaces router on a disposable copy of the sample-space fixture in this dir")
    a = ap.parse_args()
    root = Path(a.root) if a.root else Path(tempfile.mkdtemp(prefix="ah-dev-", dir=os.environ.get("TMPDIR")))
    root.mkdir(parents=True, exist_ok=True)
    static = Path(a.static) if a.static else PLUGIN / "dashboard"
    # make the core importable by name for build_app's late import
    app, seeded = build_app(root, static, a.port, a.fake_jobs, Path(a.spaces_root) if a.spaces_root else None)
    print("READY " + json.dumps({"port": a.port, "root": str(root), "static": str(static), "fake_jobs": a.fake_jobs, "spaces_root": a.spaces_root,
                                 "api": f"http://127.0.0.1:{a.port}/api/plugins/artifact-hub", "items": seeded, "deliverables": app.state.deliverables}), flush=True)
    import uvicorn
    uvicorn.run(app, host="127.0.0.1", port=a.port, log_level="warning")


if __name__ == "__main__":
    main()
