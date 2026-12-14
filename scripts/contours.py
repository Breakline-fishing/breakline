"""Build public/contours.geojson: depth contour lines from LINZ hydrographic data (CC BY 4.0).

Needs LINZ_API_KEY in .env (a LINZ Data Service key). Run: python3 scripts/contours.py
"""
import json, math, urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
KEY = next(l.split('=', 1)[1].strip().strip('"\'') for l in (ROOT / '.env').read_text().splitlines()
           if l.startswith('LINZ_API_KEY='))
WEST, SOUTH, EAST, NORTH = 171.5, -39, 179, -33
# (LINZ layer, band, depths kept, how much to smooth away in degrees)
BANDS = [
    (50849, 'far', {50, 100, 200, 500, 1000, 2000}, 0.002),                                  # 1:350k - 1:1.5M
    (50448, 'near', {5, 10, 20, 30, 50, 100, 200, 300, 400, 500, 1000, 2000}, 0.0003),       # 1:90k - 1:350k
]


def features(layer):
    base = (f'https://data.linz.govt.nz/services;key={KEY}/wfs?service=WFS&version=2.0.0&request=GetFeature'
            f'&outputFormat=application/json&srsName=EPSG:4326&typeNames=layer-{layer}'
            f'&bbox={SOUTH},{WEST},{NORTH},{EAST},urn:ogc:def:crs:EPSG::4326')
    start = 0
    while True:
        with urllib.request.urlopen(f'{base}&count=2000&startIndex={start}', timeout=200) as r:
            page = json.load(r)['features']
        yield from page
        start += len(page)
        if len(page) < 2000:
            return


def clip(line):
    """The parts of a line near our area. Some run across the date line, which would draw across the chart."""
    part = []
    for p in line:
        inside = WEST - 2.5 <= p[0] <= 180 and SOUTH - 0.5 <= p[1] <= NORTH + 0.5
        if part and (not inside or abs(p[0] - part[-1][0]) > 1):
            yield part
            part = []
        if inside:
            part.append(p)
    if part:
        yield part


def simplify(line, tolerance):
    """Douglas-Peucker."""
    keep = [False] * len(line)
    keep[0] = keep[-1] = True
    stack = [(0, len(line) - 1)]
    while stack:
        a, b = stack.pop()
        (ax, ay), (bx, by) = line[a][:2], line[b][:2]
        dx, dy = bx - ax, by - ay
        length = dx * dx + dy * dy
        worst, at = 0, None
        for i in range(a + 1, b):
            px, py = line[i][0] - ax, line[i][1] - ay
            t = max(0, min(1, (px * dx + py * dy) / length)) if length else 0
            d = math.hypot(px - t * dx, py - t * dy)
            if d > worst:
                worst, at = d, i
        if worst > tolerance:
            keep[at] = True
            stack += [(a, at), (at, b)]
    return [[round(p[0], 4), round(p[1], 4)] for p, k in zip(line, keep) if k]


out = []
for layer, band, depths, tolerance in BANDS:
    lines = {}
    for f in features(layer):
        depth = f['properties']['valdco']
        geometry = f['geometry']
        if depth not in depths:
            continue
        for line in geometry['coordinates'] if geometry['type'] == 'MultiLineString' else [geometry['coordinates']]:
            for part in clip(line):
                if len(part) > 1:
                    lines.setdefault(int(depth), []).append(simplify(part, tolerance))
    for depth, parts in sorted(lines.items()):
        out.append({'type': 'Feature', 'properties': {'band': band, 'depth': depth, 'label': f'{depth} m'},
                    'geometry': {'type': 'MultiLineString', 'coordinates': parts}})
    print(band, {d: len(p) for d, p in sorted(lines.items())})

path = ROOT / 'public' / 'contours.geojson'
path.write_text(json.dumps({'type': 'FeatureCollection', 'features': out}, separators=(',', ':')))
print(f'{path.name}: {path.stat().st_size / 1e6:.1f} MB')
