# Data sources

Phase 0 was paused partway (13 December 2026) in favour of `QUICK_SPEC.md`. Only what was actually requested is listed as checked.

Area: latitude −39.0 to −33.0, longitude 171.5 to 179.0.

## MUR SST v4.1 (checked)
- ERDDAP: `https://coastwatch.pfeg.noaa.gov/erddap/griddap/jplMURSST41`
- Variable `analysed_sst`, degree_C, 0.01°, daily (09:00Z). NaN over land.
- Latest time on 12 Dec 23:45Z was 2026-12-11T09:00Z.
- A subset request for our area returned values (samples 17.7 to 18.4 °C).
- Licence (from dataset metadata): free to use and redistribute under the JPL PO.DAAC data policy; no warranty, not for legal use.

## Himawari-9 AHI ACSPO L3C (partly checked)
- Files: `https://coastwatch.noaa.gov/data/pub0014/coastwatch/sst/nrt/ahi/h09/l3c/<year>/<day-of-year>/`
- THREDDS: `https://coastwatch.noaa.gov/thredds/catalog/gridH09AHINRTL3CWW00/catalog.html`
- Hourly, full grid 18000 x 9000, about 35 MB a file. The 21:00Z file was modified at 23:20Z.
- `sea_surface_temperature`: kelvin = raw × 0.01 + 273.15. `quality_level` 5 = clear sky.
- OPeNDAP attributes are readable. Opening the dataset with xarray failed with an I/O error; server-side subsetting is **not confirmed**.
- `sst_front_position` and `sst_gradient_magnitude` were **not confirmed** (the attribute listing read was truncated).

## Chlorophyll, VIIRS backup (listed only)
- On `coastwatch.pfeg.noaa.gov/erddap`: `nesdisVHNnoaa20chlaDaily` (NOAA-20, near real-time, 4 km, daily). The S-NPP series ends 2026-11-02. No data request made.

## Not yet checked
Copernicus Marine (no login set up), sea level, waves, wind, OpenStreetMap and OpenSeaMap tiles, LINZ, bathymetry.
