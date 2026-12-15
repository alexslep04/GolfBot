"""Build the card faces, and the noise laid over them, from the Figma card base.

    uv run --python 3.13 --with playwright==1.49.1 --with pillow --with numpy python tools/design/make_card_faces.py
    ... make_card_faces.py raccoon cinnamon-raccoon     # only these pictures (a new one added)
    python tools/design/make_ripped_five.py      # then: the ripped 5 is cut from these

card-base.svg is the "Card base" frame as Figma exports it: the paper (a rounded
rectangle) and its border (a 4 unit line just inside it), under Figma's texture
effect, which is what gives the edges their rough cut (noise that pushes the
drawing about by up to a unit). It is drawn here by a browser, so the effect is
the SVG's own, once for each color a card comes in: the paper is the card's
secondary color and the border its primary one (web/style.css names the same
two, --card-2 and --card-1, for the rank and suit drawn on it). The export's
0.6 degree lean is taken out: a card's lean on the table is the table's.

Each face is the card with a unit of room on every side (90.22 x 125 units), as
.face is laid out, at SCALE pixels to the unit.

The noise is Figma's noise effect, which the export leaves out: patches of a
little darker and a little lighter, over the card and everything drawn on it
(web/style.css, .grain). Measured off the design, the dark patches are a
color burn (#BBB at 37%) and the light ones an overlay (white at 16%), each on
about a fifth of the card. They are written as two images to be blended that
way, already cut to the card's shape.

A card may also carry a picture of its own (card-art/*.svg, as Figma exports them,
texture effect and all): each is drawn where ART places it on the card, at the
card's own scale, and written as an image the size of the face, cut off a little
way under the border.

The border alone is written too, for each face (card-rim-*.png): it is laid back
over everything drawn on the card, so nothing there, nor the shadow it casts, ever
shows on the border, and a picture ends exactly at the border's own rough inner
edge (web/style.css, .rim).
"""
import io
import re
import sys
from pathlib import Path

import numpy as np
from PIL import Image
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[2]
ASSETS = ROOT / 'web' / 'assets'
SOURCE = Path(__file__).with_name('card-base.svg')
SCALE = 4
OVER = 3  # drawn this many times over and brought down, for a smooth edge (the effect itself draws a jagged one)
MARGIN = 1  # units of room around the card (.face { inset: -0.1rem })

# name: (paper, border)
FACES = {
    'black': ('#E8E8E8', '#333333'),
    'red': ('#FDE6E6', '#F47979'),
    'orange': ('#FDEEE3', '#F4A467'),
    'blue': ('#E6F1FD', '#79B2F4'),
    # the dark themes: the card turned inside out
    'black-dark': ('#1E211F', '#70726C'),
    'red-dark': ('#2F1C1C', '#9C504C'),
    'orange-dark': ('#2F2319', '#9C6840'),
    'blue-dark': ('#1C252F', '#4C719C'),
    # Night Golf: brighter borders
    'black-night': ('#1E211F', '#A2ACA0'),
    'red-night': ('#2F1C1C', '#D46C64'),
    'orange-night': ('#2F2319', '#D48B53'),
    'blue-night': ('#1C252F', '#6498D4'),
}

# the noise: how big its patches are (cycles to a unit), and how much of the card each kind covers
NOISE_FREQUENCY = 0.11
NOISE_SEED = 7
DARK_SHARE, LIGHT_SHARE = 0.20, 0.195
DARK = ((187, 187, 187), 0.372)   # blended as a color burn
LIGHT = ((255, 255, 255), 0.16)  # blended as an overlay

# the pictures: name: where the export's top left corner goes, in units from the card's
# (as placed in Figma: the geese look out to the right, their bodies running off the
# card's bottom left; the raccoons look up to the right, theirs off its bottom and its
# left: measured off a picture of the design, by the glint in the eye)
ART = {
    'goose': (-42.3, 12.0),
    'canada-goose': (-42.4, 11.8),
    'raccoon': (-27.1, 14.1),
    'cinnamon-raccoon': (-27.1, 14.1),
    # (the bucks look out to the right, antlers up, their necks running off the bottom left)
    'melanistic-buck': (-6.3, 4.7),
    'whitetail-buck': (-6.3, 4.7),
    # (the Ace of Clubs' golf club, as the mock-up places it: placed on the card itself)
    'golf-club': (0, 0),
}
# a picture drawn in a card's own colors (its ink and its paper, as the export has them, swapped for each
# color the card comes in: FACES), written once for each as card-art-<name>-<color>.png; the club is
# the Ace of Clubs': the black card's colors, and the blue the clubs are with high contrast cards
ART_COLORS = {'golf-club': (('#333333', '#E8E8E8'), ('black', 'black-dark', 'black-night', 'blue', 'blue-dark', 'blue-night'))}
ONLY_ART = sys.argv[1:]  # pictures named on the command line: only those are drawn, the faces left as they are
ART_INSET, ART_RADIUS = 3, 13  # the cut: a unit under the border's inner edge, whichever way that wanders


def card_svg(paper, border, width, height):
    """The export, upright, in the given colors, in a box with MARGIN around the card."""
    svg = SOURCE.read_text()
    outer = re.search(r'<rect x="([\d.]+)" y="([\d.]+)" width="([\d.]+)" height="([\d.]+)" rx="16"', svg)
    x, y, w, h = (float(v) for v in outer.groups())
    svg = re.sub(r' transform="rotate\([^"]*\)"', '', svg)
    # (the border sits 2 units inside the paper; its exported x and y are those after the lean)
    svg = re.sub(r'<rect x="[\d.]+" y="[\d.]+" (width="[\d.]+" height="[\d.]+" rx="14")', f'<rect x="{x + 2}" y="{y + 2}" \\1', svg)
    svg = svg.replace('fill="#E8E8E8"', f'fill="{paper}"').replace('stroke="#333333"', f'stroke="{border}"')
    return (f'<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{height}" preserveAspectRatio="none" '
            f'viewBox="0 0 {w + MARGIN * 2} {h + MARGIN * 2}" fill="none">{placed(svg, MARGIN - x, MARGIN - y)}</svg>'), (w, h)


def placed(svg, x, y):
    """A Figma export set down at a point of a bigger drawing, as a drawing of its own
    within it: its effect measures itself against the export's own size ("100%"), not
    the bigger drawing's."""
    head = svg[svg.index('<svg'):svg.index('>', svg.index('<svg'))]
    width, height = (float(re.search(rf' {side}="([\d.]+)"', head).group(1)) for side in ('width', 'height'))
    body = svg[svg.index('>', svg.index('<svg')) + 1:svg.rindex('</svg>')]
    return f'<svg x="{x}" y="{y}" width="{width}" height="{height}" viewBox="0 0 {width} {height}" overflow="visible" fill="none">{body}</svg>'



def rim_svg(border, width, height):
    """The card's border alone, drawn through the same effect: exactly as it is on the face."""
    svg, _ = card_svg(border, border, width, height)
    return re.sub(r'<rect [^>]*rx="16"[^>]*/>', '', svg)


def art_svg(name, width, height, units, colors=None):
    """A picture in its place on the face, cut to the inside of the card (`colors`: the card's
    border and paper, for the picture's own ink and paper: see ART_COLORS)."""
    svg = Path(__file__).with_name('card-art').joinpath(f'{name}.svg').read_text()
    if colors:
        (ink, paper), (border, card) = ART_COLORS[name][0], colors
        svg = svg.replace(ink, '#INK#').replace(paper, card).replace('#INK#', border)
    x, y = ART[name]
    cut = MARGIN + ART_INSET
    return (f'<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{height}" preserveAspectRatio="none" viewBox="0 0 {units[0]} {units[1]}" fill="none">'
            f'<clipPath id="inside"><rect x="{cut}" y="{cut}" width="{units[0] - cut * 2}" height="{units[1] - cut * 2}" rx="{ART_RADIUS}"/></clipPath>'
            f'<g clip-path="url(#inside)">{placed(svg, MARGIN + x, MARGIN + y)}</g></svg>')


def noise_svg(width, height, units):
    return (f'<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{height}" preserveAspectRatio="none" viewBox="0 0 {units[0]} {units[1]}">'
            f'<filter id="n" x="0" y="0" width="100%" height="100%" color-interpolation-filters="sRGB">'
            f'<feTurbulence type="fractalNoise" baseFrequency="{NOISE_FREQUENCY}" numOctaves="3" seed="{NOISE_SEED}"/>'
            f'<feColorMatrix type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0.2125 0.7154 0.0721 0 0"/></filter>'
            f'<rect width="100%" height="100%" filter="url(#n)"/></svg>')


def shrink(image, width, height):
    """An RGBA picture brought down to a size, its colors weighted by how solid they are (no dark fringe at the edge)."""
    alpha = image[..., 3:] / 255
    small = lambda a: np.asarray(Image.fromarray(a.astype('float32'), 'F').resize((width, height), Image.BOX)).astype(float)
    solid = np.clip(small(alpha[..., 0]), 0, 1)
    color = np.stack([small(image[..., c] * alpha[..., 0]) for c in range(3)], axis=-1) / np.maximum(solid[..., None], 1e-6)
    return np.concatenate([np.clip(color, 0, 255), solid[..., None] * 255], axis=-1)


def main():
    with sync_playwright() as p:
        browser = p.chromium.launch()
        page = browser.new_page(device_scale_factor=1)

        def draw(svg, width, height):
            page.set_viewport_size({'width': width, 'height': height})
            page.set_content(f'<body style="margin:0;background:transparent">{svg}</body>')
            return np.asarray(Image.open(io.BytesIO(page.screenshot(omit_background=True))).convert('RGBA')).astype(float)

        _, (w, h) = card_svg('#000', '#000', 1, 1)
        units = (w + MARGIN * 2, h + MARGIN * 2)
        width, height = round(units[0] * SCALE), round(units[1] * SCALE)
        shape = None
        for name, (paper, border) in ({} if ONLY_ART else FACES).items():
            face = shrink(draw(card_svg(paper, border, width * OVER, height * OVER)[0], width * OVER, height * OVER), width, height)
            Image.fromarray(face.round().astype('uint8'), 'RGBA').save(ASSETS / f'card-face-{name}.png', optimize=True)
            print('wrote', f'card-face-{name}.png', face.shape[1], 'x', face.shape[0])
            if shape is None:
                shape = face[..., 3] / 255
            rim = shrink(draw(rim_svg(border, width * OVER, height * OVER), width * OVER, height * OVER), width, height)
            Image.fromarray(rim.round().astype('uint8'), 'RGBA').save(ASSETS / f'card-rim-{name}.png', optimize=True)
        for name in (ONLY_ART or ART):
            for color in (ART_COLORS[name][1] if name in ART_COLORS else (None,)):
                colors = FACES[color][::-1] if color else None  # (the card's border, then its paper)
                art = shrink(draw(art_svg(name, width * OVER, height * OVER, units, colors), width * OVER, height * OVER), width, height)
                out = f'card-art-{name}-{color}.png' if color else f'card-art-{name}.png'
                Image.fromarray(art.round().astype('uint8'), 'RGBA').save(ASSETS / out, optimize=True)
                print('wrote', out)
        if ONLY_ART:
            browser.close()
            return
        # the noise, as how bright it is at each point (drawn twice over, for a smooth edge to its patches)
        noise = draw(noise_svg(width * 2, height * 2, units), width * 2, height * 2)[..., 3]
        low, high = np.quantile(noise, [DARK_SHARE, 1 - LIGHT_SHARE])
        for name, patch, (color, strength) in (('dark', noise <= low, DARK), ('light', noise >= high, LIGHT)):
            cover = np.asarray(Image.fromarray((patch * 255).astype('uint8'), 'L').resize((width, height), Image.LANCZOS)).astype(float) / 255
            out = np.zeros((height, width, 4))
            out[..., :3] = color
            out[..., 3] = cover * shape * strength * 255
            Image.fromarray(out.round().astype('uint8'), 'RGBA').save(ASSETS / f'card-grain-{name}.png', optimize=True)
            print('wrote', f'card-grain-{name}.png', f'{patch.mean():.0%} of the card')
        browser.close()


if __name__ == '__main__':
    main()
