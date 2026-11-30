# Data sources, licences and estimates

## Used for every region (downloaded by `tools/pipeline/fetch.py`)

| Source | Used for | Licence |
|---|---|---|
| [OpenStreetMap](https://www.openstreetmap.org/) via [Geofabrik](https://download.geofabrik.de/) shapefile extracts | buildings (lights), roads, railways, trams, stations, rivers, places | © OpenStreetMap contributors, [ODbL 1.0](https://opendatacommons.org/licenses/odbl/) |
| [geoBoundaries](https://www.geoboundaries.org/) gbOpen ADM0 | country outline, coastline vs. land border | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) (each boundary names its original source) |
| [AWS Terrain Tiles](https://registry.opendata.aws/terrain-tiles/) (terrarium) | 1 km elevation grid for the relief | open data from SRTM, GMTED, ETOPO1 and others — [attribution](https://github.com/tilezen/joerd/blob/master/docs/attribution.md) |
| [OurAirports](https://ourairports.com/data/) | airports and runway thresholds when a region has no `aviation.json` | Public Domain |

**The files in `data/<region>/` are derived from OpenStreetMap and therefore fall under the ODbL.** If
you publish them or a map made from them, credit "© OpenStreetMap contributors". The app's footer does
this already through `region.json → credits`.

## The Latvia example (`regions/latvia/`)

Collected on 30 November 2026.

### `cities.json`: 82 cities and the 25 largest villages

| Source | Used for | Licence |
|---|---|---|
| Statistics Latvia (CSP), table IRS031 — population of cities, 1 Jan 2026 | city populations | reuse permitted with attribution |
| CSP, table DRT011 | city areas | reuse permitted with attribution |
| CSP, table RIG010 (experimental) | village populations | reuse permitted with attribution |
| [Wikidata](https://www.wikidata.org/) | coordinates, cross-checks | CC0 1.0 |
| Latvian Wikipedia, list of cities | coordinate cross-check | CC BY-SA 4.0 (facts only) |

Notes:
- **City count:** Latvia has 82 cities after the 2021–2026 reforms (Carnikava became a city on 22 Aug 2026).
- **Village figures:** these come from an experimental table and may differ from the city figures by about 1 %.

### `transport.json`: roads, trains and the sea

| Source | Used for | Licence |
|---|---|---|
| Latvian State Roads (LVC), "Satiksmes dati 2016–2025" | annual average daily traffic per counting section for the A roads, plus 135 regional roads | public information, attribution given |
| Vivi (Pasažieru vilciens) timetables valid from Nov 2026 | trains per day and travel times for 10 lines | facts only |
| LTG Link, Elron, seat61 | international trains | facts only |
| CSP, Freeport of Riga, Liepāja SEZ, Ministry of Transport | port cargo and passengers 2025 | CC BY 4.0 / facts |
| Ferry operators and aggregators | ferry frequencies | facts only |

Estimated (marked `"estimated": true` in the file):
- **Freight trains:** freight trains per corridor are a split of the national total.
- **Shipping lanes:** drawn by hand. Ships per day may be off by about ×2.
- **Hourly road profile:** a generic curve.
- **Small ports:** cargo figures are estimates.
- **Rīga–Stockholm ferry:** suspended since 2020, so kept with 0 sailings.

### `aviation.json`: airports and flights

| Source | Used for | Licence |
|---|---|---|
| Latvian eAIP (LGS), edition of 26 Nov 2026 | runway headings, lengths, thresholds (RIX, Liepāja, Ventspils, Lielvārde) | facts |
| OurAirports | small airfields | Public Domain |
| Wikipedia, "Riga International Airport" | which airlines fly where | CC BY-SA 4.0 (facts only) |
| Riga Airport and Eurocontrol figures | daily movements, passenger totals, overflight totals | facts |

Estimated:
- **Route frequencies:** 87 of the 99 route frequencies, cross-checked against total seat capacity.
- **Hourly profile:** its shape is estimated, though calibrated to the airport's day/evening/night split.
- **Overflights:** the split of overflights between the 10 flows is a judgement call; only the total is
  based on Eurocontrol figures.

## What the browser receives

`tools/pipeline/build.py` writes these files to `data/<region>/`:

| File | Contents |
|---|---|
| `region.json` | name, language, time zone, map extent, start view, credits |
| `geo.bin/json` | coastline and border points, railway polylines, the 1 km elevation grid, stations |
| `sim.bin/json` | cities, train lines (routed along the OSM track), ports, ferries, shipping lanes, airports, routes, overflights |
| `flow.bin/json` | road and river paths at 100 m with traffic volume; road, river and rail dots in LOD order |
| `lights.bin/json` | one point per building (10 m precision) with a size class, in random order |

Each `.json` is a manifest of `{name: {offset, length, type}}` entries pointing into its `.bin` file,
and the browser reads them as typed-array views without parsing.
