"""Run in a subprocess by test_core.TestF4: render / publish one adversarial ~1 MiB document and print the seconds taken.
A quadratic pattern never finishes (the caller kills it at its timeout), which is how the old code fails.

    AH_PLUGIN_UNDER_TEST=<plugin dir> python3 timing_probe.py <kind>
"""
import os
import sys
import tempfile
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
tmp = Path(tempfile.mkdtemp(prefix="ah-probe-", dir=os.environ.get("TMPDIR")))
(tmp / "src").mkdir()
os.environ.update(HERMES_HOME=str(tmp / "home"), ARTIFACT_HUB_ROOT=str(tmp / "store"), ARTIFACT_HUB_ALLOWED_ROOTS=str(tmp / "src"),
                  ARTIFACT_HUB_NO_THUMBS="1")
from common import PLUGIN, render, storemod  # noqa: E402

N = 1024 * 1024
KINDS = {
    "img": "<img ", "style": "<style ", "head": "<head ", "url": "<style>a{b:url(", "urlq": "<style>a{b:url('", "title": "<title>",
    "div": "<div ", "quote": '<img src="', "link": "<link rel=stylesheet ", "closetag": "</b",
}
kind = sys.argv[1]
unit = KINDS[kind]
doc = ("<html><body>" + unit * (N // len(unit)) + "</body></html>").encode()
(tmp / "src").mkdir(exist_ok=True)
t0 = time.time()
html = render.compose(doc, "x", tmp / "src", base_href="/b/")
storemod.layout_of(doc)
storemod.extract_title(doc, "fallback")
render.inline_assets(doc.decode("utf-8", "replace"), tmp / "src")
print(f"{time.time() - t0:.3f}")
