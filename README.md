# Cities of Atoms

**A whole country drawn as a million tiny points of light — and every one of them is alive.**

Building lights, road traffic, trains, aircraft, ships and flowing rivers, rendered as soft glowing
"atoms" on a pure black background with WebGL2. Built from open data, so you can make one for your own
country or city. The included example is Latvia.

[![Overview of Latvia at night](docs/img/overview.png)](https://youtu.be/eCEOVnQPTKw)

| Riga and its traffic | One atom per building |
|---|---|
| ![Riga from 30 km](docs/img/city.png) | ![Close-up of Riga](docs/img/closeup.png) |

▶ **Videos:** [Latvia](https://youtu.be/eCEOVnQPTKw) — the full example with official data ·
[Luxembourg](https://youtu.be/q5IoLG59-JA) — built from nothing but a 10-line `region.json`

## Features

- **One light per building.** Every OpenStreetMap building becomes a light; colour depends on its size.
  Each town also gets a soft glow sized by its population, so you can read city sizes from far away.
- **Real traffic density.** Each road gets an average daily traffic value (official counts where you
  have them, sensible defaults by road class otherwise). Cars are simulated on the GPU, tens of thousands
  at once: white headlights coming towards you, red tail lights going away.
- **Trains on real track.** Lines are routed along the OSM rail network and run to a timetable, stopping
  at stations. Trams run in cities.
- **Aircraft in 3D.** Take-off roll, climb, a turn onto the destination's great-circle bearing, approaches
  onto the runway centreline, contrails, strobes and navigation lights. Overflights cross the map.
- **Ships and ferries** with V-shaped wakes along shipping lanes. **Rivers** flow downstream.
- **Day and night** follow the real sun elevation for the date and place. City lights come on at dusk.
- **Level of detail.** Atoms keep a fixed size in pixels. Zoom in ten times and ten times more atoms are
  drawn, from about 80 000 for the whole country up to about a million close up, at 60 fps.
- **No build step.** Plain HTML, ES modules and WebGL2. Any static web server works.

## Quick start

You need **Python 3.10+** and a browser with WebGL2 (any current Chrome, Edge, Firefox or Safari).
The Latvia example is already built, so you only have to serve the folder:

```bash
git clone https://github.com/Rambo19911/cities-of-atoms.git
cd cities-of-atoms
python tools/serve.py 8765 --open
```

Then open <http://127.0.0.1:8765>. On Windows you can also run `start.ps1`.

You can't just open `index.html` from disk: browsers block loading the data files that way, so use the
small server above. It also disables caching, so your edits show up straight away.

### Controls

| Input | Action |
|---|---|
| Drag | pan |
| Right drag / Shift + drag | rotate and tilt |
| Wheel / pinch | zoom |
| Click a city | fly there (hover to see its data) |
| Space · 1–4 | pause · speed 1× / 90× / 400× / 1500× |
| T · H · U | tour · whole map · hide the interface |
| P | copy the current view as `home_view` JSON (for your `region.json`) |

URL parameters: `?region=<id>` picks a built region, `?lang=<code>` picks the interface language.

## Make one for your country

The short version:

```bash
pip install -r requirements.txt
mkdir regions/estonia              # then write regions/estonia/region.json (below)
python tools/pipeline/build.py estonia
python tools/serve.py 8765 --open   # visit http://127.0.0.1:8765/?region=estonia
```

A minimal `region.json` is all the pipeline needs. It downloads OpenStreetMap, borders, elevation and
airports for you:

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

With only this file you get every building light, all roads with class-based traffic, trains on the
longest rail lines, airports from OurAirports with synthetic routes, rivers and day/night. Add your own
`cities.json`, `transport.json` (traffic counts, timetables, ports, ferries) and `aviation.json`
(real routes) to make it accurate. `regions/luxembourg/` is a minimal example
([video](https://youtu.be/q5IoLG59-JA)) and `regions/latvia/` is a full one ([video](https://youtu.be/eCEOVnQPTKw)).

**→ Full step-by-step guide, data formats and tuning: [docs/ADAPTING.md](docs/ADAPTING.md)**

## How it works

```
regions/<id>/        your inputs: region.json + optional cities / transport / aviation JSON
tools/pipeline/      Python: fetch.py → build_geo.py → build_sim.py → build_lod.py   (build.py runs all)
data/<id>/           compact binary output the browser loads (about 9 MB for Latvia)
src/                 the WebGL2 app: renderer, GPU traffic, trains, aircraft, ships, UI, translations
```

- **One primitive.** Everything is an additive, soft-edged `gl.POINTS` sprite. Bloom, tone mapping and a
  little film grain do the rest.
- **LOD by array prefix.** The large arrays are ordered so that any prefix is an even sample: buildings
  and cars are shuffled, and road, rail and river dots follow a van der Corput sequence along each line.
  Drawing `N × lod` points is the whole level-of-detail system.
- **Traffic on the GPU.** Roads are stored in a float texture at 100 m spacing. A car's position is a pure
  function of time and a random seed, so the CPU does no per-car work.
- **Deterministic schedules.** Trains, ferries and flights are positioned from the clock, so any
  simulation speed and any jump in time stay consistent.

More detail: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Data and attribution

The Latvia example uses:

- OpenStreetMap via Geofabrik
- geoBoundaries
- AWS Terrain Tiles
- OurAirports
- Statistics Latvia (CSP) population data
- LVC road traffic counts
- Vivi timetables
- port and operator figures

Some traffic numbers are estimates. They are marked `"estimated": true` in the input files.

Sources, licences and what is estimated are listed in [docs/DATA.md](docs/DATA.md).

If you publish a map, keep the credits line. OpenStreetMap data requires
"© OpenStreetMap contributors" (ODbL).

## Contributing

Issues and pull requests are welcome. New regions, translations (`src/i18n.js`) and performance work are
especially useful. Please keep the app dependency-free and the pipeline reproducible from
`region.json`.

## License

Code: [MIT](LICENSE). Data has its own licences (see [docs/DATA.md](docs/DATA.md)). In particular, the
derived files in `data/` contain OpenStreetMap data under the ODbL.
