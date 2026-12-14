# Breakline: a personal fishing plotter with ocean-data overlays, for our iPad (build spec for Claude Code)

> Save this as `SPEC.md` in an empty project folder, open Claude Code there, and say: **"Read SPEC.md and start Phase 0."**

---

## Your role and how to work

You're building a **personal app for one cellular iPad (with built-in GPS)** on our game-fishing boat, which is based in Auckland, NZ. It has one user, no accounts and no app store. I have a GitHub account. I'm not a professional developer, so give me exact commands to run and a short README.

- **Start in plan mode.** Ask me the questions below, then show me your plan for Phases 0 and 1.
- **Build in phases.** Stop at the end of each one, show me how to run what you built, and wait for my OK before moving on.
- **Never guess a data URL, product ID, variable name or unit.** Check each one by actually requesting it, and record what you find in `docs/data-sources.md`.
- **Test the maths** (break detection, unit conversion, current vectors) with synthetic data where you know the answer.
- **Keep secrets in GitHub Actions secrets or `.env`**, never in committed files.
- **Commit at the end of each phase.**

## What it is

The look and workflow should feel like a **marine plotter with an oceanographic workspace**, similar in spirit to TIMEZERO and its Ocean-O overlays:

- a full-screen chart
- stackable data layers
- a time slider (past satellite data and forecast)
- a depth slider for data below the surface
- a cursor readout of every layer at the tapped point
- a filter that highlights where conditions match what we're targeting.

**This is our own app.** Don't copy TIMEZERO's (or anyone's) name, logo, icons, colour schemes, layouts or code. Use our own design.

The goal is to find water that holds game fish (marlin, tuna, mahimahi), using temperature breaks, eddies, current edges, colour (chlorophyll) breaks and temperature at depth.

Show a small permanent notice: "Not for navigation."

## Questions to ask me first

1. What internet do we have offshore: Starlink, coastal 4G, or none?
2. Which target species, and what water-temperature band for each? **Don't invent fish biology. I'll give you the numbers.**
3. GitHub Pages on a free account needs a **public** repo, so anyone with the link could see our break maps (but not our waypoints, which stay on the iPad). Is that OK, or should we use an alternative?
4. What is the brand and model of the chartplotter and transducer, and is the network NMEA 0183 or NMEA 2000? (Only needed for Phase 5.)

## Architecture (simple; nothing runs at home)

- **Processing:** Python scripts (xarray, numpy, scipy, scikit-image and the `copernicusmarine` toolbox) run on a **GitHub Actions schedule**. They download each dataset for our area only, process it, and publish **compact data grids**, not just pictures. For example, use quantised values packed into PNGs, or small float16 binaries. Each grid comes with a `manifest.json` that lists layers, times, depths, units, value ranges, sources and timestamps.
- **App:** a PWA built with Vite, TypeScript and MapLibre GL JS, hosted on **GitHub Pages** and added to the iPad home screen. **Colour and filter the data in the browser** (WebGL), so the colour ramps, readouts, depth slider and filters all work instantly and offline.
- Our area is small, so grids are small. At 1/12°, our area is about 72 × 90 cells per depth level. Keep a **total size budget** for offline data (start at 150 MB) and show it in the app.
- **There is no backend, database or login.** If GitHub can't do something we need, tell me before adding anything.

**Default area:** latitude −39.0 to −33.0, longitude 171.5 to 179.0.

## Data layers and sources (check every one in Phase 0)

| Layer | Source (verify) | Notes |
|---|---|---|
| **SST, hourly satellite** | Himawari-9 AHI, NOAA ACSPO L3C, 0.02°, hourly. THREDDS: https://coastwatch.noaa.gov/thredds/catalog/gridH09AHINRTL3CWW00/catalog.html · HTTPS: https://coastwatch.noaa.gov/data/pub0014/coastwatch/sst/nrt/ahi/h09/ | Freshest data, but has holes where there's cloud. Also includes NOAA's own `sst_front_position` and `sst_gradient_magnitude`. Subset to our bounding box on the server. |
| **SST, gap-filled daily** | MUR v4.1, 0.01°, ERDDAP: https://coastwatch.pfeg.noaa.gov/erddap/griddap/jplMURSST41 (`analysed_sst`) | No cloud holes, but smoother. Use as the cloudy-day fallback. |
| **Water temperature at depth** | Copernicus Marine `GLOBAL_ANALYSISFORECAST_PHY_001_024`: 1/12°, 50 depth levels, 10-day forecast, updated daily | Keep the depths from 0 to about 500 m (confirm the exact levels). This is the depth-slider layer. |
| **Currents (surface and at depth)** | Same Copernicus product (eastward/northward velocity) | Draw as arrows and/or animated particles. Also show current speed as a colour layer. |
| **Sea surface height (altimetry)** | Copernicus: either the model's SSH from the product above, or the satellite NRT sea-level product (find the NRT counterpart of `SEALEVEL_GLO_PHY_L4_MY_008_047`) | Shows eddies: highs are warm-core eddies and lows are cold-core eddies. Draw contour lines over the colour layer. |
| **Mixed layer / thermocline depth** | Same Copernicus physics product (mixed-layer thickness) | |
| **Chlorophyll (water colour)** | Copernicus ocean colour or biogeochemistry products (find the best NRT product for our area; NOAA VIIRS on ERDDAP is the backup) | Use a log scale. Also run break detection on chlorophyll ("colour breaks"). |
| **Wind and swell** | Copernicus wave forecast, plus a wind source such as Open-Meteo (check its terms) | Low priority. |
| **Base map** | OpenStreetMap with the OpenSeaMap seamark overlay (follow their tile policies); LINZ georeferenced chart images from the LINZ Data Service as an optional layer | |
| **Bathymetry** | GEBCO or LINZ, as contour lines | Important for drop-offs. |

Copernicus Marine needs a free account. Store the login as GitHub secrets. Show attributions for every source in the app.

## Break detection (SST, and the same method for chlorophyll)

1. **Composite:** for each pixel, take the most recent good-quality Himawari value from the last 24 hours, and record its age.
2. **Clean:** apply a 3×3 median filter, mask out land, and erode cloud edges by 1–2 pixels (cloud edges create fake fronts).
3. **Gradient:** run a Sobel filter with metric spacing (scale by cos(latitude)), giving °C per km.
4. **Lines:** use a Canny-style method with non-maximum suppression and hysteresis thresholds (weak 0.1 °C/km, strong 0.3 °C/km; both are settings). Drop segments under 2 km. Output GeoJSON with these properties: gradient, warm-side value, cold-side value, age and source.
5. **Isotherms:** draw contours at my target temperatures.
6. **Fallback:** if Himawari covers less than 40% of the area, use MUR and label it "gap-filled, lower confidence".
7. **Tests:**
   - A known synthetic front is found within 1 pixel.
   - A uniform field produces no breaks.
   - Cloud-hole edges produce no false breaks.
   - Unit conversions are correct.

## The app (iPad, landscape, built to look like a plotter)

**Layout:** a full-screen chart, a collapsible layer panel on one side, and a bottom bar with live GPS data (SOG, COG, position) and the time/depth controls. Use a dark theme by default, a dim-red night mode and large touch targets.

**Layers panel:** turn each layer on or off and set its opacity. Show a legend with the colour ramp, plus a "stretch to view" button so small differences stand out. Allow several layers at once, for example SST colour with SSH contours, current arrows and break lines on top.

**Time slider:** one slider that scrubs from the satellite past (the last 48 hours) into the model forecast (up to 10 days), with a play button. Label clearly which data is observed and which is forecast.

**Depth slider:** for temperature and currents at depth, step through the depth levels (0, 10, 20, 50, 100, 200 m and so on).

**Cursor readout:** tap anywhere to see every available layer at that point (SST, temperature at the selected depth, current speed and direction, SSH, chlorophyll, mixed-layer depth and water depth), plus distance and bearing from the boat and the data age of each layer.

**Fishing filter (the "where should we go" view):** I set rules, and the app shades only the water that matches all of them. For example:
- SST between my target values
- within X nm of a strong break
- chlorophyll below Y
- SSH above Z
- current speed above W.

Save each set of rules as a named preset (for example "Marlin – summer").

**Boat:** show the boat's position and heading from the iPad's GPS (high-accuracy Geolocation API) and a track of the trip. Add a "centre on boat" button and a "keep screen awake" toggle (Screen Wake Lock API); Safari stops giving the app GPS when the screen locks.

**Go to:** tap a break or point to draw a line from the boat, with bearing, distance and ETA.

**Waypoints and export:** save waypoints on the iPad, and export waypoints, break lines (as routes) and tracks as **GPX** for the boat's chartplotter.

**Offline:** a "Download for trip" button caches all the layers, the forecast days and the map tiles for a chosen area. Show the download size first. The app shows clearly how old every cached layer is.

## Phases

**Phase 0: Data check**
- Set up the repo, then confirm every source in the table for our area. You'll need my Copernicus login.
- Write `docs/data-sources.md` (URL or product ID, variables, units, resolution, depths, update time, latency and licence).
- *Done when:* one command prints a summary of the latest value range of each layer for our area.

**Phase 1: Processing**
- Build SST breaks, isotherms and the MUR fallback, plus Copernicus temperature at depth, currents, SSH, mixed layer and chlorophyll, all exported as compact grids with the manifest.
- Set up the scheduled GitHub Actions and write the tests.
- *Done when:* the Actions run on schedule, and a quick-look PNG for each layer is published.

**Phase 2: Plotter core**
- Build the chart, SST layer, breaks, isotherms, GPS boat and track, cursor readout, Go to, time slider, waypoints and GPX export, with offline support and installation on the iPad.
- *Done when:* on the iPad in flight mode, I can see the latest breaks and my live position.

**Phase 3: Ocean-data layers**
- Add temperature at depth with the depth slider, current arrows and particles, SSH contours, mixed layer, chlorophyll and colour breaks, and the forecast part of the time slider.
- *Done when:* I can step through depth and the 10-day forecast smoothly on the iPad, offline.

**Phase 4: Fishing filter and polish**
- Build the rule-based fishing filter and presets, bathymetry contours, and wind and swell.
- Then tune performance on the iPad.

**Phase 5 (optional): Boat sensors**
- Connect to a Signal K server on the boat over WebSocket to get `environment.water.temperature` (in kelvin) and `environment.depth.belowTransducer` (check both paths against the Signal K spec).
- Colour the track by measured water temperature, and alert when the temperature changes by at least 0.5 °C within 0.5 nm.
- Include a replay simulator.

## Out of scope

Radar, sonar, AIS, autopilot, rendering S-57/S-63 ENC charts, accounts, Android or phone layouts, and app-store apps.
