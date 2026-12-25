"""The painted panels of the GR.4 cockpit as pictures for tsr2manual.html, from the same layout the Blender model is built from.

    python3 tools/manual/panel_art.py            (needs Pillow and numpy; writes tools/manual/img/panel-<name>.jpg)
"""
import os, sys
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, '..', 'cockpit'))
import gr4_layout as g

g.build()
for p in g.PANELS:
    p.img.save(os.path.join(HERE, 'img', f'panel-{p.name}.jpg'), quality=84)
    print(p.name, p.img.size)
