// Data loading: a JSON manifest + one binary file of typed arrays per pack, from data/<region>/.

const TYPES = { float32: Float32Array, uint32: Uint32Array, uint16: Uint16Array, int16: Int16Array, uint8: Uint8Array, int32: Int32Array };

async function loadPack(base, onProgress) {
  const [meta, buf] = await Promise.all([
    fetch(`${base}.json`).then((r) => { if (!r.ok) throw new Error(`${base}.json: ${r.status}`); return r.json(); }),
    fetchWithProgress(`${base}.bin`, onProgress),
  ]);
  const arrays = {};
  for (const [name, a] of Object.entries(meta.arrays)) {
    arrays[name] = new TYPES[a.type](buf, a.offset, a.length);
  }
  return { meta, arrays };
}

async function fetchWithProgress(url, onProgress) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: ${r.status}`);
  const total = +r.headers.get('content-length') || 0;
  if (!r.body || !total || !onProgress) return r.arrayBuffer();
  const reader = r.body.getReader();
  const out = new Uint8Array(total);
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    out.set(value, got);
    got += value.length;
    onProgress(got / total);
  }
  return out.buffer;
}

export async function loadAll(regionId, onProgress = () => {}) {
  const base = `data/${regionId}`;
  const region = await fetch(`${base}/region.json`).then((r) => {
    if (!r.ok) throw new Error(`${base}/region.json not found — build the region first (see README)`);
    return r.json();
  });
  const parts = { geo: 0.5, sim: 0.2, flow: 4.8, lights: 3.6 }; // rough MB, for the progress bar
  const prog = {};
  const total = Object.values(parts).reduce((a, b) => a + b, 0);
  const report = () => onProgress(Object.entries(prog).reduce((s, [k, p]) => s + p * parts[k], 0) / total);
  const load = (k) => loadPack(`${base}/${k}`, (p) => { prog[k] = p; report(); });
  const [geo, sim, flow, lights] = await Promise.all(Object.keys(parts).map(load));
  return { region, geo, sim, flow, lights, terrain: new Terrain(geo) };
}

// Bilinear elevation lookup on the 1 km grid. Returns metres.
export class Terrain {
  constructor(geo) {
    const h = geo.meta.height;
    this.x0 = h.x0; this.y0 = h.y0; this.step = h.step; this.nx = h.nx; this.ny = h.ny;
    this.grid = geo.arrays.height;
  }
  at(x, y) {
    const fx = (x - this.x0) / this.step, fy = (y - this.y0) / this.step;
    const ix = Math.floor(fx), iy = Math.floor(fy);
    if (ix < 0 || iy < 0 || ix >= this.nx - 1 || iy >= this.ny - 1) return 0;
    const tx = fx - ix, ty = fy - iy, g = this.grid, n = this.nx;
    const a = g[iy * n + ix], b = g[iy * n + ix + 1], c = g[(iy + 1) * n + ix], d = g[(iy + 1) * n + ix + 1];
    return (a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + d * tx) * ty;
  }
}

// Evenly resampled path (spacing `step` km): position at a distance in O(1).
export class Path {
  constructor(xy, step) {
    this.xy = xy;
    this.step = step;
    this.n = xy.length / 2;
    this.len = (this.n - 1) * step;
  }
  // writes [x, y, dx, dy] at distance s into `o`
  sample(s, o) {
    const f = Math.max(0, Math.min(this.n - 1.0001, s / this.step));
    const i = Math.floor(f), t = f - i, xy = this.xy;
    const x0 = xy[i * 2], y0 = xy[i * 2 + 1], x1 = xy[i * 2 + 2], y1 = xy[i * 2 + 3];
    o[0] = x0 + (x1 - x0) * t;
    o[1] = y0 + (y1 - y0) * t;
    const L = Math.hypot(x1 - x0, y1 - y0) || 1;
    o[2] = (x1 - x0) / L;
    o[3] = (y1 - y0) / L;
    return o;
  }
}
