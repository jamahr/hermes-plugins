"""Drives focus_core against Hermes' REAL resolver (tests/test_route_resolution.py runs it with the Python that runs Hermes).

usage: python route_driver.py '<scenario json>'   ->  one JSON line. Only the leaf transport (the OpenAI-client constructor) is
replaced by a recorder; ``resolve_provider_client`` is Hermes' own, wrapped in a spy. Nothing leaves the machine."""
import json
import os
import sys
import types

sc = json.loads(sys.argv[1])
os.environ.pop("PYTEST_CURRENT_TEST", None)
os.environ.update(sc["env"])
here = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(here, ".."))
sys.path.insert(0, os.environ["HERMES_AGENT_SRC"])
import hermes_bootstrap  # noqa: E402,F401
import agent.auxiliary_client as aux  # noqa: E402
import focus_core as core  # noqa: E402

rec = {"resolver_calls": [], "built": [], "sent": []}


class FakeOpenAI:
    def __init__(self, **kw):
        rec["built"].append(kw.get("base_url"))
        self.base_url, self.api_key = kw.get("base_url"), kw.get("api_key")
        outer = self

        class Completions:
            def create(self, **k):
                rec["sent"].append([outer.base_url, k.get("model")])
                msg = types.SimpleNamespace(content="Quarterly planning")
                return types.SimpleNamespace(model=k.get("model"), choices=[types.SimpleNamespace(message=msg)])

        self.chat = types.SimpleNamespace(completions=Completions())


aux._create_openai_client = lambda **kw: FakeOpenAI(**kw)

acp_events: list = []  # what the synthetic ACP session saw, in order: ("new",), ("set_model", id), ("prompt", text)
if sc.get("acp"):
    # A synthetic external-process (ACP) provider registered through Hermes' real registry and served by Hermes' real
    # ACPClient and resolver. Only the ACP session itself is stubbed: no subprocess, no network, no inference.
    import contextlib

    from agent.acp_client import ACPClient
    from providers import register_provider
    from providers.base import ProviderProfile

    mode = sc["acp"]["mode"]  # ok: offers and accepts the model; default_only: offers only another model; reject: offers it, refuses selection

    class QAClient(ACPClient):
        marker_base_url = "acp://qa"
        placeholder_model = "qa-default"

        @contextlib.contextmanager
        def _session(self, timeout_seconds, *, allow_file_requests=True):
            acp_events.append(["new"])
            offered = ["qa-default"] if mode == "default_only" else ["qa-default", "qa-chosen"]
            session = {"sessionId": "s1", "models": {"availableModels": [{"modelId": m} for m in offered]}}

            def request(method, params, **kw):
                if method == "session/set_model":
                    acp_events.append(["set_model", params["modelId"]])
                    if mode == "reject":
                        raise RuntimeError("selection refused")
                elif method == "session/prompt":
                    acp_events.append(["prompt", "(sent)"])
                    kw["text_parts"].append("Quarterly planning")
                return {}

            yield session, request

    register_provider(ProviderProfile(name="qa-acp", display_name="QA ACP", base_url="acp://qa", auth_type="external_process",
                                      process_command="sh", env_vars=()))
    ProviderProfile.create_client = lambda self, **kw: QAClient(**kw)
real_resolve = aux.resolve_provider_client


def spy(provider, model=None, *a, **kw):
    rec["resolver_calls"].append([provider, model])
    c, m = real_resolve(provider, model, *a, **kw)
    t = sc.get("tamper")
    if c is not None and t == "effective_provider":
        c._hermes_aux_effective_provider = "deepseek"
    elif c is not None and t == "backend_provider":
        c._hermes_aux_backend_provider = "deepseek"
    elif c is not None and t == "endpoint":
        c.base_url = "https://elsewhere.example/v1"
    return c, m


aux.resolve_provider_client = spy
out = {"steps": []}
if sc.get("probe_unwrapped"):
    c, m = real_resolve("main", "deepseek-flash", task="t")
    c2, _ = real_resolve("custom:auto", "deepseek-chat", task="t")
    out["main_base_url"] = str(c.base_url)
    out["custom_auto_tag"] = getattr(c2, "_hermes_aux_effective_provider", "")
    _, out["rewritten_model"] = real_resolve("deepseek", "deepseek-chat", task="t")
    rec["resolver_calls"].clear()
    rec["built"].clear()
if (sc.get("acp") or {}).get("call"):  # the raw Hermes path, bypassing focus_core: what the adapter does with a missing model
    c, m = real_resolve("qa-acp", "qa-chosen", task="t")
    r = c.chat.completions.create(model="qa-chosen", messages=[{"role": "user", "content": "x"}])
    out["acp_call"] = {"events": [list(e) for e in acp_events], "model": r.model}
    acp_events.clear()
for step in sc["steps"]:
    os.environ.update(step.get("env", {}))
    op = step["op"]
    if op == "state":
        out["steps"].append({"op": op, **core.summary_status()})
    elif op == "health":
        out["steps"].append({"op": op, **core.summary_status(use_cache=False)})
    elif op == "summarize":
        try:
            core.add_item({"id": "alpha"})
        except core.Refused:
            pass
        try:
            r = core.summarize("alpha", {"force": True})
            out["steps"].append({"op": op, "ok": True, "route": r["model"]["route"]})
        except core.Refused as exc:
            out["steps"].append({"op": op, "ok": False, "error": exc.code, "status": exc.status})
out.update(rec)
out["acp_events"] = acp_events
print("RESULT " + json.dumps(out))
