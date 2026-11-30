// Trains (by timetable frequency) and Riga trams.
// A passenger train's position is a deterministic function of time: departures are evenly
// spread over the service window, with dwell stops at stations.
import { Path } from '../data.js';
import { rand32 } from '../gl/util.js';

const DWELL = 50; // s at each station

function resamplePath(line, step) {
  const pts = [];
  let carry = 0;
  for (let k = 0; k < line.length / 2 - 1; k++) {
    const x0 = line[k * 2], y0 = line[k * 2 + 1], x1 = line[k * 2 + 2], y1 = line[k * 2 + 3];
    const L = Math.hypot(x1 - x0, y1 - y0);
    let s = carry;
    while (s < L) { const t = s / L; pts.push(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t); s += step; }
    carry = s - L;
  }
  pts.push(line[line.length - 2], line[line.length - 1]);
  return new Path(new Float32Array(pts), step);
}

export class Rail {
  constructor(data) {
    const S = data.sim;
    this.T = data.terrain;
    const step = S.meta.rail_step ?? 0.15;
    const xy = S.arrays.train_xy, st = S.arrays.train_start;
    this.lines = (S.meta.rail_lines ?? []).map((l, i) => {
      const path = new Path(xy.subarray(st[i] * 2, st[i + 1] * 2), step);
      const pax = l.kind !== 'freight';
      const stops = (l.stops ?? [0, path.len]).map((s) => Math.min(s, path.len));
      const dwellTotal = pax ? DWELL * Math.max(0, stops.length - 2) : 0;
      let travel = l.duration ? l.duration * 60 - dwellTotal : path.len / (pax ? 62 : 38) * 3600;
      travel = Math.max(travel, path.len / 120 * 3600);
      let perDay = Number(l.per_day) || 3;
      if (!pax) perDay = Math.max(1, Math.min(12, perDay));
      return { ...l, path, pax, stops, v: path.len / travel, travel: travel + dwellTotal, perDay, seed: i * 7.31 };
    });
    // trams
    const geo = data.geo.arrays;
    const rs = geo.rail_start, rc = geo.rail_cls, rxy = geo.rail_xy;
    this.trams = [];
    const rnd = rand32(5);
    for (let i = 0; i < rc.length; i++) {
      if (rc[i] !== 2) continue;
      const path = resamplePath(rxy.subarray(rs[i] * 2, rs[i + 1] * 2), 0.05);
      if (path.len < 0.8) continue;
      const n = Math.max(1, Math.round(path.len / 1.4));
      for (let k = 0; k < n; k++) this.trams.push({ path, u: (k + rnd() * 0.5) / n, dir: rnd() < 0.5 ? 1 : -1 });
    }
    this.tmp = new Float64Array(4);
    this.active = [];
  }

  // where the train is `tau` seconds after departure: [distance, dwelling at station?]
  _pos(line, tau) {
    const st = line.stops;
    if (!line.pax || st.length < 3) return [Math.min(line.path.len, tau * line.v), false];
    let t = 0;
    for (let k = 0; k < st.length - 1; k++) {
      const seg = (st[k + 1] - st[k]) / line.v;
      if (tau < t + seg) return [st[k] + (tau - t) * line.v, false];
      t += seg;
      if (k + 1 < st.length - 1) {
        if (tau < t + DWELL) return [st[k + 1], true];
        t += DWELL;
      }
    }
    return [line.path.len, true];
  }

  update(simT) {
    // trains active at this moment
    this.active.length = 0;
    for (const l of this.lines) {
      const winStart = l.pax ? 5.0 * 3600 : 0, winLen = l.pax ? 18.6 * 3600 : 86400;
      for (const dir of [1, -1]) {
        const off = ((l.seed * (dir > 0 ? 1 : 1.7)) % 1) * (winLen / l.perDay);
        for (let k = 0; k < l.perDay; k++) {
          let dep = winStart + off + k * winLen / l.perDay;
          let tau = simT - dep;
          if (tau < 0) tau += 86400; // late trains from yesterday
          if (tau < 0 || tau > l.travel) continue;
          const [s, dwell] = this._pos(l, tau);
          this.active.push({ l, s: dir > 0 ? s : l.path.len - s, dir, dwell });
        }
      }
    }
    this.count = this.active.length;
  }

  draw(layer, relief, night, dtReal, alphaMul = 1) {
    const o = this.tmp, T = this.T;
    for (const tr of this.active) {
      const { l, dir } = tr;
      const cars = l.pax ? 6 : 18, gap = l.pax ? 0.11 : 0.085;
      for (let j = 0; j < cars; j++) {
        const s = tr.s - dir * j * gap;
        if (s < 0 || s > l.path.len) continue;
        l.path.sample(s, o);
        const z = T.at(o[0], o[1]) / 1000 * relief + 0.12;
        if (l.pax) {
          if (j === 0) layer.push(o[0], o[1], z, 0.75, 0.95, 1.0, 0.95 * alphaMul, 2.1, 0);
          else layer.push(o[0], o[1], z, 0.55 + night * 0.45, 0.85, 1.0 - night * 0.35, (0.5 + night * 0.25) * alphaMul, 1.6, j);
        } else {
          if (j === 0) layer.push(o[0], o[1], z, 1.0, 0.75, 0.4, 0.85 * alphaMul, 1.9, 0);
          else layer.push(o[0], o[1], z, 1.0, 0.55, 0.25, 0.35 * alphaMul, 1.3, j);
        }
      }
      if (tr.dwell && l.pax) {
        l.path.sample(tr.s, o);
        const z = T.at(o[0], o[1]) / 1000 * relief + 0.15;
        layer.push(o[0], o[1], z, 0.6, 0.9, 1.0, 0.3 * alphaMul, 5, 0); // platform glow
      }
    }
    // stations
    for (const l of this.lines) {
      if (!l.pax) continue;
      for (const s of l.stops) {
        l.path.sample(s, o);
        layer.push(o[0], o[1], T.at(o[0], o[1]) / 1000 * relief + 0.1, 0.55, 0.85, 1.0, 0.3 * alphaMul, 1.7, 0);
      }
    }
  }

  drawTrams(layer, relief, simT, dtSim, alphaMul = 1) {
    const h = simT / 3600;
    if (h < 5.4 && h > 0.6) return;
    const o = this.tmp, T = this.T;
    for (const tm of this.trams) {
      const L = tm.path.len;
      tm.u += tm.dir * dtSim * (17 / 3600) / L;
      if (tm.u > 1) { tm.u = 1; tm.dir = -1; }
      if (tm.u < 0) { tm.u = 0; tm.dir = 1; }
      for (let j = 0; j < 3; j++) {
        tm.path.sample(tm.u * L - tm.dir * j * 0.035, o);
        layer.push(o[0], o[1], T.at(o[0], o[1]) / 1000 * relief + 0.09, 0.85, 0.7, 1.0, (j ? 0.4 : 0.8) * alphaMul, j ? 1.2 : 1.6, 0);
      }
    }
  }
}
