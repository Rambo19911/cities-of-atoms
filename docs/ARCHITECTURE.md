# Architecture

There is no build step: plain HTML, ES modules and WebGL2. The only thing it needs to run is a static
file server.

```
index.html, styles.css
src/
  main.js          main loop: simulation → LOD → drawing → UI
  config.js        default region
  i18n.js          interface translations
  data.js          loads JSON manifests + .bin typed arrays; elevation lookup; Path (O(1) position)
  camera.js        orbit camera over the map plane, inertia, fly-to, screen↔ground conversion
  clock.js         simulated time, sun elevation, night factor, time zone / DST
  world.js         static layers (building lights, roads, rails, river beds, coast) + city glow
  ui.js            labels, hover card, layer panel, speed, tour, loading bar
  gl/util.js       shader compilation, framebuffers, PRNG
  gl/points.js     the "atom" shader (pixel-sized, elevation from a texture) + PointLayer
  gl/flow.js       GPU flow: cars and river particles moving along paths stored in a texture
  gl/post.js       HDR scene → three-level bloom → tone mapping, vignette, grain
  sim/rail.js      trains (timetables) and trams
  sim/aviation.js  departures, arrivals, overflights, light aircraft
  sim/maritime.js  ferries, cargo ships, anchored ships, harbour lights
tools/
  serve.py         static server with caching disabled
  pipeline/        common.py, fetch.py, build_geo.py, build_sim.py, build_lod.py, build.py
regions/<id>/      inputs per region (region.json + optional data)
data/<id>/         built output loaded by the browser
```

## Coordinates

The pipeline projects everything with the region's CRS, or with a transverse Mercator centred on the
region, and shifts it so the region sits around (0, 0). Map units are kilometres, with x pointing east
and y north. Elevation is in metres in the data and is drawn exaggerated (default 14×, adjustable).

## Rendering

- **One primitive.** Every object is a soft, additively blended point (`gl.POINTS`,
  `blendFunc(ONE, ONE)`) on black. Overlaps simply add light.
- **Pixel-sized atoms.** Points have a fixed size in pixels. They grow by at most ±35 % with
  perspective, as a depth cue, so zooming in never turns them into blobs.
- **LOD by prefix.** The large arrays are ordered so that `drawArrays(0, N × lod)` is an even sample,
  with `lod = min(1, D / distance)` scaled by the window height:
  - building lights and cars are shuffled;
  - road, rail and river dots use a van der Corput sequence per line.

  The result is about 80 k atoms for the whole country and about 1 M close up, at 60 fps on a mid-range GPU.
- **Brightness compensation.** A sparse sample is drawn slightly brighter. Closer than the full-detail
  distance, lights get brighter and slightly larger instead of more numerous, so cities don't darken.
- **Elevation.** A single R16F texture (the 1 km grid) is sampled by the vertex shaders. CPU-side
  objects use `Terrain.at()`.
- **Post-processing.** The scene renders into an RGBA16F buffer. Bright parts go through a bright pass,
  are blurred at ½, ¼ and ⅛ resolution and added back, then tone mapped (`1 − e^(−x·exposure)`).

## Simulation

- **Road traffic (GPU).**
  - Each road polyline is resampled at 100 m into an RG32F texture.
  - A car is four floats: path start, point count, speed and seed. Its position is
    `fract(seed + dir · v · t / L) · L`, so the CPU does nothing per car.
  - The share of cars drawn follows the hourly profile.
  - Colour depends on the direction relative to the camera: white headlights coming towards you, red tail
    lights going away. About 14 % of vehicles are amber trucks.
- **Trains.**
  - Departures are spread evenly over the service window. A train's position is a function of time
    since departure, with 50 s dwells at stations.
  - Passenger trains have 6 atoms and freight trains 18.
- **Aircraft.**
  - The day's schedule comes from route frequencies and the hourly profile.
  - Departures run: take-off roll, climb straight ahead, turn onto the great-circle bearing, cruise to
    the edge. Arrivals run in reverse, with an approach onto the active runway and a 3° glide.
  - Trajectories are Catmull-Rom curves timed by a speed profile. Midnight rollover keeps flights that
    are already in the air.
- **Sea.**
  - Ferries follow a deterministic weekly schedule. Cargo ships spawn along the lanes.
  - Wakes are recent positions spreading sideways as they age.
- **Day and night.** The sun's elevation is computed for the region centre with the NOAA
  approximation. The night factor ramps from +4° down to −10°.

## Why this design

- **Binary data instead of GeoJSON.** Latvia is 9 MB, loads in seconds and needs no parsing of hundreds
  of thousands of objects.
- **Fixed-step paths.** A position is one multiply and one texture fetch, so hundreds of thousands of
  movers cost no CPU.
- **Deterministic schedules.** Any simulation speed and any time jump stay consistent.
