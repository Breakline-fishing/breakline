# Quick version: SST break map for our iPad, built in one evening (prompt for Claude Code)

> Paste this into Claude Code in an empty folder. Goal: **a working app on my iPad tonight.** Speed matters more than polish.

## What to build

A single-page web app (PWA) that I add to my **cellular iPad's home screen** (it has built-in GPS). It shows recent sea-surface temperature and temperature fronts (breaks) around north-east NZ, plus my live position, so I can find game fish. It's personal use only. It is not for navigation.

## Hard rules for speed

- **No backend, no data processing, no build pipeline beyond Vite.** Display data that's already published as images or map tiles.
- Use **MapLibre GL JS**, plain TypeScript, and Vite. No React.
- Host it on **GitHub Pages** (I have a GitHub account). Give me the exact commands.
- **Never guess a URL or layer name.** Test each one in the browser first. If a source fails (for example because of CORS), tell me and use the next option.
- Stop and show me the app working on the iPad as early as possible, then add the extras.

## Layers (use data that's already rendered)

1. **Sea temperature, colour layer.** Try these in order:
   - The NASA GIBS WMTS MUR sea-surface-temperature layer (daily, about 1 km). Find the exact layer ID in the GIBS capabilities document.
   - A NOAA ERDDAP `transparentPng` image for our area from `jplMURSST41` on https://coastwatch.pfeg.noaa.gov/erddap (MapLibre image source).
2. **Temperature fronts (the breaks).** These come from NOAA's ACSPO products, which include their own front detection (`sst_front_position`). Try ERDDAP on https://coastwatch.noaa.gov/erddap: find the most recent near-real-time ACSPO dataset with a front variable, and show it as a `transparentPng` overlay. If no front layer is easy to get, add a toggle that draws **isotherm contours** from the ERDDAP image instead, using ERDDAP's contour graph option.
3. **Optional, only if it works first time:** a Copernicus Marine WMTS layer for surface currents. Skip it if it needs a login or fails CORS.
4. **Base map:** OpenStreetMap plus the OpenSeaMap seamark overlay.

Default area: latitude −39.0 to −33.0, longitude 171.5 to 179.0.

## How we'll use it (this drives the design)

**We have no reception on the water.** The night before or the morning of a trip, I'll open the app at home or at the marina, press one button, and download the latest data. On the water, the app must work **100% offline** for the whole day. GPS works without reception on this iPad.

## Features (in this order; stop and show me after number 3)

1. **"Download for trip" button (the most important feature).** One tap downloads everything needed for the whole area:
   - the latest SST image
   - the latest fronts
   - the **previous 2 days** of both, so I can see which way the breaks are moving
   - base-map and seamark tiles from zoom 6 to 12 (lower the zoom range if it's too large).

   Show progress and total size, and show a clear "✓ Ready for offline: data from [date]" message when it's done. Save everything in the iPad's storage (IndexedDB/Cache API via Workbox), and keep it until the next download replaces it. Warn me if the saved data is more than 2 days old.
2. **A full-screen map that works fully offline,** with:
   - the SST layer, the fronts layer, an opacity slider and a colour legend
   - a day switcher (today / yesterday / 2 days ago)
   - the data date always visible.
3. **My live GPS position** and heading (high-accuracy Geolocation API), a "centre on me" button, and a "keep screen awake" toggle (Wake Lock API). Also save the day's track on the iPad.
4. **Tap** anywhere to see distance and bearing from me. **Long-press** to drop a waypoint (saved on the iPad). **GPX export** of waypoints and the track.
5. A dark mode and big buttons.

**Test offline properly:**
- Turn on flight mode.
- Fully close the app.
- Reopen it from the home-screen icon.
- Check everything still loads.

iPad home-screen web apps keep their own storage. Make sure the download is saved inside the installed app, not only in Safari.

## Done when

On my iPad, after pressing "Download for trip" at home, I can:
1. turn on flight mode
2. fully close and reopen the app
3. see the latest SST, the fronts and the previous days around Northland and the Bay of Plenty, with the map at fishing-level zoom and my GPS dot moving.
