// Static layers — only what people build and what moves: building lights, roads, rails, rivers.
// The background stays pure black. Every array is ordered so that any prefix is an even sample (LOD).
// Sizes are in pixels; the shader reads elevation from the terrain texture.
import { PointLayer } from './gl/points.js';
import { rand32 } from './gl/util.js';

export function buildWorld(gl, data) {
  const G = data.geo.arrays, F = data.flow.arrays, Lg = data.lights.arrays;
  const rnd = rand32(7);
  const L = {};

  // --- building lights (one OSM building = one light)
  {
    const xy = Lg.xy, w = Lg.w, n = w.length, sc = data.lights.meta.xy_scale;
    const lay = new PointLayer(gl, n);
    for (let i = 0; i < n; i++) {
      const k = w[i] / 255; // 0 small house … 1 large building
      const r = rnd();
      let c;
      if (k > 0.62 && r < 0.5) c = [0.86, 0.9, 1.0];          // large buildings — cool white (offices, shops)
      else if (k > 0.55 && r < 0.8) c = [1.0, 0.6, 0.26];     // sodium orange (industry, streets)
      else c = [1.0, 0.68 + 0.18 * r, 0.36 + 0.2 * r];        // warm residential
      lay.push(xy[i * 2] * sc, xy[i * 2 + 1] * sc, 0.03, c[0], c[1], c[2], 0.2 + 0.32 * k, 1.2 + 1.1 * k, rnd());
    }
    L.lights = lay;
  }

  // --- road dots (100 m), brightness by traffic volume
  {
    const st = F.path_start, xy = F.path_xy, order = F.road_dots;
    const pathOf = new Uint32Array(xy.length / 2);
    for (let i = 0; i < st.length - 1; i++) pathOf.fill(i, st[i], st[i + 1]);
    const lay = new PointLayer(gl, order.length);
    for (let j = 0; j < order.length; j++) {
      const p = order[j], pi = pathOf[p];
      const q = Math.min(1, Math.max(0, (Math.log10(F.path_aadt[pi]) - 2.3) / 2.2)); // 200 … 30 000
      lay.push(xy[p * 2], xy[p * 2 + 1], 0.02, 1.0, 0.66 + 0.16 * q, 0.34 + 0.2 * q, 0.05 + 0.2 * q, 0.9 + 0.5 * q, rnd());
    }
    L.roads = lay;
    // river beds
    const ro = F.river_dots;
    const rl = new PointLayer(gl, ro.length);
    for (let j = 0; j < ro.length; j++) {
      const p = ro[j], big = F.path_aadt[pathOf[p]];
      rl.push(xy[p * 2], xy[p * 2 + 1], 0.01, 0.28, 0.58, 1.0, 0.09 + 0.12 * big, 0.9 + 0.5 * big, rnd());
    }
    L.rivers = rl;
  }

  // --- railways (60 m) and trams
  {
    const xy = F.rail_dots_xy, cl = F.rail_dots_cls, n = cl.length;
    const lay = new PointLayer(gl, n);
    for (let i = 0; i < n; i++) {
      const c = cl[i] === 2 ? [0.78, 0.62, 1.0] : [0.5, 0.86, 1.0];
      lay.push(xy[i * 2], xy[i * 2 + 1], 0.03, c[0], c[1], c[2], cl[i] === 2 ? 0.2 : 0.17, 1.0, rnd());
    }
    L.rails = lay;
  }

  // --- coastline and land border (optional layer)
  {
    const c = G.coast_xy, b = G.border_xy;
    const lay = new PointLayer(gl, c.length / 2 + b.length / 2);
    for (let i = 0; i < c.length / 2; i++) lay.push(c[i * 2], c[i * 2 + 1], 0.01, 0.5, 0.75, 1.0, 0.22, 1.0, rnd());
    for (let i = 0; i < b.length / 2; i++) lay.push(b[i * 2], b[i * 2 + 1], 0.03, 0.75, 0.2, 0.26, 0.4, 1.0, rnd());
    L.borders = lay;
  }

  for (const l of Object.values(L)) l.upload();
  return L;
}

// City glow (the light-pollution dome over a town) — size in km, from population
export function drawHalos(layer, cities, terrain, relief, night, dist) {
  const far = Math.max(0, Math.min(1, (dist - 22) / 140)); // fades out close up, leaving individual lights
  for (const c of cities) {
    const k = c.pop / 1000;
    const R = 0.8 * Math.pow(k, 0.45) + 0.6;
    const z = terrain.at(c.x, c.y) / 1000 * relief + 0.05;
    const a = (0.035 + 0.05 * Math.min(1, Math.log10(1 + k) / 2.8)) * (0.25 + 0.75 * night) * far;
    layer.push(c.x, c.y, z, 1.0, 0.66, 0.36, a, R * 2.6, 0);
    layer.push(c.x, c.y, z, 1.0, 0.8, 0.55, a * 1.3, R * 0.9, 0);
  }
}
