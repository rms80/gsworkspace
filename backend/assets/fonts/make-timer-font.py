"""
Builds GswsTimer-Bold.ttf, the font the video timer is drawn in, from DejaVu Sans Bold:
only the timer's characters (digits, colon, full stop, space), with the colon raised so it's
centred on the height of the digits instead of sitting on the baseline.

Needs fonttools (pip install fonttools). Run it only to change the font:
    python make-timer-font.py path/to/DejaVuSans-Bold.ttf
"""
import os
import sys

from fontTools import subset
from fontTools.ttLib import TTFont

FAMILY = 'GswsTimer'
source = sys.argv[1]
target = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'GswsTimer-Bold.ttf')

font = TTFont(source)
options = subset.Options()
options.layout_features = []  # no kerning or substitutions: every time is the same width
options.name_IDs = [1, 2, 3, 4, 6]
options.notdef_outline = True
subsetter = subset.Subsetter(options)
subsetter.populate(text='0123456789:. ')
subsetter.subset(font)
if 'kern' in font:
    del font['kern']

glyf = font['glyf']
cmap = font.getBestCmap()
zero = glyf[cmap[ord('0')]]
colon = glyf[cmap[ord(':')]]
shift = round((zero.yMin + zero.yMax) / 2 - (colon.yMin + colon.yMax) / 2)
if colon.isComposite():
    for component in colon.components:
        component.y += shift
else:
    colon.coordinates.translate((0, shift))
colon.recalcBounds(glyf)

# A modified version of the font has to go by another name (see DejaVu-LICENSE.txt)
names = {1: FAMILY, 2: 'Bold', 3: f'{FAMILY} Bold', 4: f'{FAMILY} Bold', 6: f'{FAMILY}-Bold'}
for record in font['name'].names:
    if record.nameID in names:
        record.string = names[record.nameID]

font.save(target)
widths = {c: font['hmtx'][cmap[ord(c)]][0] for c in '0123456789'}
print(f'colon raised by {shift} units; digit widths {set(widths.values())}; wrote {target}')
