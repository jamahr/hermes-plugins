"""R2: summaries are sent only to a destination Hermes' own resolver, run for real, confirms.

``route_driver.py`` runs focus_core against Hermes' actual ``resolve_provider_client`` (from ``HERMES_AGENT_SRC``, under
``HERMES_PYTHON``) in a throwaway home whose MAIN provider differs from the one under test; only the leaf transport (the
OpenAI-client constructor) is a recorder. Every refused spelling must cause zero resolver calls, zero constructed clients and
zero requests."""
import json
import os
import subprocess
from pathlib import Path

import pytest

from conftest import write_settings

HERE = Path(__file__).resolve().parent
SRC = os.environ.get("HERMES_AGENT_SRC")
PY = os.environ.get("HERMES_PYTHON", "python3")
pytestmark = pytest.mark.skipif(not SRC or not os.path.isdir(SRC), reason="HERMES_AGENT_SRC not set: Hermes' own resolver is needed")


@pytest.fixture
def drive(env, db):
    home = env / "home"
    home.mkdir(parents=True, exist_ok=True)
    (home / "config.yaml").write_text("model:\n  provider: deepseek\n  default: deepseek-chat\n")  # the MAIN provider is not the one under test

    def run(provider, model, steps, tamper=None, probe=False, extra_env=None, acp=None):
        write_settings(env, {"summaries": "on", "summary_provider": provider, "summary_model": model})
        e = {"HERMES_AGENT_SRC": SRC, "HERMES_HOME": str(home), "HERMES_FOCUS_STATE": str(env / "focus" / "state.json"),
             "HERMES_FOCUS_DB": str(env / "state.db"), "DEEPSEEK_API_KEY": "sk-fake-main-provider-key", "OPENAI_API_KEY": "sk-fake-other-provider-key"}
        e.update(extra_env or {})
        sc = {"env": e, "steps": steps, "tamper": tamper, "probe_unwrapped": probe, "acp": acp}
        base = {k: v for k, v in os.environ.items() if k not in ("DEEPSEEK_BASE_URL", "OPENAI_BASE_URL", "PYTEST_CURRENT_TEST")}
        r = subprocess.run([PY, str(HERE / "route_driver.py"), json.dumps(sc)], capture_output=True, text=True, timeout=100, env=base)
        lines = [ln for ln in r.stdout.splitlines() if ln.startswith("RESULT ")]
        assert lines, f"the driver produced no result:\n{r.stdout[-1500:]}\n{r.stderr[-1500:]}"
        return json.loads(lines[-1][7:])

    return run


ALL = [{"op": "summarize"}, {"op": "state"}, {"op": "health"}]
REFUSED = ["main", "MAIN", " main", "main ", "auto", "custom:auto", "custom:deepseek", "custom:main", "custom:", "custom", "moa", "codex", "DeepSeek",
           "openai api", "deepseek\n", "default"]


@pytest.mark.parametrize("alias", REFUSED, ids=lambda a: repr(a))
def test_refused_aliases_reach_no_resolver_and_no_transport(drive, alias):
    """Sol's repros: with ``main`` Hermes' resolver picks the main provider; ``custom:auto`` normalises to ``auto``."""
    out = drive(alias, "deepseek-flash", ALL)
    summarize, state, health = out["steps"]
    assert summarize["ok"] is False and summarize["error"] == "summaries_unverifiable" and summarize["status"] == 409
    for st in (state, health):
        assert st["enabled"] is False and st["state"] == "unverifiable" and "destination" not in st
    assert out["resolver_calls"] == [] and out["built"] == [] and out["sent"] == [], "nothing was resolved, built or sent"


def test_the_resolver_would_have_sent_these_to_another_provider(drive):
    """Why the refusal matters: Hermes' real resolver turns ``main`` into the main provider and ``custom:auto`` into the automatic branch."""
    out = drive("openai-api", "gpt-fake-mini", [], probe=True)
    assert "deepseek" in out["main_base_url"] and out["custom_auto_tag"] == "deepseek" and out["rewritten_model"] != "deepseek-chat"


def test_a_concrete_provider_is_verified_and_receives_the_request(drive):
    out = drive("openai-api", "gpt-fake-mini", ALL)
    summarize, state, health = out["steps"]
    dest = {"provider": "openai-api", "model": "gpt-fake-mini", "endpoint": "https://api.openai.com", "verified": True}
    assert summarize["ok"] is True and summarize["route"] == dest
    assert state["enabled"] is True and state["destination"] == dest and health["destination"] == dest, "state, health and dispatch report one destination"
    assert out["sent"] == [["https://api.openai.com/v1", "gpt-fake-mini"]], "exactly one request, to the approved provider's endpoint"
    assert all(c == ["openai-api", "gpt-fake-mini"] for c in out["resolver_calls"])


def test_a_model_the_resolver_rewrites_is_refused(drive):
    out = drive("deepseek", "deepseek-chat", ALL)  # Hermes answers with a different model name for this one
    assert out["steps"][0]["error"] == "summaries_unverifiable" and out["sent"] == []


@pytest.mark.parametrize("tamper", ["effective_provider", "backend_provider", "endpoint"])
def test_a_client_that_does_not_report_the_approved_route_is_refused(drive, tamper):
    out = drive("openai-api", "gpt-fake-mini", ALL, tamper=tamper)
    assert out["steps"][0]["error"] == "summaries_unverifiable" and out["steps"][1]["enabled"] is False and out["sent"] == []


def test_a_provider_whose_route_cannot_be_attested_is_refused(drive):
    out = drive("some-unregistered-provider", "m", ALL)
    assert out["steps"][0]["error"] == "summaries_unverifiable" and out["sent"] == []


def test_a_reconfigured_endpoint_is_never_shown_from_a_stale_cache(drive):
    steps = [{"op": "state"}, {"op": "state", "env": {"OPENAI_BASE_URL": "https://gateway.example/v1"}}, {"op": "health"}, {"op": "summarize"}]
    out = drive("openai-api", "gpt-fake-mini", steps)
    first, second, health, summarize = out["steps"]
    assert first["destination"]["endpoint"] == "https://api.openai.com"
    assert second["destination"]["endpoint"] == "https://gateway.example" and health["destination"]["endpoint"] == "https://gateway.example"
    assert summarize["ok"] is True and out["sent"][-1][0] == "https://gateway.example/v1"


@pytest.mark.parametrize("mode", ["ok", "default_only", "reject"])
def test_an_external_process_provider_is_refused_before_anything_is_resolved_or_prompted(drive, mode):
    """B2 (review 3): an ACP adapter echoes the requested model whatever it really ran, and Hermes' ACP client sends the
    prompt even when the model is missing or its selection failed. ``acp://qa`` is a marker, not a measured endpoint.
    Whatever the session offers, nothing is resolved, started or prompted, and /health, state and dispatch all refuse."""
    out = drive("qa-acp", "qa-chosen", ALL, acp={"mode": mode})
    summarize, state, health = out["steps"]
    assert summarize["ok"] is False and summarize["error"] == "summaries_unverifiable" and summarize["status"] == 409
    for st in (state, health):
        assert st["enabled"] is False and st["state"] == "unverifiable" and "destination" not in st
    assert out["resolver_calls"] == [], "an unsupported route type is refused before a client is resolved"
    assert out["acp_events"] == [], "no ACP session was started, no model selected and no prompt sent"
    assert out["built"] == [] and out["sent"] == []


def test_the_synthetic_acp_adapter_really_would_prompt_without_the_model(drive):
    """Why the refusal matters (Sol's probes against Hermes' real ``ACPClient``): the prompt goes out after a rejected
    selection and after an unavailable model, and the completion still names the requested model."""
    seen = {}
    for mode in ("ok", "default_only", "reject"):
        out = drive("qa-acp", "qa-chosen", [], acp={"mode": mode, "call": True})
        seen[mode] = out["acp_call"]
    assert seen["ok"]["events"] == [["new"], ["set_model", "qa-chosen"], ["prompt", "(sent)"]]
    assert seen["default_only"]["events"] == [["new"], ["prompt", "(sent)"]]
    assert seen["reject"]["events"] == [["new"], ["set_model", "qa-chosen"], ["prompt", "(sent)"]]
    assert all(v["model"] == "qa-chosen" for v in seen.values()), "the completion echoes the request in every case"
