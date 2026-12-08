"""Package hygiene: manifests agree, plugin.js parses, the CSS uses theme variables, no network or eval in the UI."""
import json
import re
import shutil
import subprocess
from pathlib import Path

import pytest

import focus_core as core

ROOT = Path(__file__).resolve().parent.parent
NODE = shutil.which("node")  # on PATH; the syntax check is skipped, with a stated reason, when node is absent


def yaml_fields(text):
    out = {}
    for line in text.splitlines():
        m = re.match(r"^([a-z_]+):\s*(.*)$", line)
        if m:
            out[m.group(1)] = m.group(2).strip().strip('"')
    return out


def test_plugin_yaml_and_manifest_agree():
    y = yaml_fields((ROOT / "plugin.yaml").read_text())
    m = json.loads((ROOT / "dashboard" / "manifest.json").read_text())
    assert y["name"] == "hermes-focus" == m["name"]
    assert y["version"] == m["version"] == core.VERSION
    assert y["kind"] == "standalone" and y["manifest_version"] == "2"
    assert m["api"] == "plugin_api.py" and (ROOT / "dashboard" / m["api"]).is_file()
    assert (ROOT / "dashboard" / m["entry"]).is_file(), "the dashboard loader injects manifest.entry for every listed plugin"
    assert (ROOT / "__init__.py").is_file() and (ROOT / "desktop" / "plugin.js").is_file()


def test_dashboard_entry_is_a_no_op_with_no_code_and_no_data():
    entry = (ROOT / "dashboard" / "dist" / "index.js").read_text()
    code = "\n".join(line for line in entry.splitlines() if not line.strip().startswith("//") and line.strip())
    assert code == "", "the shipped dashboard entry must hold comments only: " + code[:200]


def test_plugin_yaml_parses_with_a_real_yaml_parser():
    yaml = pytest.importorskip("yaml")
    data = yaml.safe_load((ROOT / "plugin.yaml").read_text())
    assert data["name"] == "hermes-focus" and data["provides_tools"] == [] and isinstance(data["tags"], list)


@pytest.mark.skipif(not NODE, reason="node is not on PATH (needed only for this syntax check)")
def test_plugin_js_is_valid_esm(tmp_path):
    f = tmp_path / "plugin.mjs"
    f.write_text((ROOT / "desktop" / "plugin.js").read_text())
    r = subprocess.run([NODE, "--check", str(f)], capture_output=True, text=True)
    assert r.returncode == 0, r.stderr


def test_ui_source_rules():
    js = (ROOT / "desktop" / "plugin.js").read_text()
    assert "@hermes/plugin-sdk" in js and "PANES_AREA" in js and "PALETTE_AREA" in js and "SESSION_ROW_AREAS" in js
    for banned in ("eval(", "new Function(", "document.write(", "fetch(", "XMLHttpRequest", "draggable=", "ondragstart", "dataTransfer", "DOMParser"):
        assert banned not in js, banned  # REST only through ctx.rest; pointer events only (no HTML5 DnD)
    css = js[js.index("const CSS_TEXT"):js.index("\n`\n") if "\n`\n" in js else None]
    colours = set(re.findall(r"#[0-9a-fA-F]{3,8}\b", css))
    # only the toast (a fixed dark chip in both themes), the primary button text and traffic of white overlays use literals
    assert colours <= {"#232329", "#34343d", "#f3f3f7", "#fff", "#000"}, colours
    assert "var(--ui-accent)" in css and "var(--ui-text-primary)" in css and "prefers-reduced-motion" in css


def test_no_hardcoded_real_state_path_outside_core():
    for p in (ROOT / "dashboard" / "plugin_api.py", ROOT / "desktop" / "plugin.js"):
        assert "hermes-focus/state.json" not in p.read_text()


def test_the_declared_floor_is_the_first_release_with_the_activation_epoch_hook():
    """F9: v0.22.6 is the lowest Hermes tag whose Desktop SDK exports useGatewayActivationEpoch (v0.22.5 and earlier do not)."""
    text = (ROOT / "plugin.yaml").read_text()
    assert 'requires_hermes: ">=0.22.6"' in text
    assert ">=0.22.6" in (ROOT / "README.md").read_text()
    js = (ROOT / "desktop" / "plugin.js").read_text()
    assert "Needs a newer Hermes Desktop" in js and "typeof useGatewayActivationEpoch === 'function'" in js


def test_status_dot_is_the_sdks_own_component_and_nothing_is_hand_drawn():
    """The SDK says never to hand-roll a status circle: the plugin renders SDK.SessionStatusDot and carries none of its class names."""
    js = (ROOT / "desktop" / "plugin.js").read_text()
    assert "SDK.SessionStatusDot" in js and "SDK.SIDEBAR_ROW_LEAD" in js
    for drawn in ("size-1.5 rounded-full", "bg-amber-500", "bg-(--ui-success)", "border-(--ui-text-quaternary)", "role: 'status', className"):
        assert drawn not in js, drawn
    imports = set(re.findall(r"^import .* from '([^']+)'", js, re.M))
    assert imports == {"@hermes/plugin-sdk", "react", "react/jsx-runtime"}, imports  # no react-dom, no portal: the dot is moved in, not portalled
