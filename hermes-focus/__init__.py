"""hermes-focus: nothing runs on the agent side.

The server half is ``dashboard/plugin_api.py`` (mounted by the Hermes dashboard) and the Desktop half is
``desktop/plugin.js``. This file exists so ``hermes plugins enable hermes-focus`` has a loadable plugin.
"""


def register(ctx):  # noqa: D401 - plugin entry point
    return None
