# Make an atom map of your own country or city

This guide takes you from nothing to your own living map. Steps 1–4 are enough for a good-looking
result. Step 5 adds official data so traffic, trains and flights match reality, and step 6 translates
the interface.

- [1. Install](#1-install)
- [2. Write `region.json`](#2-write-regionjson)
- [3. Build](#3-build)
- [4. View and set the start view](#4-view-and-set-the-start-view)
- [5. Add your own data (optional)](#5-add-your-own-data-optional)
- [6. Add your language](#6-add-your-language)
- [7. Tuning](#7-tuning)
- [A single city](#a-single-city)
- [Large countries](#large-countries)
- [Troubleshooting](#troubleshooting)

## 1. Install

You need Python 3.10 or newer.

```bash
pip install -r requirements.txt     # numpy, shapely, pyproj, pyshp, requests, pillow
```

The browser app has no dependencies.

## 2. Write `region.json`

Create `regions/<id>/region.json`. `<id>` is a short lowercase name such as `estonia` or `bavaria`.

```json
{
  "id": "estonia",
  "name": { "en": "Estonia", "et": "Eesti" },
  "locale": "et",
  "iso3": "EST",
  "iso2": "EE",
  "neighbors": ["LVA", "RUS"],
  "geofabrik": "europe/estonia",
  "projection": { "crs": "auto" },
  "timezone": { "utc_offset": 2, "dst": "eu" }
}
```

| Field | Required | Meaning |
|---|---|---|
| `id` | yes | Same as the folder name. |
| `name` | yes | Display name per language code; the title shows the one for the active language (fallback `en`). |
| `locale` | – | Default interface language (`en`, `lv`, or one you add, see step 6). Visitors can override it with `?lang=`. |
| `iso3` | yes | ISO 3166-1 alpha-3 code. The country border comes from [geoBoundaries](https://www.geoboundaries.org/). |
| `iso2` | yes | ISO alpha-2 code. Selects airports from [OurAirports](https://ourairports.com/). |
| `neighbors` | – | ISO3 codes of the neighbouring countries. Used only to tell the land border from the coastline. |
| `geofabrik` | yes | Path of the OpenStreetMap extract on [download.geofabrik.de](https://download.geofabrik.de/), e.g. `europe/estonia`, `north-america/us/vermont`, `europe/germany/bayern`. |
| `projection` | – | `{"crs": "auto"}` gives a transverse Mercator centred on your region, which suits almost every region. You can also give a national grid, e.g. `{"crs": "EPSG:3059", "origin": [538000, 309000]}`. The origin shifts the map so it sits around (0, 0) km. |
| `extent` | – | `[lon_min, lat_min, lon_max, lat_max]`. Defaults to the country plus a margin. Set it to crop a country down to a city (see [A single city](#a-single-city)). |
| `timezone` | – | `utc_offset` in hours and `dst` set to `"eu"`, `"us"` or `"none"`. Drives the sun and the day/night cycle. |
| `main_airport` | – | IATA code of the airport whose flights are simulated. Defaults to the first international airport. |
| `home_view` | – | The start camera. Easiest to capture with **P** in the app (step 4). |
| `inputs` | – | Override the names of the optional data files. By default `cities.json`, `transport.json` and `aviation.json` in the region folder are used if they exist. |
| `credits` | – | Attribution line shown in the footer. |
| `traffic` | – | Default daily traffic by road class: `{"rural_aadt": [9000, 5500, 2600, 900, 280], "urban_aadt": [25000, 18000, 12000, 6000, 2200]}`. The five classes are motorway, trunk, primary, secondary, tertiary. |
| `max_lights` | – | Upper limit on building lights. Default 2 000 000. |
| `terrain_zoom` | – | Elevation tile zoom. Chosen automatically so that at most about 120 tiles are downloaded. |

`regions/luxembourg/region.json` is a complete minimal example. `regions/latvia/` shows every optional
file.

## 3. Build

```bash
python tools/pipeline/build.py estonia
```

The first run downloads the OSM extract, borders, elevation tiles and the airport lists into
`.downloads/estonia/`. Expect anywhere from about 100 MB to several GB, depending on the country.
After that the build processes everything into `data/estonia/`.

Steps you can also run one by one (each takes the region id):

| Script | Does | Output |
|---|---|---|
| `fetch.py` | downloads raw data (skips files it already has) | `.downloads/<id>/`, `.cache/<id>/terrain.npz` |
| `build_geo.py` | coast and border, railways, the 1 km elevation grid, the road graph | `data/<id>/geo.*` |
| `build_sim.py` | cities, train lines, ports, ferries, airports, routes | `data/<id>/sim.*` |
| `build_lod.py` | building lights; road and river paths with traffic volumes, in LOD order | `data/<id>/flow.*`, `lights.*` |

Run `build.py <id> --no-fetch` to rebuild after you edit inputs without downloading anything again.

## 4. View and set the start view

```bash
python tools/serve.py 8765 --open
```

Open `http://127.0.0.1:8765/?region=estonia`. To make your region the default, set `DEFAULT_REGION` in
`src/config.js`.

Move the camera to the view you like and press **P**. The view is copied to the clipboard and also
printed in the browser console, like this:

```json
"home_view": {"x": -12.32, "y": 16.28, "dist": 573.5, "yaw": 0.04, "pitch": 1.52, "aspect": 1.669}
```

Paste it into `region.json` and rebuild with `--no-fetch`; that step only takes seconds. The `aspect`
value keeps the same width in view in narrower windows.

## 5. Add your own data (optional)

Every file is optional and every field not marked required can be left out. Coordinates are WGS84
decimal degrees. Waypoint lists use `[lon, lat]` pairs.

### `cities.json`: official city list

Without this file, cities come from OSM `place=city|town` nodes that carry a `population` tag. That is
usually incomplete, so a statistics-office list is better.

```json
{
  "cities": [
    { "name": "Tallinn", "population": 461000, "lat": 59.437, "lon": 24.745,
      "type": "capital", "admin": "Harju County", "area_km2": 159.2 }
  ]
}
```

Required: `name`, `population`, `lat`, `lon`.

`type` is any string. The hover card translates it through `type.<value>` in `src/i18n.js`, with
built-in values `capital`, `city`, `town` and `village`. Villages are left out of the "fly to" list.
Population sets the size of the city glow and decides which labels show first.

### `transport.json`: traffic, trains and sea

```json
{
  "roads": [
    { "ref": "1", "name": "Tallinn - Narva", "aadt_length_weighted": 12000,
      "segments": [ { "from_km": 0, "to_km": 12, "aadt": 41000 }, { "from_km": 12, "to_km": 60, "aadt": 15000 } ] }
  ],
  "regional_roads": [ { "ref": "11", "aadt_length_weighted": 6500 } ],
  "road_hourly_profile": [0.18, 0.1, 0.07, 0.07, 0.12, 0.3, 0.62, 0.95, 1, 0.78, 0.7, 0.72,
                          0.75, 0.76, 0.8, 0.9, 1, 0.98, 0.82, 0.62, 0.48, 0.4, 0.32, 0.24],

  "rail_lines": [
    { "name": "Tallinn – Tartu", "trains_per_day_each_way": 12, "duration_min": 130,
      "stations": [ { "name": "Tallinn", "lat": 59.440, "lon": 24.737 }, { "name": "Tartu", "lat": 58.373, "lon": 26.708 } ] }
  ],
  "freight_corridors": [
    { "name": "Port – border", "freight_trains_per_day": 6, "nodes": [ { "lat": 59.47, "lon": 24.95 }, { "lat": 59.37, "lon": 28.19 } ] }
  ],

  "ports": [ { "name": "Muuga", "type": "large", "lat": 59.50, "lon": 25.00 } ],
  "ferries": [ { "id": "tallinn-helsinki", "name": "Tallinn – Helsinki", "per_week": 70,
                 "waypoints": [[24.77, 59.45], [24.80, 59.70], [24.95, 60.10]] } ],
  "shipping_lanes": [ { "name": "Gulf of Finland", "ships_per_day": 120,
                        "waypoints": [[22.0, 59.3], [25.0, 59.7], [28.0, 60.0]] } ]
}
```

- **Roads** are matched by their OSM `ref` tag. `aadt` is the annual average daily traffic (vehicles per
  day). `segments` are counting sections measured in km from the road's start, which is the first city
  named in `name` before " - ". Roads you don't list get the class defaults from `region.json → traffic`.
  The number of cars drawn on a road is `AADT × length / (24 × speed)`, multiplied by three for visibility.
- **Rail lines.** Stations are snapped to the nearest OSM track (within 3 km) and joined by shortest
  paths, so you only list stations. Trains depart evenly between 05:00 and 23:36 and stop 50 s at each
  station. Without `rail_lines`, the longest OSM rail lines become lines automatically.
- **Ferries and shipping lanes.** Waypoints run from the port out to sea. Keep them over water and let them
  run past the map edge.

### `aviation.json`: airports and flights

Without this file, airports come from OurAirports (`iso2`, with runway thresholds) and the main
airport gets 32 synthetic routes evenly around the compass.

```json
{
  "airports": [
    { "name": "Tallinn", "iata": "TLL", "icao": "EETN", "type": "international", "lat": 59.413, "lon": 24.833,
      "runways": [ { "ident": "08/26", "length_m": 3480, "thresholds": { "08": [24.797, 59.410], "26": [24.870, 59.416] } } ] }
  ],
  "routes": [
    { "from": "TLL", "to_iata": "HEL", "city": "Helsinki", "lat": 60.317, "lon": 24.963,
      "weekly": 28, "weekly_winter": 21, "weekly_summer": 35 }
  ],
  "overflights": [ { "name": "Helsinki – Central Europe", "entry": [24.5, 59.9], "exit": [22.0, 57.5], "per_day": 80, "fl": "FL360" } ],
  "hourly_profile": [0.4, 0.1, 0.03, 0.02, 0.05, 0.3, 0.86, 1, 0.72, 0.8, 1, 0.96, 0.8, 0.72, 0.84, 0.92, 0.84, 0.8, 0.74, 0.76, 0.72, 0.8, 0.98, 0.76],
  "daily_movements": 120,
  "runway_usage": { "share": { "26": 0.6 } }
}
```

Each route's frequency comes from `weekly_winter` or `weekly_summer` (by date), otherwise `weekly`.
Flights depart along the route's great-circle bearing and arrivals come in from that same direction.
`type` is one of `international`, `regional`, `military` or `airfield`; small airfields get light
aircraft circling them by day. `runway_usage.share` gives how often the first runway end is in use.

## 6. Add your language

1. In `src/i18n.js`, copy the `en: { … }` block, rename it (for example `et`) and translate the values.
2. Set `"locale": "et"` in your `region.json`, or open the page with `?lang=et`.

The browser formats dates and numbers itself (`Intl`), so weekday and month names need no translation.
City type names use the `type.<value>` keys.

## 7. Tuning

| What | Where |
|---|---|
| How fast atoms multiply when zooming (full-detail distance per layer) | `FULL` in `src/main.js` |
| Number of cars per real car (default ×3) | `poolK` in `src/main.js` |
| Light colours, sizes and brightness | `buildWorld()` in `src/world.js` |
| Size and brightness of the city glow | `drawHalos()` in `src/world.js` |
| Default relief exaggeration | `relief: 14` in `src/main.js`, `#relief` in `index.html` |
| Bloom, exposure, grain | `src/gl/post.js` |
| Car colours and sizes | fragment and vertex shaders in `src/gl/flow.js` |

## A single city

Use the extract of the country or state the city is in and crop it with `extent`:

```json
{
  "id": "vienna", "name": { "en": "Vienna", "de": "Wien" }, "locale": "de",
  "iso3": "AUT", "iso2": "AT", "geofabrik": "europe/austria",
  "projection": { "crs": "auto" },
  "extent": [16.15, 48.10, 16.60, 48.33],
  "timezone": { "utc_offset": 1, "dst": "eu" }
}
```

Lights, roads and rivers are clipped to the extent. Then press **P** to save a closer home view.

## Large countries

- Prefer a Geofabrik sub-region (state or province). Whole large countries mean huge downloads and
  tens of millions of buildings.
- `max_lights` caps the building lights. The order is random, so the cap is an even sample.
- Processing time is dominated by reading the buildings and roads shapefiles. Expect a few minutes per
  10 million buildings.
- The browser keeps every static atom in GPU memory, about 36 bytes each. Two million lights is about
  70 MB, which is fine on any current GPU.

## Troubleshooting

| Symptom | Fix |
|---|---|
| `region.json not found` in the browser | Build the region first. The page loads `data/<id>/`, not `regions/<id>/`. |
| Blank page, error about modules or CORS | Serve the folder with `tools/serve.py`; don't open `index.html` directly. |
| Edits don't show | `tools/serve.py` disables caching. With another server, hard-reload (Ctrl+Shift+R). |
| `geoBoundaries` download fails | Check the ISO3 code. The API is <https://www.geoboundaries.org/api/current/gbOpen/EST/ADM0/>. |
| No trains | Your OSM extract has no long rail lines. Add `rail_lines` to `transport.json`. |
| No aircraft | OurAirports has no scheduled airport for your `iso2`. Add `aviation.json`, or set `main_airport`. |
| Ferries cross land | Add more waypoints. Lines between waypoints are straight. |
