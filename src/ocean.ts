// Sea height, currents and chlorophyll from NOAA. All real dates are kept, because none is from today.
import { DATA } from './config';
import { isotherm, smooth } from './fronts';
import { sandboxed } from './noaa';
import { toLonLat } from './sst';

/** A regular grid of numbers, rows north to south. NaN = land or no reading. */
export interface Field {
  width: number;
  height: number;
  west: number;
  north: number;
  step: number;
  values: Float32Array;
}
export interface Ocean {
  /** Metres above or below the usual sea level for this place. */
  height?: { newest: string; field: Field };
  /** Metres per second, eastward and northward. */
  current?: { newest: string; east: Field; north: Field };
  /** mg per cubic metre; each point is its newest reading of the last week. */
  chlorophyll?: { newest: string; field: Field };
}

// Checked 13 Dec 2026.
const POLAR = 'https://polarwatch.noaa.gov/erddap/griddap';
const HEIGHT = `${POLAR}/noaacwBLENDEDsshDaily`;
const CURRENT = `${POLAR}/noaacwBLENDEDNRTcurrentsDaily`;
const CHLOROPHYLL = 'https://coastwatch.pfeg.noaa.gov/erddap/griddap/erdMH1chla1day_R2022NRT';

/** The newest `days` pictures combined: each point takes its most recent reading. */
function fetchField(dataset: string, variable: string, days: number, northFirst = false): Promise<{ newest: string; field: Field }> {
  const [from, to] = northFirst ? [DATA.north, DATA.south] : [DATA.south, DATA.north];
  const query =
    `${variable}%5Blast-${days - 1}:1:last%5D%5B(${from}):1:(${to})%5D%5B(${DATA.west}):1:(${DATA.east})%5D`;
  return sandboxed(
    `${dataset}.json?${query}&.jsonp=cb`,
    `var rows=d.table.rows, lats={}, lons={}, i;
     for(i=0;i<rows.length;i++){lats[rows[i][1]]=1;lons[rows[i][2]]=1}
     var ys=Object.keys(lats).map(Number).sort(function(a,b){return b-a}), xs=Object.keys(lons).map(Number).sort(function(a,b){return a-b});
     var w=xs.length, h=ys.length, row={}, col={}, newest='';
     ys.forEach(function(v,k){row[v]=k}); xs.forEach(function(v,k){col[v]=k});
     var out=new Float32Array(w*h), when=new Array(w*h); out.fill(NaN);
     for(i=0;i<rows.length;i++){var r=rows[i]; if(r[0]>newest)newest=r[0]; var v=r[3]; if(v===null)continue;
       var p=row[r[1]]*w+col[r[2]]; if(!when[p]||r[0]>when[p]){out[p]=v;when[p]=r[0]}}
     parent.postMessage({value:{newest:newest,field:{width:w,height:h,west:xs[0],north:ys[0],step:(xs[w-1]-xs[0])/(w-1),values:out}}},'*',[out.buffer])`,
  );
}

/** Each part is fetched on its own: one failing keeps the earlier copy and is reported. */
export async function fetchOcean(previous: Ocean | undefined, say: (name: string) => void) {
  const ocean: Ocean = { ...previous };
  const missed: string[] = [];
  const part = async (name: string, work: () => Promise<void>) => {
    say(name);
    await work().catch(() => missed.push(name));
  };
  await part('sea height', async () => {
    ocean.height = await fetchField(HEIGHT, 'sla', 1);
  });
  await part('currents', async () => {
    const east = await fetchField(CURRENT, 'u_current', 1);
    const north = await fetchField(CURRENT, 'v_current', 1);
    ocean.current = { newest: east.newest, east: east.field, north: north.field };
  });
  await part('chlorophyll', async () => {
    ocean.chlorophyll = await fetchField(CHLOROPHYLL, 'chlorophyll', 7, true);
  });
  return { ocean, missed };
}

export function fieldAt({ width, height, west, north, step, values }: Field, lon: number, lat: number): number | undefined {
  const col = Math.round((lon - west) / step);
  const row = Math.round((north - lat) / step);
  if (col < 0 || col >= width || row < 0 || row >= height) return undefined;
  const v = values[row * width + col];
  return Number.isNaN(v) ? undefined : v;
}

/** Speed in knots and the direction the water is going, degrees true. */
export const flow = (east: number, north: number) => ({
  knots: Math.hypot(east, north) * 1.94384,
  toward: ((Math.atan2(east, north) * 180) / Math.PI + 360) % 360,
});

const collection = (features: GeoJSON.Feature[]): GeoJSON.FeatureCollection => ({ type: 'FeatureCollection', features });

export function contourLines(field: Field, levels: number[], label: (level: number) => string): GeoJSON.FeatureCollection {
  const soft = smooth(field.values, field.width, field.height, 1);
  return collection(
    levels.map((level) => ({
      type: 'Feature',
      properties: { label: label(level), level },
      geometry: {
        type: 'MultiLineString',
        coordinates: isotherm(soft, field.width, field.height, level).map((l) => l.map(([x, y]) => toLonLat(field, x, y))),
      },
    })),
  );
}

export function currentArrows({ east, north }: NonNullable<Ocean['current']>): GeoJSON.FeatureCollection {
  const features: GeoJSON.Feature[] = [];
  for (let i = 0; i < east.values.length; i++) {
    const u = east.values[i];
    const v = north.values[i];
    if (Number.isNaN(u) || Number.isNaN(v)) continue;
    const { knots, toward } = flow(u, v);
    features.push({
      type: 'Feature',
      properties: { knots, toward, label: `${knots.toFixed(1)} kn` },
      geometry: {
        type: 'Point',
        coordinates: [east.west + (i % east.width) * east.step, east.north - Math.floor(i / east.width) * east.step],
      },
    });
  }
  return collection(features);
}
