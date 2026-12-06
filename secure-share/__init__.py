"""Secure Share (secure-share): no agent tools, hooks or prompt sections.

The logic is in ``secure_share_core.py``; the dashboard mounts ``dashboard/plugin_api.py`` and serves the
standalone page in ``dashboard/app/``; the agent uses the ``secure-share`` CLI. This module exists so the
agent's plugin loader recognises the folder instead of logging a load failure.
"""


def register(ctx):  # noqa: ARG001 - nothing to register
    return None
