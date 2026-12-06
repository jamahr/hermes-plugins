"""Build the README screenshots in docs/images/ from fixture data only.

    python tests/shoot.py tests/shots-out      # 1. raw captures from the loopback harness (fake links, fake values)
    python tests/make_images.py                # 2. frames them into docs/images/*.png (2000x1250) with headless Chrome

Step 2 also runs the real CLI against a throwaway Hermes home to draw the terminal card. Set SHOTS_DIR if the raw captures are somewhere else. Needs CHROME_BIN (or a
Playwright chrome-headless-shell under ~/.cache/ms-playwright). Nothing real is read: every name, link and value
below is invented, and the CLI's token is masked before it is drawn.
"""
import glob
import html
import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent.parent
RAW = Path(os.environ.get("SHOTS_DIR") or HERE / "tests" / "shots-out")
OUT = HERE / "docs" / "images"
CHROME = os.environ.get("CHROME_BIN") or (sorted(glob.glob(os.path.expanduser(
    "~/.cache/ms-playwright/chromium_headless_shell-*/*/chrome-headless-shell"))) or [""])[-1]
if not CHROME:
    sys.exit("set CHROME_BIN to a headless Chrome binary")

CSS = """
*{box-sizing:border-box;margin:0;padding:0}
html,body{width:1000px;height:100vh;background:#0f1115;color:#f4f1ea;font-family:Inter,"Helvetica Neue",Arial,sans-serif;overflow:hidden}
.bar{position:absolute;left:0;top:0;bottom:0;width:10px;background:#e0a526}
.title{position:absolute;left:48px;top:24px;font-size:20px;letter-spacing:.12em;text-transform:uppercase;color:#e0a526;font-weight:600}
.cap{color:#d9d6cc;font-size:17px;font-weight:600;text-align:center;margin-top:12px;line-height:1.3}
.cap small{display:block;color:#a9a69c;font-size:14px;font-weight:400;margin-top:2px}
.hero .row{top:26px;left:40px;right:30px}
.hero .phone,.hero .phone .scr{width:304px}
.hero .phone .scr{height:468px}
.row{position:absolute;left:48px;right:38px;top:66px;display:flex;justify-content:space-between}
.phone{width:290px}
.phone .scr{width:290px;height:462px;border:5px solid #2a2d34;border-radius:34px;overflow:hidden;background:#111}
.phone img{width:100%;display:block}
.win{position:absolute;left:48px;right:48px;top:66px;border:2px solid #2a2d34;border-radius:12px;overflow:hidden;background:#1b1d22}
.win .top{height:34px;background:#23262c;display:flex;align-items:center;padding:0 14px;gap:8px}
.win .dot{width:11px;height:11px;border-radius:50%;background:#444850}
.win .url{margin-left:14px;background:#15171b;border-radius:6px;padding:4px 12px;font-size:13px;color:#a9a69c;flex:1}
.win img{width:100%;display:block;max-height:470px;object-fit:cover;object-position:top}
.term{position:absolute;left:48px;right:48px;top:66px;bottom:36px;background:#15171b;border:2px solid #2a2d34;border-radius:12px;padding:20px 24px;
 font-family:"DejaVu Sans Mono","Menlo",monospace;font-size:12.4px;line-height:1.55;color:#d9d6cc;white-space:pre-wrap;overflow:hidden}
.term .p{color:#e0a526}.term .m{color:#8a877d}
"""


def page(title, body, hero=False):
    head = "" if hero else f"<div class=title>{html.escape(title)}</div>"
    return f"<!doctype html><meta charset=utf-8><style>{CSS}</style><body class={'hero' if hero else 'std'}><div class=bar></div>{head}{body}"


def phone(name, caption, sub=""):
    small = f"<small>{html.escape(sub)}</small>" if sub else ""
    return (f'<div class=phone><div class=scr><img src="{(RAW / name).as_uri()}"></div>'
            f'<div class=cap>{html.escape(caption)}{small}</div></div>')


def render(doc, out, size="1000,625"):
    with tempfile.TemporaryDirectory() as td:
        src = Path(td) / "frame.html"
        src.write_text(doc)
        cmd = [CHROME, "--headless=new", "--no-sandbox", "--disable-gpu", "--hide-scrollbars", "--allow-file-access-from-files",
               f"--window-size={size}", "--force-device-scale-factor=2", f"--screenshot={out}", src.as_uri()]
        r = subprocess.run(cmd, capture_output=True, text=True, timeout=90)
        if r.returncode != 0 or not out.exists():
            sys.exit("render failed: " + r.stderr[-300:])
    print("wrote", out.relative_to(HERE))


def cli_card():
    """Run the real CLI against a throwaway Hermes home and return its (token-masked) transcript."""
    with tempfile.TemporaryDirectory(prefix="ssdemo-", dir=os.environ.get("TMPDIR")) as td:
        os.chmod(td, 0o700)
        env = {**os.environ, "HERMES_HOME": td, "SECURE_SHARE_ROOT_HOME": td, "SECURE_SHARE_BASE_URL": "https://hermes.example.com",
               "SECURE_SHARE_PYTHON": sys.executable}
        cli = str(HERE / "bin" / "secure-share")

        def run(*args):
            p = subprocess.run([cli, *args], capture_output=True, text=True, env=env, timeout=60, stdin=subprocess.DEVNULL)
            if p.returncode:
                sys.exit(f"cli failed: {args}: {p.stderr[-200:]}")
            return re.sub(r"#([A-Za-z0-9_-]{12})\.[A-Za-z0-9_-]{20,}", r"#\1.<token>", p.stdout.rstrip())

        shown = []
        for label, args in [
            ('secure-share ask --label "Demo API key" --to env:DEMO_API_KEY --purpose "For the digest bot"',
             ["ask", "--label", "Demo API key", "--to", "env:DEMO_API_KEY", "--purpose", "For the digest bot"]),
            ("secure-share list", ["list"]),
            ('secure-share send --label "Viewer password" --generate --ttl 1h',
             ["send", "--label", "Viewer password", "--generate", "--ttl", "1h"]),
        ]:
            shown.append(f'<span class=p>$</span> {html.escape(label)}\n{html.escape(run(*args))}')
        return "\n\n".join(shown)


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    need = ["ask-secret-390-light.png", "send-before-reveal-390-light.png", "send-after-reveal-390-light.png",
            "ask-secret-1280-light.png", "ask-secret-390-dark.png", "success-390-dark.png", "send-before-reveal-390-dark.png"]
    missing = [n for n in need if not (RAW / n).exists()]
    if missing:
        sys.exit(f"run tests/shoot.py first; missing {missing}")
    render(page("", '<div class=row>'
                + phone("ask-secret-390-light.png", "1. Ask", "Hermes needs a key from you")
                + phone("send-before-reveal-390-light.png", "2. Send", "Hermes hands you a password")
                + phone("send-after-reveal-390-light.png", "3. Reveal", "Shown once, then gone") + '</div>', hero=True),
           OUT / "01-phone-ask-send-reveal.png", size="1000,590")
    render(page("Secure share on a desktop", '<div class=win><div class=top><span class=dot></span><span class=dot></span><span class=dot></span>'
                '<span class=url>hermes.example.com/dashboard-plugins/secure-share/app/index.html</span></div>'
                f'<img src="{(RAW / "ask-secret-1280-light.png").as_uri()}"></div>'),
           OUT / "02-desktop-ask-secret.png")
    render(page("The command line", f'<div class=term>{cli_card()}</div>'), OUT / "03-cli-ask-list-send.png")
    render(page("Dark mode on a phone", '<div class=row>'
                + phone("ask-secret-390-dark.png", "Ask for a key")
                + phone("send-before-reveal-390-dark.png", "Send a value")
                + phone("success-390-dark.png", "Sent") + '</div>'),
           OUT / "04-phone-dark-mode.png")


if __name__ == "__main__":
    main()
