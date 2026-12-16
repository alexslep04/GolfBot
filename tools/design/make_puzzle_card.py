"""Build the puzzle card's faces (Puzzle Master's design): the card with the cuts of four puzzle pieces across it.

    uv run --python 3.13 --with playwright==1.49.1 --with pillow --with numpy python tools/design/make_puzzle_card.py

card-art/puzzle-card.svg is the design as Figma exports it, in the red card's two colors (its
paper #FDE6E6, its border #F47979), under Figma's texture effect and its noise effect: the
whole card, its border, and the pieces' cuts drawn across it in the border's color. It is
drawn here once for each color a card comes in (make_card_faces.FACES: the same two colors
swapped in), as a whole face, the size and place of the ordinary one, and written as
card-face-<color>-puzzle.png; and its border and cuts alone, as card-rim-<color>-puzzle.png, to
be laid back over the rank and suit as every card's border is (web/style.css, .rim). The
export's rank and suit (a 2 of hearts, to show the design) are left out: the game draws each
card's own. So is the export's noise: the game lays its noise over every card (.grain).
"""
import re
from pathlib import Path

from PIL import Image

import make_card_faces as faces

SOURCE = Path(__file__).with_name('card-art').joinpath('puzzle-card.svg')
PAPER, BORDER = '#FDE6E6', '#F47979'  # (the export's: the red card's)


def puzzle_svg(paper, border, width, height, units, card, rim=False):
    """The design in a card's two colors (`rim`: its border alone), in the face's box."""
    svg = SOURCE.read_text()
    # (the texture effect alone: its noise is the game's to lay over the card)
    svg = re.sub(r'(<feMerge result="effect1_texture[^"]*">.*?</feMerge>).*?</filter>', r'\1</filter>', svg, flags=re.S)
    # (the export's rank and suit, each a glyph and the paper-colored edge round it: the game draws its own)
    svg, marks = re.subn(r'<use xlink:href="#(stroke\d_[\d_]+)" fill="#F47979"/>\s*<mask id="(stroke\d_[\d_]+)".*?</mask>\s*'
                         r'<path [^>]*mask="url\(#\2\)"/>', '', svg, flags=re.S)
    assert marks == 4, marks
    # (each cut ends halfway into the border, not at the card's outer edge, where the texture
    # effect pushed its end out past the card)
    for edge, inset in (('d="M42 0V15', 'd="M42 2V15'), (' 71.5 44.5H88"', ' 71.5 44.5H86"'),
                        ('d="M46 122.5L46 107.5', 'd="M46 121L46 107.5'), ('L3.89031e-06 78"', 'L2 78"')):
        assert svg.count(edge) == 1, edge
        svg = svg.replace(edge, inset)
    if rim:
        # (the paper left out: what is drawn is the border and the cuts)
        svg = svg.replace(f'fill="{PAPER}"', 'fill="none"')
    svg = svg.replace(PAPER, paper).replace(BORDER, border)
    body = svg[svg.index('>', svg.index('<svg')) + 1:svg.rindex('</svg>')]
    # (set down where the ordinary card is, and stretched the little it is narrower than it)
    return (f'<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="{width}" height="{height}" '
            f'preserveAspectRatio="none" viewBox="0 0 {units[0]} {units[1]}" fill="none">'
            f'<svg x="{faces.MARGIN}" y="{faces.MARGIN}" width="{card[0]}" height="{card[1]}" viewBox="0 0 88 123" '
            f'preserveAspectRatio="none" overflow="visible" fill="none">{body}</svg></svg>')


def main():
    with faces.sync_playwright() as p:
        browser = p.chromium.launch()
        page = browser.new_page(device_scale_factor=1)

        def draw(svg, width, height):
            page.set_viewport_size({'width': width, 'height': height})
            page.set_content(f'<body style="margin:0;background:transparent">{svg}</body>')
            return faces.np.asarray(Image.open(faces.io.BytesIO(page.screenshot(omit_background=True))).convert('RGBA')).astype(float)

        _, card = faces.card_svg('#000', '#000', 1, 1)
        units = (card[0] + faces.MARGIN * 2, card[1] + faces.MARGIN * 2)
        width, height = round(units[0] * faces.SCALE), round(units[1] * faces.SCALE)
        big = (width * faces.OVER, height * faces.OVER)
        for name, (paper, border) in faces.FACES.items():
            for kind, rim in (('face', False), ('rim', True)):
                image = faces.shrink(draw(puzzle_svg(paper, border, *big, units, card, rim), *big), width, height)
                out = f'card-{kind}-{name}-puzzle.png'
                Image.fromarray(image.round().astype('uint8'), 'RGBA').save(faces.ASSETS / out, optimize=True)
                print('wrote', out)
        browser.close()


if __name__ == '__main__':
    main()
