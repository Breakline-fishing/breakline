// The newest readings from NOAA's GOES-West satellite: real measurements, hours old, blank under cloud.
import { DATA } from './config';
import { sandboxed } from './noaa';
import { NODATA, type Grid } from './sst';

// Hourly, about 2 km, longitudes 0-360 (checked 13 Dec 2026).
const GOES = 'https://coastwatch.pfeg.noaa.gov/erddap/griddap/goes_west_Lon0360';
const HOURS = 24;

export interface Satellite {
  grid: Grid;
  /** For each grid point, which entry of `times` its reading came from. */
  from: Uint8Array;
  /** Newest first. */
  times: number[];
}

interface Hour {
  width: number;
  height: number;
  west: number;
  north: number;
  step: number;
  values: Int16Array;
}

function fetchHour(time: string): Promise<Hour> {
  const box = `%5B(${time})%5D%5B(${DATA.south}):1:(${DATA.north})%5D%5B(${DATA.west}):1:(${DATA.east})%5D`;
  return sandboxed<Hour>(
    `${GOES}.ncoJson?sea_surface_temperature${box}&.jsonp=cb`,
    `var v=d.variables, lat=v.latitude.data, lon=v.longitude.data, t=v.sea_surface_temperature.data[0], w=lon.length, h=lat.length;
     var up=lat[h-1]>lat[0], out=new Int16Array(w*h);
     for(var r=0;r<h;r++){var row=t[up?h-1-r:r];for(var c=0;c<w;c++){var x=row[c];out[r*w+c]=(x===null||!(x>5&&x<32))?${NODATA}:Math.round(x*1000)}}
     parent.postMessage({value:{width:w,height:h,west:lon[0],north:up?lat[h-1]:lat[0],step:(lon[w-1]-lon[0])/(w-1),values:out}},'*',[out.buffer])`,
  );
}

/** Each point gets its newest reading from the last day of hourly pictures. */
export async function fetchSatellite(progress: (done: number, of: number) => void): Promise<Satellite> {
  const listed = await sandboxed<string[]>(
    `${GOES}.json?time%5Blast-${HOURS - 1}:1:last%5D&.jsonp=cb`,
    `parent.postMessage({value:d.table.rows.map(function(r){return r[0]})},'*')`,
  );
  const wanted = listed.reverse();
  const hours: (Hour | undefined)[] = [];
  let next = 0;
  let done = 0;
  const worker = async () => {
    while (next < wanted.length) {
      const i = next++;
      hours[i] = await fetchHour(wanted[i]).catch(() => undefined);
      progress(++done, wanted.length);
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);

  const first = hours.find((h) => h);
  if (!first) throw new Error('no satellite pictures arrived');
  const values = new Int16Array(first.values.length).fill(NODATA);
  const from = new Uint8Array(values.length);
  const times: number[] = [];
  hours.forEach((hour, i) => {
    if (!hour || hour.values.length !== values.length) return;
    const index = times.push(Date.parse(wanted[i])) - 1;
    for (let p = 0; p < values.length; p++)
      if (values[p] === NODATA && hour.values[p] !== NODATA) {
        values[p] = hour.values[p];
        from[p] = index;
      }
  });
  const { width, height, west, north, step } = first;
  return { grid: { width, height, west, north, step, values }, from, times };
}

/** When the reading at a position was taken, or undefined if cloud hid it all day. */
export function readingTime({ grid, from, times }: Satellite, lon: number, lat: number): number | undefined {
  const col = Math.round((lon - grid.west) / grid.step);
  const row = Math.round((grid.north - lat) / grid.step);
  if (col < 0 || col >= grid.width || row < 0 || row >= grid.height) return undefined;
  const i = row * grid.width + col;
  return grid.values[i] === NODATA ? undefined : times[from[i]];
}
