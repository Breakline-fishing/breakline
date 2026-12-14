// One-off: save OpenStreetMap seamarks for our area to public/seamarks.geojson (data: ODbL, © OpenStreetMap contributors).
import { writeFileSync } from 'node:fs';

const q = '[out:json][timeout:120];nwr["seamark:type"](-39,171.5,-33,179);out center tags;';
const res = await fetch('https://overpass-api.de/api/interpreter', {
  method: 'POST',
  headers: { 'User-Agent': 'breakline-seamark-extract' },
  body: new URLSearchParams({ data: q }),
});
if (!res.ok) throw new Error(`Overpass ${res.status}`);
const { elements } = await res.json();
const features = elements.flatMap((e) => {
  const lon = e.lon ?? e.center?.lon;
  const lat = e.lat ?? e.center?.lat;
  if (lon === undefined) return [];
  const type = e.tags['seamark:type'];
  const name = e.tags['seamark:name'] ?? e.tags.name ?? '';
  return [{ type: 'Feature', geometry: { type: 'Point', coordinates: [+lon.toFixed(5), +lat.toFixed(5)] }, properties: { type, name } }];
});
writeFileSync(new URL('../public/seamarks.geojson', import.meta.url), JSON.stringify({ type: 'FeatureCollection', features }));
const counts = {};
for (const f of features) counts[f.properties.type] = (counts[f.properties.type] ?? 0) + 1;
console.log(features.length, 'seamarks', counts);
