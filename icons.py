#!/usr/bin/env python3
"""Puts the Lucide icons Orion uses into index.html as a small font, so they get the same crisp drawing as text.
To add an icon: add its Lucide name to NAMES, then
  npm pack lucide-static && tar xf lucide-static-*.tgz && pip install fonttools brotli && python3 icons.py package/font
"""
import base64, io, json, re, sys
from fontTools import subset
from fontTools.ttLib import TTFont

NAMES = """arrow-up audio-lines brain check chevron-down chevron-right chevrons-up-down circle-user-round clock contrast copy
corner-down-right delete download ellipsis folder folder-minus folder-plus globe graduation-cap hat-glasses image image-plus
log-out map-pin menu mic palette panel-left paperclip pencil pin pin-off plus rotate-cw search settings share shield-check
sliders-horizontal sparkles text-search trash-2 volume-2 x""".split()

points = json.load(open(sys.argv[1] + "/codepoints.json"))
font = TTFont(sys.argv[1] + "/lucide.ttf")
del font["GSUB"]  # ligatures: unused here, and fontTools can't read this one
cut = subset.Subsetter()
cut.populate(unicodes=[points[n] for n in NAMES])
cut.subset(font)
# The shipped side margins are all 0, which slides every shape to the left; these are the real ones.
for name in font.getGlyphOrder():
    glyph = font["glyf"][name]
    glyph.recalcBounds(font["glyf"])
    font["hmtx"][name] = (font["hmtx"][name][0], getattr(glyph, "xMin", 0))
# Windows reads its own height fields; left as shipped they'd push every icon down by about a pixel.
font["OS/2"].usWinAscent, font["OS/2"].usWinDescent = font["hhea"].ascent, -font["hhea"].descent
font.flavor = "woff2"
out = io.BytesIO()
font.save(out)

css = '@font-face{font-family:Lucide;font-display:block;src:url(data:font/woff2;base64,' + base64.b64encode(out.getvalue()).decode() + ') format("woff2")}\n'
css += "".join('.ti-%s{--i:"\\%x"}\n' % (n, points[n]) for n in NAMES)
html = open("index.html", encoding="utf8").read()
html, n = re.subn(r"(/\* icons\.py writes from here \*/\n).*?(/\* to here \*/)", lambda m: m[1] + css + m[2], html, flags=re.S)
assert n == 1
open("index.html", "w", encoding="utf8").write(html)
print(len(NAMES), "icons,", len(out.getvalue()), "bytes")
