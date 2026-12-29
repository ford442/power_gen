#!/usr/bin/env python3
"""Independent reference for the SEG roller-to-ring force (ADR-0024).

The app integrates its own cylinder kernel over the roller's end faces
(src/physics/seg-magnetics.ts). Here magpylib does all of it: its own cylinder
field and its own force on a volume-meshed roller (`magpylib.getFT`, no surface
charges). Only the geometry comes from the app.

    pip install magpylib
    node scripts/codegen-seg-forces.mjs --geometry | python3 scripts/reference/seg-forces.py \
        > scripts/tests/fixtures/seg-forces-magpylib.json

Rerun when the layer table or a layout preset changes; scripts/tests/seg-magnetics.test.mjs
fails on a geometry the fixture was not made for.
"""
import json
import sys

import magpylib as magpy

SOLID_BR = 1.48  # the issue's own reference case: solid NdFeB rings and rollers


def annulus(body, pole, x=0.0, z=0.0):
    """A vertical annulus, north up for pole = +1, centred at (x, 0, z); lengths in metres."""
    return magpy.magnet.CylinderSegment(
        polarization=(0, 0, pole * body["remanenceT"]),
        dimension=(body["innerM"], body["outerM"], body["heightM"], 0, 360),
        position=(x, 0, z),
    )


def force(ring, roller, orbit, outward, up):
    """[inward, up] in newtons on a roller the ring attracts."""
    target = annulus(roller, -1, orbit + outward, up)
    f = magpy.getFT(annulus(ring, 1), target, meshing=MESH)[0]
    return [round(-float(f[0]), 3), round(float(f[2]), 3)]


MESH = 6000


def solid(ring):
    """The same ring with its whole cross-section, and the whole roller, magnet."""
    st, ro = ring["statorSolid"], ring["rollerRadiusM"]
    return (
        {"innerM": st[0], "outerM": st[1], "heightM": ring["stator"]["heightM"], "remanenceT": SOLID_BR},
        {"innerM": 0, "outerM": ro, "heightM": ring["roller"]["heightM"], "remanenceT": SOLID_BR},
    )


def main():
    layouts = json.load(sys.stdin)
    cases = []
    for layout, rings in layouts.items():
        gap = rings[0]["gapM"]
        for i, own in enumerate(rings):
            offsets = [(0, 0), (gap * 2 / 3, 0), (gap * 7 / 3, 0), (0, gap)]
            for k, other in enumerate(rings):
                for outward, up in offsets if k == i else [(0, 0)]:
                    cases.append({
                        "layout": layout, "ring": k, "roller": i, "solid": False,
                        "outwardM": outward, "upM": up,
                        "forceN": force(other["stator"], own["roller"], own["orbitRadiusM"], outward, up),
                    })
                if layout == "searl":
                    cases.append({
                        "layout": layout, "ring": k, "roller": i, "solid": True,
                        "outwardM": 0, "upM": 0,
                        "forceN": force(solid(other)[0], solid(own)[1], own["orbitRadiusM"], 0, 0),
                    })
    json.dump({
        "generator": f"magpylib {magpy.__version__}, getFT, {MESH} cells per roller",
        "geometry": layouts,
        "cases": cases,
    }, sys.stdout, indent=1)
    print()


main()
