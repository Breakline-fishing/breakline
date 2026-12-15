# Breakline

Sea temperature, temperature breaks and your GPS position on an iPad, working with no reception. **Not for navigation.**

App: https://breakline-fishing.github.io/breakline/

## Put it on the iPad (once)
1. Open the link above in **Safari**.
2. Share button → **Add to Home Screen** → Add.
3. Open **Breakline from the home screen**. It keeps its own storage, separate from Safari.
4. Allow location when asked.

## Before every trip (needs internet)
1. Open Breakline from the home screen.
2. Tap **Download** and wait for **✓ Offline ready** at the top right. The first time is about 35 MB (map and temperatures); after that about 4 MB. Tap the tick to see the data dates. It turns amber when the data is more than 2 days old.

Tap the **target button** once to allow the compass, and turn on **Settings (cog) → Screen stays on** while fishing. A locked screen stops the GPS and the track.

## On the water
- **Bottom bar**: speed, course, temperature at the boat, nearest break, position (tap it to change format).
- **Tap** the chart: temperature, break strength, distance and true bearing from you.
- **Waypoint** drops one at the boat; **press and hold** the chart drops one there. Tap it to rename or delete it.
- **Measure**: tap two or more points. Tap Measure again to finish.
- **N-UP / C-UP**: north up, or your course up with the chart following you.
- **Depth contours** (in Layers, on to start): 5 to 2000 m, labelled. Zoomed right out only the deeper lines show.
- **Sea height, current, chlorophyll** (in Layers, off to start): purple lines every 5 cm of sea height above or below usual (dashed is lower), flowing lines for the current with arrowheads (brighter and thicker is faster, pink glow where it is faster than the water around it), and green lines at 0.2, 0.5 and 1 mg/m³ of chlorophyll, which can also be shown as the colour. Tap for the figures. Sea height is on a coarse grid of about 25 km, and is 2 to 3 days behind. Currents are a computer model on a grid of about 8 km, for each temperature day, without tide. Chlorophyll takes each spot's newest reading from the last 7 days, so some of it is older, and water near land and harbours can read falsely high.
- **Latest satellite** (in Layers, off to start): the newest reading at each spot from the last 24 hours, blank where cloud hid it. Tap for the temperature and when it was read. Break lines, the bottom bar and night readouts still use the daily map.
- **Best trolling areas** (in Layers, off to start): violet zones over the water that scores best for the target fish chosen there, worked out on the iPad for the day shown, with no extra download. A spot scores for being in the fish's temperature range, for being 0.5–2 nm from a strong break, for a sharp current edge (more if it lines up with the break), and for a break that stayed in place over the downloaded days. Only water scoring 55 or more is shaded, and never more than the best 10%; the best three zones are numbered. Tap a zone for its score, the reasons, and distance and bearing from the boat; **Go to** draws a course line, and **Plan trolling run** suggests a line along the zone's best edge, which **Save route** keeps. Settings has the fish and their temperatures (add or delete them), how much each part counts (**Reset to defaults**), and an optional **Max range** from the boat or the map centre, beyond which water is greyed out. **Mark fish** also saves the score at that spot. Depth is not used. The score is a guide built from satellite temperature and a current model, not tested against catches: treat it as a starting point.
- **Layers**: temperature, breaks and their strength, isotherms, seamarks, track.
- **Settings → Export GPX → Save GPX file** shares your waypoints, saved trolling routes and tracks, for Files, AirDrop or your chartplotter.

## Night / helm mode
Tap **Night** at the top right; **Day mode** (bottom right) goes back. The screen turns dim red with large readouts.
- **Nearest break**: distance, true bearing and time at your current speed, with the temperature here and on the far side of the line.
- **Mark fish** drops a waypoint at the boat.
- **Go to break** draws a course line to the nearest **strong** break. Tap **Stop going** to clear it.

Turn on **Screen stays on** before switching to night mode. A straight course line ignores land and hazards.

## Test it offline
Flight mode on → close the app completely (swipe it away) → reopen from the home screen. The map, three days of temperature and the breaks should all be there.

## What the data is
- Temperature: NASA JPL MUR values from NOAA ERDDAP, daily, 0.01° (about 1 km), **about 2 days behind**. It fills cloud gaps, so it is smoothed.
- NOAA's server only allows a browser to read it by running a small script from NOAA. The app does that in a sealed frame with no access to your saved data.
- Latest satellite: NOAA GOES-West (G-18) hourly sea temperature, about 2 km, from the same NOAA server. Real readings, not gap-filled, so expect holes and some noise.
- Currents: E.U. Copernicus Marine Service global analysis and forecast (generated using E.U. Copernicus Marine Service information), read from its public store.
- Sea height: NOAA CoastWatch blended altimetry. Chlorophyll: NASA Aqua MODIS, about 4 km. Both from NOAA servers.
- Breaks: worked out in the app from that temperature when you download. The figure on a line is the warm side minus the cold side, each about 8 km out. Strong is 1 °C or more, medium 0.5–1 °C. Lines under 3 nm are dropped. Sharp or weak fronts can be softened or missed.
- Depth contours: © LINZ (Toitū Te Whenua), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), from their 1:90,000–1:350,000 (and, zoomed out, broader) hydrographic data, simplified. **Not a chart and not for navigation**: they can miss rocks and shoals.
- Map and seamarks: © OpenStreetMap contributors (ODbL), map tiles by Protomaps. Seamarks are not an official chart.

## Change the app
```bash
npm install
```
```bash
npm test
```
```bash
npm run deploy
```
Refresh the depth contours with `python3 scripts/contours.py` (needs `LINZ_API_KEY` in `.env`). Refresh the seamarks with `node scripts/seamarks.mjs`. The full spec and its Python work are on the local `full-version` branch.
