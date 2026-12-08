"""Round 5: the findings of the fourth and fifth independent reviews (R4-B2, R4-S1, R4-S3, R5-S2).

Each test is Sol's repro; the renderer half (R4-B1, R4-S2, R4-N1, R4-N2) lives in tests/renderer/renderer.cjs. Transports are
always mocked: no test here calls a model."""
import json
import os
import stat as _stat
import zoneinfo

import pytest

import focus_core as core
from conftest import FAKE_SETTINGS, T0, write_settings

MAX = core.MAX_MS


def u(c, p):
    return f"{c.base}{p}"


def zone(monkeypatch, name):
    monkeypatch.setattr(core, "profile_tz", lambda: zoneinfo.ZoneInfo(name))


# ------------------------------------------------------------------ R4-B2: what the API accepts, it can read and correct
@pytest.mark.parametrize("zone_name", ["Pacific/Auckland", "Pacific/Kiritimati", "America/Los_Angeles", "UTC"])
def test_a_snooze_at_the_limit_is_readable_and_correctable_over_http_in_every_zone(client, monkeypatch, zone_name):
    """POST an existing chat with ``until = MAX_MS`` in Pacific/Auckland: the old build answered 201, then 500 state_corrupt on
    the next GET and on the corrective PATCH. Now either the request is a 400 with unchanged state or it can be read and fixed.
    (The instant is accepted: it is only an instant, and the profile zone has no say in it.)"""
    zone(monkeypatch, zone_name)
    r = client.post(u(client, "/desktop/items"), json={"id": "alpha", "status": "snoozed", "until": MAX})
    if r.status_code == 400:
        assert client.get(u(client, "/desktop/state")).json()["items"] == [], "refused: state unchanged"
        return
    assert r.status_code == 201, r.text
    st = client.get(u(client, "/desktop/state"))
    assert st.status_code == 200, st.text
    assert st.json()["items"][0]["until"] == MAX
    fix = client.patch(u(client, "/desktop/items/alpha"), json={"status": "waiting", "note": "corrected", "rev": st.json()["rev"]})
    assert fix.status_code == 200 and fix.json()["item"]["status"] == "waiting", fix.text
    assert client.get(u(client, "/desktop/state")).status_code == 200


def test_patching_an_existing_card_to_the_limit_is_readable_and_correctable(client, monkeypatch):
    zone(monkeypatch, "Pacific/Auckland")
    r = client.post(u(client, "/desktop/items"), json={"id": "alpha"})
    p = client.patch(u(client, "/desktop/items/alpha"), json={"status": "snoozed", "until": MAX, "rev": r.json()["rev"]})
    if p.status_code == 400:
        assert client.get(u(client, "/desktop/state")).json()["items"][0]["status"] == "now"
        return
    assert p.status_code == 200, p.text
    st = client.get(u(client, "/desktop/state"))
    assert st.status_code == 200 and st.json()["items"][0]["until"] == MAX
    assert client.patch(u(client, "/desktop/items/alpha"), json={"status": "now", "rev": st.json()["rev"]}).status_code == 200


def test_an_ordinary_snooze_and_an_ordinary_review_are_unaffected_in_a_zone_ahead_of_utc(client, monkeypatch):
    zone(monkeypatch, "Pacific/Auckland")
    assert client.post(u(client, "/desktop/items"), json={"id": "alpha", "status": "snoozed", "until": T0 + 3_600_000}).status_code == 201
    assert client.post(u(client, "/desktop/items"), json={"id": "bravo", "status": "backlog", "review": "2027-01-15"}).status_code == 201
    st = client.get(u(client, "/desktop/state"))
    assert st.status_code == 200 and {i["id"] for i in st.json()["items"]} == {"alpha", "bravo"}


def test_a_stored_instant_the_zone_cannot_show_as_a_day_never_makes_the_board_unreadable(db, env, monkeypatch):
    """Existing state (written by an earlier build, or by hand): every instant field at the limit is read as an instant."""
    zone(monkeypatch, "Pacific/Auckland")
    core.add_item({"id": "alpha"})
    path = env / "focus" / "state.json"
    st = json.loads(path.read_text())
    st["items"]["alpha"].update(status="snoozed", until=MAX, returned_at=MAX, moved_at=MAX, added_at=MAX)
    path.write_text(json.dumps(st))
    out = core.read_state()
    assert out["items"][0]["until"] == MAX
    core.patch_item("alpha", {"status": "waiting", "note": "back", "returned_at": None})  # and it can be corrected


def test_a_review_the_zone_cannot_show_as_a_day_is_still_corrupt_not_a_500(db, env, monkeypatch):
    """Only a civil day is judged against the zone: a persisted review at the limit stays a named state_corrupt in Auckland."""
    zone(monkeypatch, "Pacific/Auckland")
    core.add_item({"id": "alpha"})
    path = env / "focus" / "state.json"
    st = json.loads(path.read_text())
    st["items"]["alpha"].update(status="backlog", review=MAX)
    path.write_text(json.dumps(st))
    with pytest.raises(core.Refused) as e:
        core.read_state()
    assert e.value.code == "state_corrupt"


# ------------------------------------------------------------------ R4-S1: an unsupported route is refused before any summary handling
def _seed_label(client, monkeypatch):
    """A card with a current cached label, made over a route that is supported."""
    client.post(u(client, "/desktop/items"), json={"id": "alpha"})
    monkeypatch.setattr(core, "llm_call", lambda p: ("The quarterly plan.", {"model": "fake-model", "provider": "fake-provider"}))
    assert client.post(u(client, "/desktop/items/alpha/summarize"), json={}).status_code == 200


def _snapshot(env):
    return (env / "focus" / "state.json").read_bytes()


@pytest.mark.parametrize("force", [False, True])
def test_an_unsupported_route_never_returns_a_cached_label_and_never_touches_the_summary_state(client, env, summaries_on, fake_hermes, monkeypatch, force):
    """Sol's repro: cached label + synthetic ACP provider. Without ``force`` the old build answered 200 ``cached:true``; with
    it, the 409 came only after a lease, a transcript prompt and a ``summary_fail`` were written."""
    _seed_label(client, monkeypatch)
    before = _snapshot(env)
    sent = []
    monkeypatch.setattr(core, "llm_call", lambda p: sent.append(p) or ("x", {}))
    monkeypatch.setattr(core, "build_prompt", lambda *a, **k: (_ for _ in ()).throw(AssertionError("the transcript was read")))
    monkeypatch.setattr(core, "_route_type", lambda provider: "external_process")
    for body in ({"force": force}, {"force": force, "auto": True}):
        r = client.post(u(client, "/desktop/items/alpha/summarize"), json=body)
        assert r.status_code == 409 and r.json()["error"] == "summaries_unverifiable", r.text
    assert sent == [] and fake_hermes.resolved == [] and fake_hermes.dispatched == 0
    assert _snapshot(env) == before, "no lease, no generation bump, no failure record: the state file is byte-identical"
    assert core.summary_status(use_cache=False)["state"] == "unverifiable"


def test_a_supported_route_still_serves_the_cached_label_and_regenerates_on_force(client, summaries_on, monkeypatch):
    _seed_label(client, monkeypatch)  # control
    r = client.post(u(client, "/desktop/items/alpha/summarize"), json={})
    assert r.status_code == 200 and r.json()["cached"] is True
    assert client.post(u(client, "/desktop/items/alpha/summarize"), json={"force": True}).json()["cached"] is False


# ------------------------------------------------------------------ R4-S3: a reservation is not the completed action
def _fail_dir_sync(monkeypatch, which):
    real = os.fsync
    seen = {"dirs": 0}

    def flaky(fd):
        if _stat.S_ISDIR(os.fstat(fd).st_mode):
            seen["dirs"] += 1
            if seen["dirs"] == which:
                raise OSError(5, "I/O error")
        return real(fd)

    monkeypatch.setattr(os, "fsync", flaky)
    return lambda: monkeypatch.setattr(os, "fsync", real)


def test_a_failed_sync_of_the_reservation_neither_says_saved_nor_strands_a_lease(client, summaries_on, monkeypatch, db):
    """Sol's repro: only the directory fsync of the initial lease replacement fails. The old build answered 500
    committed_unconfirmed ("The change was saved") with zero model calls, no label and a persisted lease, so a retry said
    ``pending``. Now the call goes ahead and its own final write is acknowledged on its own."""
    client.post(u(client, "/desktop/items"), json={"id": "alpha"})
    calls = []
    monkeypatch.setattr(core, "llm_call", lambda p: calls.append(p) or ("The quarterly plan.", {"model": "fake-model"}))
    restore = _fail_dir_sync(monkeypatch, 1)  # the reservation is the first write
    r = client.post(u(client, "/desktop/items/alpha/summarize"), json={})
    restore()
    assert r.status_code == 200 and r.json()["summary"]["text"] == "The quarterly plan." and len(calls) == 1, r.text
    item = client.get(u(client, "/desktop/state")).json()["items"][0]
    assert item["summary"]["text"] == "The quarterly plan." and item["summarizing"] is False


def test_a_failed_sync_of_the_final_label_save_is_still_reported_as_saved_unconfirmed(client, summaries_on, monkeypatch, db):
    client.post(u(client, "/desktop/items"), json={"id": "alpha"})
    monkeypatch.setattr(core, "llm_call", lambda p: ("The quarterly plan.", {"model": "fake-model"}))
    restore = _fail_dir_sync(monkeypatch, 2)  # reservation fine, the label's own write is not confirmed durable
    r = client.post(u(client, "/desktop/items/alpha/summarize"), json={})
    restore()
    assert r.status_code == 500 and r.json()["error"] == "committed_unconfirmed"
    assert client.get(u(client, "/desktop/state")).json()["items"][0]["summary"]["text"] == "The quarterly plan.", "read-back shows the label IS stored"


def test_a_failed_sync_of_the_failure_record_still_answers_with_the_model_failure(client, summaries_on, monkeypatch, db):
    client.post(u(client, "/desktop/items"), json={"id": "alpha"})
    monkeypatch.setattr(core, "llm_call", lambda p: (_ for _ in ()).throw(RuntimeError("provider down")))
    restore = _fail_dir_sync(monkeypatch, 2)
    r = client.post(u(client, "/desktop/items/alpha/summarize"), json={})
    restore()
    assert r.status_code == 502 and r.json()["error"] == "summarize_failed", r.text


# ------------------------------------------------------------------ R5-S2: the final pre-send refusal is not a model failure
def test_a_refusal_at_the_final_route_check_releases_the_lease_and_starts_no_cooldown(client, env, summaries_on, fake_hermes, monkeypatch):
    """Sol's repro: an admitted route becomes an external-process adapter while the prompt is built. The final check refuses (409,
    zero sends); that must not write ``summary_fail`` (which stalled auto-summary with ``202 cooldown``) or leave a lease."""
    client.post(u(client, "/desktop/items"), json={"id": "alpha"})
    real_build = core.build_prompt

    def build_then_switch(*a, **k):
        out = real_build(*a, **k)
        monkeypatch.setattr(core, "_route_type", lambda provider: "external_process")
        return out

    monkeypatch.setattr(core, "build_prompt", build_then_switch)
    r = client.post(u(client, "/desktop/items/alpha/summarize"), json={"auto": True})
    assert r.status_code == 409 and r.json()["error"] == "summaries_unverifiable", r.text
    assert fake_hermes.dispatched == 0
    item = json.loads((env / "focus" / "state.json").read_text())["items"]["alpha"]
    assert "summary_fail" not in item and "summary_pending" not in item and "summary_job" not in item, item
    monkeypatch.setattr(core, "build_prompt", real_build)  # the supported route comes back: auto-summary runs at once
    monkeypatch.setattr(core, "_route_type", lambda provider: "api_key")
    fake_hermes.behaviour = "The quarterly plan"
    r = client.post(u(client, "/desktop/items/alpha/summarize"), json={"auto": True})
    assert r.status_code == 200 and r.json()["summary"]["text"] == "The quarterly plan", r.text
