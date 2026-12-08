"""Run Hermes' own compression forward-chain step over a sessions database (used by the parity test in test_sessions.py).

usage: HERMES_AGENT_SRC=<checkout> python3 hermes_chain_probe.py <state.db>   ->  JSON {parent id: next id or null}
Run it with the Python that runs Hermes (it imports Hermes' persistence layer). Opens the database read-only."""
import json
import os
import sqlite3
import sys

sys.path.insert(0, os.environ["HERMES_AGENT_SRC"])
try:
    import hermes_bootstrap  # noqa: F401 - activates the managed dependencies, as every Hermes entry point does
except ImportError:
    pass
from persistence.sqlite.conversation._store import compression as c  # noqa: E402

con = sqlite3.connect("file:" + sys.argv[1] + "?mode=ro", uri=True)
con.row_factory = sqlite3.Row
out = {}
for (sid,) in con.execute("SELECT id FROM sessions").fetchall():
    row = con.execute(c._CHAIN_STEP_SQL, (sid,)).fetchone()
    out[sid] = row["id"] if row else None
print(json.dumps(out))
