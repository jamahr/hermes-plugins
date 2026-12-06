#!/usr/bin/env python3
"""Regenerate icon-180.png / icon-512.png (same drawing as icon.svg). Usage: make_icons.py OUTDIR"""
import sys
from PIL import Image, ImageDraw

ACC = (180, 83, 47)


def draw(size):
    k = 4
    s = 512 * k
    im = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    r = lambda *a: [v * k for v in a]
    d.rounded_rectangle(r(0, 0, 512, 512), radius=112 * k, fill=ACC)
    d.rounded_rectangle(r(132, 108, 380, 404), radius=32 * k, fill=(255, 255, 255))
    d.rounded_rectangle(r(170, 158, 290, 180), radius=11 * k, fill=ACC)
    for y, w in ((206, 172), (238, 150), (270, 172)):
        d.rounded_rectangle(r(170, y, 170 + w, y + 14), radius=7 * k, fill=(217, 195, 185))
    d.ellipse(r(312, 324, 372, 384), fill=ACC)
    d.line([(330 * k, 354 * k), (339 * k, 363 * k), (356 * k, 344 * k)], fill=(255, 255, 255), width=9 * k, joint="curve")
    return im.resize((size, size), Image.LANCZOS)


out = sys.argv[1]
for n in (180, 512):
    draw(n).save("%s/icon-%d.png" % (out, n))
print("ok")
