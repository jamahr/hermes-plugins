"""Static checks on the page: copy, labels, contrast (WCAG AA in light and dark), radii. No browser needed;
tests/shoot.py checks the same things in a real browser."""
import re

from conftest import HERE

APP = HERE / "dashboard" / "app"
CSS = (APP / "app.css").read_text()
JS = (APP / "app.js").read_text()


def _lum(hexcolor):
    h = hexcolor.lstrip("#")
    chan = [int(h[i:i + 2], 16) / 255 for i in (0, 2, 4)]
    lin = [c / 12.92 if c <= 0.03928 else ((c + 0.055) / 1.055) ** 2.4 for c in chan]
    return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2]


def _ratio(a, b):
    hi, lo = sorted([_lum(a), _lum(b)], reverse=True)
    return (hi + 0.05) / (lo + 0.05)


def _palettes():
    light = dict(re.findall(r"--([\w-]+):\s*(#[0-9a-fA-F]{6})", re.search(r":root \{(.*?)\n\}", CSS, re.S).group(1)))
    dark_block = re.search(r"prefers-color-scheme: dark\) \{\s*:root \{(.*?)\n  \}", CSS, re.S).group(1)
    return {"light": light, "dark": {**light, **dict(re.findall(r"--([\w-]+):\s*(#[0-9a-fA-F]{6})", dark_block))}}


def test_text_contrast_meets_wcag_aa_in_light_and_dark():
    for mode, p in _palettes().items():
        for fg, bg in [("text", "card"), ("muted", "card"), ("muted", "bg"), ("muted", "field"),
                       ("muted", "accent-soft"), ("accent", "card"), ("accent-text", "accent"),
                       ("text", "accent-soft"), ("warn-text", "warn-bg"), ("err", "err-bg"), ("err", "card"),
                       ("ok", "card"), ("accent", "accent-soft")]:
            assert _ratio(p[fg], p[bg]) >= 4.5, (mode, fg, bg, round(_ratio(p[fg], p[bg]), 2))


def test_control_borders_meet_non_text_contrast():
    for mode, p in _palettes().items():
        for bg in ("card", "field"):
            assert _ratio(p["line-ctl"], p[bg]) >= 3.0, (mode, bg)


def test_radii_and_card_padding_are_consistent():
    assert "--r-card: 16px" in CSS and "--r-ctl: 10px" in CSS
    assert not re.search(r"border-radius:\s*(?!var\(--r-|50%|6px)\d", CSS), "a one-off radius crept in"
    assert "padding: 24px var(--pad)" in CSS and ".card > :last-child { margin-bottom: 0; }" in CSS
    assert "padding: 0 calc(var(--pad) + 1px)" in CSS  # the header sits on the card's content edge


def test_ask_page_copy():
    for text in ("Hermes is asking for", "Send securely", "Not now", "Never shown in chat.", "Goes straight to ",
                 "2FA setup key", "Link expires in "):
        assert text in JS, text
    for gone in ("Hermes needs:", "Send to Hermes", "\u25bc"):
        assert gone not in JS + CSS, gone
    assert 'passwordField("f-password", "password")' in JS and 'passwordField("f-otp", "2FA key")' in JS
    assert '"aria-label": "Show " + what' in JS  # -> "Show password", "Show 2FA key"
    assert 'content: ""' in CSS and "summary::after" in CSS  # CSS chevron, not a text glyph


def test_send_page_copy():
    for text in ("Hermes sent you", "You can view this once. The link stops working after you reveal it.",
                 "Copy it now. This link no longer works.", "Copied \u2713", "Save it in your password manager.",
                 "Copy password"):
        assert text in JS, text
    assert "You can only view this once." not in JS
    secret_rule = CSS.split(".secret-box {")[1].split("}")[0]
    assert "overflow-wrap: anywhere" in secret_rule
    assert "max-height" not in secret_rule and "height:" not in secret_rule.replace("line-height", "")


def test_purpose_is_never_larger_than_body_text_and_the_headline_is_bigger():
    body = int(re.search(r"body \{\s*font:\s*(\d+)px", CSS).group(1))
    purpose = int(re.search(r"\.purpose \{[^}]*font-size:\s*(\d+)px", CSS).group(1))
    h1 = int(re.search(r"h1 \{[^}]*font-size:\s*(\d+)px", CSS).group(1))
    assert purpose <= body < h1


def test_pagehide_drops_the_revealed_value_and_reveal_errors_offer_no_retry():
    assert 'addEventListener("pagehide"' in JS and "value = null;" in JS
    assert "ask Hermes to send a new one" in JS
