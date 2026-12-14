// Fetch temperature values from NOAA's ERDDAP.
//
// ERDDAP sends no browser-access (CORS) header, so a normal fetch is blocked. It does support JSONP,
// which means running a script from NOAA. That script runs inside a sandboxed frame with no access
// to this app or its saved data, and only hands numbers back.
import { DATA, ERDDAP } from './config';
import { NODATA, type Grid } from './sst';

export function sandboxed<T>(url: string, reduce: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const frame = document.createElement('iframe');
    frame.setAttribute('sandbox', 'allow-scripts');
    frame.style.display = 'none';
    const fail = (why: string) => (done(), reject(new Error(why)));
    const timer = window.setTimeout(() => fail('NOAA took too long to answer'), 180_000);
    const done = () => {
      window.clearTimeout(timer);
      window.removeEventListener('message', onMessage);
      frame.remove();
    };
    const onMessage = (e: MessageEvent) => {
      if (e.source !== frame.contentWindow) return;
      if (e.data?.error) return fail(e.data.error);
      done();
      resolve(e.data.value as T);
    };
    window.addEventListener('message', onMessage);
    const src = url.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
    frame.srcdoc =
      `<script>function cb(d){try{${reduce}}catch(e){parent.postMessage({error:'Unexpected data from NOAA'},'*')}}<\/script>` +
      `<script src="${src}" onerror="parent.postMessage({error:'NOAA could not be reached'},'*')"><\/script>`;
    document.body.append(frame);
  });
}

/** Time of the newest day NOAA has, as an ISO string. */
export const latestTime = () =>
  sandboxed<string>(`${ERDDAP}.json?time%5Blast%5D&.jsonp=cb`, `parent.postMessage({value:d.table.rows[0][0]},'*')`);

/** Every MUR value in the area for one day, at full resolution. */
export async function fetchGrid(time: string): Promise<Grid> {
  const box = `%5B(${time})%5D%5B(${DATA.south}):1:(${DATA.north})%5D%5B(${DATA.west}):1:(${DATA.east})%5D`;
  const raw = await sandboxed<{ width: number; height: number; west: number; north: number; values: Int16Array }>(
    `${ERDDAP}.ncoJson?analysed_sst${box}&.jsonp=cb`,
    `var v=d.variables, lat=v.latitude.data, lon=v.longitude.data, t=v.analysed_sst.data[0], w=lon.length, h=lat.length;
     var out=new Int16Array(w*h);
     for(var r=0;r<h;r++){var row=t[h-1-r];for(var c=0;c<w;c++){var x=row[c];out[r*w+c]=(x===null||!(x>-5&&x<32))?${NODATA}:Math.round(x*1000)}}
     parent.postMessage({value:{width:w,height:h,west:lon[0],north:lat[h-1],values:out}},'*',[out.buffer])`,
  );
  const sea = raw.values.reduce((n, v) => n + (v === NODATA ? 0 : 1), 0);
  if (raw.values.length !== raw.width * raw.height || sea < raw.values.length * 0.2) throw new Error('NOAA sent an incomplete grid');
  return { ...raw, step: 0.01 };
}
