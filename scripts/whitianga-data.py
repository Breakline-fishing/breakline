"""One-off: make the two bundled files the trolling overlay uses around Whitianga.

  public/no-go.geojson        marine reserves and High Protection Areas, from DOC (CC BY 4.0)
  public/whitianga-depth.bin  depth grid from NOAA NCEI ETOPO 2022, 15 arc-seconds (includes GEBCO)

Run from the project folder:  python3 scripts/whitianga-data.py
The depth grid's corners and size are printed; they must match DEPTH in src/whitianga.ts.
"""
import json
import struct
import urllib.parse
import urllib.request

DOC = 'https://services1.arcgis.com/3JjYDyG3oajxU6HO/arcgis/rest/services'
LAYERS = [
    ('DOC_Marine_Reserves_FHV', 'reserve'),
    ('DOC_HaurakiGulf_TikapaMoana_MarineProtectionAct_HFV', 'hpa'),
]
# Only the areas within reach of Whitianga.
WANTED = {
    'Te Whanganui-o-Hei / Cathedral Cove Marine Reserve': 'Cathedral Cove Marine Reserve',
    'Te Whanganui-o-Hei / Cathedral Cove Extension Marine Reserve': 'Cathedral Cove Marine Reserve',
    'Tuhua (Mayor Island) Marine Reserve': 'Tūhua Marine Reserve',
    'Aldermen Islands / Te Ruamahua (north) High Protection Area': 'Aldermen HPA (north)',
    'Aldermen Islands / Te Ruamahua (south) High Protection Area': 'Aldermen HPA (south)',
    'Slipper Island / Whakahau High Protection Area': 'Slipper Island HPA',
}
BOX = (175.2, -37.55, 176.75, -36.10)  # west, south, east, north


def get(url, params):
    with urllib.request.urlopen(url + '?' + urllib.parse.urlencode(params), timeout=180) as r:
        return r.read()


features = []
for service, kind in LAYERS:
    data = json.loads(get(f'{DOC}/{service}/FeatureServer/0/query', {
        'where': '1=1', 'outFields': 'Name', 'outSR': 4326, 'geometryPrecision': 5, 'f': 'geojson',
        'geometry': ','.join(map(str, BOX)), 'geometryType': 'esriGeometryEnvelope', 'inSR': 4326,
        'spatialRel': 'esriSpatialRelIntersects',
    }))
    for f in data['features']:
        name = f['properties']['Name']
        if name in WANTED:
            features.append({'type': 'Feature', 'properties': {'name': WANTED[name], 'official': name, 'kind': kind},
                             'geometry': f['geometry']})
assert len(features) == len(WANTED), [f['properties']['official'] for f in features]
with open('public/no-go.geojson', 'w') as out:
    json.dump({'type': 'FeatureCollection', 'features': features}, out, ensure_ascii=False, separators=(',', ':'))
print(len(features), 'no-go areas')

west, south, east, north = BOX
csv = urllib.request.urlopen(
    'https://coastwatch.pfeg.noaa.gov/erddap/griddap/ETOPO_2022_v1_15s.csv?'
    f'z%5B({south}):1:({north})%5D%5B({west}):1:({east})%5D', timeout=300).read().decode()
rows = [line.split(',') for line in csv.splitlines()[2:]]
lats = sorted({float(r[0]) for r in rows}, reverse=True)
lons = sorted({float(r[1]) for r in rows})
z = {(float(r[0]), float(r[1])): float(r[2]) for r in rows}
values = [max(-32768, min(32767, round(z[(lat, lon)]))) for lat in lats for lon in lons]
with open('public/whitianga-depth.bin', 'wb') as out:
    out.write(struct.pack(f'<{len(values)}h', *values))
print(f'depth: {len(lons)} x {len(lats)}, first cell centre lon {lons[0]!r} lat {lats[0]!r}, '
      f'step {lons[1] - lons[0]!r}, metres {min(values)} to {max(values)}')
