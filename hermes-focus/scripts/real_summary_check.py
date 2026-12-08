"""One real summary through the plugin's own code path (not pytest: Hermes refuses real auth under pytest).

Usage: HERMES_AGENT_SRC=<hermes-agent checkout> HERMES_FOCUS_DB=<a state.db> python scripts/real_summary_check.py [session-id]
Run it with the Python that runs Hermes. Needs summaries turned on in $HERMES_HOME/hermes-focus/settings.json (it refuses and
sends nothing otherwise). External-process / ACP adapters are always refused in 0.1.0. Reads the state.db read-only (the title and messages of ONE chat are sent to the approved provider and
model, see the README), writes only a scratch state file, and spends exactly one model call. Point HERMES_FOCUS_DB at a throwaway
database (tests/fixture_sessions.py builds one) to keep real chat text out of the call. The output shows the approved provider
and model, the destination Hermes resolved (not independently attested), and what the response reported; it exits non-zero when they disagree.
"""
import json
import os
import sys
import tempfile

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
if os.environ.get("HERMES_AGENT_SRC"):
    sys.path.insert(0, os.environ["HERMES_AGENT_SRC"])
os.environ["HERMES_FOCUS_STATE"] = os.path.join(tempfile.mkdtemp(prefix="focus-real-"), "state.json")

import hermes_bootstrap  # noqa: E402,F401 - what every Hermes entry point imports first (activates the managed deps)
import focus_core as core  # noqa: E402

sid = sys.argv[1] if len(sys.argv) > 1 else core.list_sessions("", 1)["sessions"][0]["id"]
status = core.summary_status(use_cache=False)
if status["state"] != "on":
    sys.exit("summaries are " + status["state"] + " (" + str(status["reason"]) + "): nothing was sent")
core.add_item({"id": sid})
out = core.summarize(sid, {})
sent_to = out["model"]["route"]
report = {"state": status["state"], "session": sid, "summary": out["summary"]["text"], "chars": len(out["summary"]["text"]), "approved": {"provider": status["provider"], "model": status["model"]},
          "resolved_destination": status["destination"], "sent_to": sent_to, "model_reported_by_response": out["model"]["model"]}
print(json.dumps(report, indent=1))
ok = (sent_to == status["destination"] and sent_to["provider"] == status["provider"] and sent_to["model"] == status["model"]
      and out["model"]["model"] == status["model"])
sys.exit(0 if ok else 3)
