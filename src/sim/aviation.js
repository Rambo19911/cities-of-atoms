// Aviation: departures/arrivals at the main airport from route frequencies and an hourly profile,
// overflights crossing the region, and light aircraft circling small airfields.
// Trajectories are 3D: take-off roll, climb, turn onto the destination's great-circle bearing;
// arrivals descend, join the extended runway centreline, fly a 3° glide path and roll out.
import { hourly } from '../clock.js';

const ALTX = 1.5;           // visual altitude exaggeration
const EDGE = 420;           // km — beyond the map edge
const hash = (a, b = 0, c = 0) => {
  let h = Math.imul(a | 0, 374761393) ^ Math.imul(b | 0, 668265263) ^ Math.imul(c | 0, 2147483647);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};

function catmull(pts, stepKm) {
  // pts: [[x,y,alt], ...] -> dense points along a Catmull-Rom curve
  const out = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)], p1 = pts[i], p2 = pts[i + 1], p3 = pts[Math.min(pts.length - 1, i + 2)];
    const L = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
    const n = Math.max(2, Math.ceil(L / stepKm));
    for (let k = 0; k < n; k++) {
      const t = k / n, t2 = t * t, t3 = t2 * t;
      const f = (a, b, c, d) => 0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3);
      out.push([f(p0[0], p1[0], p2[0], p3[0]), f(p0[1], p1[1], p2[1], p3[1]), p1[2] + (p2[2] - p1[2]) * t]);
    }
  }
  out.push(pts[pts.length - 1]);
  return out;
}

function timed(samples, speedFn) {
  // adds the time (s) from the start to every point, from a speed function (km/h)
  let t = 0;
  samples[0][3] = 0;
  for (let i = 1; i < samples.length; i++) {
    const a = samples[i - 1], b = samples[i];
    const d = Math.hypot(b[0] - a[0], b[1] - a[1], (b[2] - a[2]));
    const v = Math.max(15, (speedFn(a, i - 1) + speedFn(b, i)) / 2);
    t += d / v * 3600;
    b[3] = t;
  }
  return t;
}

export class Aviation {
  constructor(data) {
    const M = data.sim.meta;
    this.T = data.terrain;
    this.airports = M.airports ?? [];
    this.main = this.airports.find((a) => a.iata && a.iata === M.main_airport) ?? null;
    const rw = this.main?.runways?.find((r) => Object.keys(r.thresholds ?? {}).length === 2);
    this.thr = rw?.thresholds ?? {};
    this.routes = M.air_routes ?? [];
    this.profile = M.air_hourly ?? null;
    this.daily = M.air_daily ?? 100;
    this.ends = Object.keys(this.thr);
    this.share = M.runway_usage?.share?.[this.ends[0]] ?? 0.6; // how often the first runway end is in use
    this.over = M.overflights ?? [];
    this.flights = [];
    this.scheduleDay = -1;
    this.overAcc = new Float64Array(this.over.length);
    this.ga = this.airports.filter((a) => a.type === 'airfield' || a.type === 'regional').slice(0, 8);
    this.count = 0;
  }

  // which runway direction is in use today
  runway(day) {
    if (this.ends.length !== 2) return null;
    const [r, o] = hash(day, 99) < this.share ? this.ends : [this.ends[1], this.ends[0]];
    const a = this.thr[r], b = this.thr[o];
    if (!a || !b) return null;
    const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
    return { id: r, a, b, u: [(b[0] - a[0]) / L, (b[1] - a[1]) / L], L };
  }

  _season(date) {
    const m = date.getMonth();
    return (m >= 3 && m <= 9) ? 'summer' : 'winter';
  }

  // the day's schedule: [{t, kind:'dep'|'arr', route}]
  _schedule(day, date) {
    const season = this._season(date);
    const list = [];
    const prof = this.profile ?? new Array(24).fill(1);
    const cdf = [];
    let acc = 0;
    for (let h = 0; h < 24; h++) { acc += prof[h]; cdf.push(acc); }
    const pick = (u) => {
      const x = u * acc;
      let h = 0;
      while (h < 23 && cdf[h] < x) h++;
      const lo = h ? cdf[h - 1] : 0;
      return (h + (x - lo) / (cdf[h] - lo || 1)) * 3600;
    };
    let total = 0;
    this.routes.forEach((r, i) => {
      const wk = (season === 'summer' ? r.summer : r.winter) || r.weekly || 0;
      const d = wk / 7;
      const n = Math.floor(d) + (hash(day, i, 1) < d % 1 ? 1 : 0);
      for (let k = 0; k < n; k++) {
        list.push({ t: pick(hash(day, i, 10 + k)), kind: 'dep', r });
        list.push({ t: pick(hash(day, i, 50 + k)), kind: 'arr', r });
        total += 2;
      }
    });
    // cargo, charter, private — up to the airport's total daily movements
    const extra = Math.max(0, Math.round((this.daily - total) / 2));
    for (let k = 0; k < extra && this.routes.length; k++) {
      const r = this.routes[Math.floor(hash(day, k, 7) * this.routes.length)];
      list.push({ t: pick(hash(day, k, 200)), kind: 'dep', r, extra: true });
      list.push({ t: pick(hash(day, k, 300)), kind: 'arr', r, extra: true });
    }
    list.sort((a, b) => a.t - b.t);
    return list;
  }

  _build(f, rwy) {
    const R = this.main;
    const br = (f.r.bearing ?? 0) * Math.PI / 180;
    const b = [Math.sin(br), Math.cos(br)];
    const { a: thr, b: thrEnd, u, L } = rwy;
    let pts, speed;
    if (f.kind === 'dep') {
      const lift = [thr[0] + u[0] * L * 0.55, thr[1] + u[1] * L * 0.55];
      const p2 = [thr[0] + u[0] * 10, thr[1] + u[1] * 10];
      const mix = [u[0] * 0.4 + b[0] * 0.6, u[1] * 0.4 + b[1] * 0.6];
      const ml = Math.hypot(...mix) || 1;
      const p3 = [p2[0] + mix[0] / ml * 9, p2[1] + mix[1] / ml * 9];
      pts = [[thr[0], thr[1], 0], [lift[0], lift[1], 0.0], [p2[0], p2[1], 1.0], [p3[0], p3[1], 2.4],
        [R.x + b[0] * 70, R.y + b[1] * 70, 6.5], [R.x + b[0] * 180, R.y + b[1] * 180, 10.5], [R.x + b[0] * EDGE, R.y + b[1] * EDGE, 11.3]];
      const s = catmull(pts, 0.4);
      // the first points (take-off roll) are straight
      speed = (p, i) => {
        if (p[2] <= 0.001) {
          const d = Math.hypot(p[0] - thr[0], p[1] - thr[1]);
          return 30 + 270 * Math.min(1, d / (L * 0.55));
        }
        return 300 + 560 * Math.min(1, p[2] / 9);
      };
      f.dur = timed(s, speed);
      f.s = s;
      f.t0 = f.t; // time the take-off roll starts
    } else {
      // arrival: from far away to the runway threshold
      const side = [-u[1], u[0]];
      const sg = Math.sign(side[0] * b[0] + side[1] * b[1]) || 1;
      const iaf = [thr[0] - u[0] * 30 + side[0] * sg * 7, thr[1] - u[1] * 30 + side[1] * sg * 7];
      const faf = [thr[0] - u[0] * 15, thr[1] - u[1] * 15];
      const stop = [thr[0] + u[0] * L * 0.6, thr[1] + u[1] * L * 0.6];
      pts = [[R.x + b[0] * EDGE, R.y + b[1] * EDGE, 11.0], [R.x + b[0] * 170, R.y + b[1] * 170, 9.0],
        [R.x + b[0] * 70, R.y + b[1] * 70, 4.2], [iaf[0], iaf[1], 1.6], [faf[0], faf[1], 0.8],
        [thr[0], thr[1], 0.015], [stop[0], stop[1], 0.0]];
      const s = catmull(pts, 0.4);
      speed = (p) => {
        if (p[2] <= 0.016) {
          const d = Math.hypot(p[0] - thr[0], p[1] - thr[1]);
          return 250 - 220 * Math.min(1, d / (L * 0.6));
        }
        return 250 + 600 * Math.min(1, Math.max(0, p[2] - 0.8) / 8);
      };
      f.dur = timed(s, speed);
      f.s = s;
      f.t0 = f.t - f.dur; // reaches the threshold at the scheduled time
    }
    f.trail = [];
    f.ph = hash(f.t | 0, 3);
    return f;
  }

  update(clock, dtSim) {
    if (!this.main) return;
    const day = clock.day;
    if (day !== this.scheduleDay) {
      const rolled = day === this.scheduleDay + 1 && this.tomorrow;
      // at midnight "tomorrow" becomes "today": flights already started must not start again
      const carried = new Set();
      if (rolled) for (const k of this.started) if (k[0] === 'b') carried.add('a' + k.slice(1));
      this.today = rolled ? this.tomorrow : this._schedule(day, clock.date);
      if (rolled) {
        // the clock wrapped from 86400 to 0 — shift all times back by one day (each object once)
        const objs = new Set(this.flights);
        for (const f of this.today) if (f._b) objs.add(f._b);
        for (const f of objs) f.t0 -= 86400;
      } else {
        this.flights = this.flights.filter((f) => f.over || f.ga);
      }
      this.tomorrow = this._schedule(day + 1, new Date(clock.date.getTime() + 86400000));
      this.rwy = this.runway(day);
      this.scheduleDay = day;
      this.started = carried;
    }
    const now = clock.t;
    const rwy = this.rwy;
    if (!rwy) return;
    // activate flights whose time window contains "now" (including tomorrow's early arrivals)
    const consider = (list, offset, tag) => {
      list.forEach((f, i) => {
        const key = tag + i;
        if (this.started.has(key)) return;
        const t = f.t + offset;
        const lead = f.kind === 'arr' ? 3600 : 0;
        if (now < t - lead - 60 || now > t + 3600) return;
        if (f.kind === 'dep' && now < t) return;
        const fl = f._b ?? (f._b = this._build({ ...f, t }, rwy));
        if (now >= fl.t0 && now <= fl.t0 + fl.dur) {
          this.started.add(key);
          this.flights.push(fl);
        } else if (now > fl.t0 + fl.dur) this.started.add(key);
      });
    };
    consider(this.today, 0, 'a');
    consider(this.tomorrow, 86400, 'b');

    // overflights
    const night = hourly([0.6, 0.55, 0.5, 0.5, 0.6, 0.8, 1, 1.1, 1.1, 1.1, 1.05, 1, 1, 1, 1, 1.05, 1.1, 1.1, 1.05, 1, 0.95, 0.85, 0.75, 0.65], clock.hours);
    this.over.forEach((o, i) => {
      this.overAcc[i] += dtSim * (o.per_day / 86400) * night;
      while (this.overAcc[i] >= 1) {
        this.overAcc[i] -= 1;
        const rev = Math.random() < 0.5;
        const A = rev ? o.b : o.a, B = rev ? o.a : o.b;
        const fl = parseInt(String(o.fl ?? 'FL350').replace(/\D/g, ''), 10) || 350;
        const alt = fl * 0.3048 / 10 * (0.97 + Math.random() * 0.06);
        const dx = B[0] - A[0], dy = B[1] - A[1], L = Math.hypot(dx, dy);
        const ext = 40;
        const s = [[A[0] - dx / L * ext, A[1] - dy / L * ext, alt], [B[0] + dx / L * ext, B[1] + dy / L * ext, alt]];
        const f = { over: true, s, t0: now, trail: [], ph: Math.random() };
        f.dur = timed(s, () => 840 + Math.random() * 60);
        this.flights.push(f);
      }
    });

    // light aircraft during daytime
    const h = clock.hours;
    const day_ = h > 8.5 && h < 17.5;
    for (const ap of this.ga) {
      const has = this.flights.some((f) => f.ga === ap);
      if (day_ && !has && Math.random() < dtSim / 1800) {
        const r = 1.6 + Math.random();
        const ang = Math.random() * Math.PI;
        const c = [Math.cos(ang), Math.sin(ang)], p = [-c[1], c[0]];
        const box = [[-1.5, -0.4], [1.5, -0.4], [1.5, 0.4], [-1.5, 0.4]].map(([a, b]) => [ap.x + c[0] * a * r + p[0] * b * r, ap.y + c[1] * a * r + p[1] * b * r, 0.35]);
        const s = catmull([...box, box[0], box[1]], 0.15);
        const f = { ga: ap, s, t0: now, trail: [], ph: Math.random(), loops: 3 };
        f.dur = timed(s, () => 160) * 0.8;
        this.flights.push(f);
      }
    }

    // drop finished flights
    this.flights = this.flights.filter((f) => now <= f.t0 + f.dur + 5 && now >= f.t0 - 5);
    this.count = this.flights.length;
  }

  _at(f, now, out) {
    const s = f.s;
    const t = Math.max(0, Math.min(f.dur, now - f.t0));
    let lo = 0, hi = s.length - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (s[m][3] < t) lo = m; else hi = m; }
    const a = s[lo], b = s[hi];
    const u = (t - a[3]) / ((b[3] - a[3]) || 1);
    out[0] = a[0] + (b[0] - a[0]) * u;
    out[1] = a[1] + (b[1] - a[1]) * u;
    out[2] = a[2] + (b[2] - a[2]) * u;
    const L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    out[3] = (b[0] - a[0]) / L;
    out[4] = (b[1] - a[1]) / L;
    return out;
  }

  draw(layer, clock, realT, relief, alphaMul = 1) {
    const o = [0, 0, 0, 0, 0];
    const now = clock.t;
    const T = this.T;
    for (const f of this.flights) {
      this._at(f, now, o);
      const ground = T.at(o[0], o[1]) / 1000 * relief;
      const z = o[2] * ALTX + 0.06 + (f.ga ? ground : (o[2] < 1 ? ground * (1 - o[2]) : 0));
      const [x, y] = o, hx = o[3], hy = o[4];
      // trail
      const last = f.trail[f.trail.length - 1];
      if (!last || Math.hypot(x - last[0], y - last[1], z - last[2]) > (f.ga ? 0.12 : 0.55)) {
        f.trail.push([x, y, z]);
        if (f.trail.length > (f.ga ? 30 : 60)) f.trail.shift();
      }
      const n = f.trail.length;
      const high = o[2] > 7.5;
      for (let i = 0; i < n - 1; i++) {
        const p = f.trail[i], age = 1 - i / n;
        const a = (high ? 0.22 : 0.12) * (1 - age) * (1 - age);
        layer.push(p[0], p[1], p[2], 0.75, 0.85, 1.0, a * alphaMul * 1.6, high ? 1.3 + age * 1.2 : 1.0, 0);
      }
      // body
      const big = f.ga ? 0.6 : 1;
      layer.push(x, y, z, 1.0, 1.0, 1.0, 0.95 * alphaMul, 2.4 * big, 0);
      // navigation lights: left red, right green
      const wx = -hy * 0.2 * big, wy = hx * 0.2 * big;
      layer.push(x + wx, y + wy, z, 1.0, 0.12, 0.1, 0.8 * alphaMul, 1.4, 0);
      layer.push(x - wx, y - wy, z, 0.1, 1.0, 0.35, 0.8 * alphaMul, 1.4, 0);
      // strobe + beacon
      const ph = (realT * 0.9 + f.ph) % 1;
      if (ph < 0.07) layer.push(x, y, z, 1.0, 1.0, 1.0, 1.0 * alphaMul, 6 * big, 0);
      else if (ph > 0.5 && ph < 0.58) layer.push(x, y, z + 0.03, 1.0, 0.2, 0.1, 0.8 * alphaMul, 3.2 * big, 0);
      // landing lights at low altitude
      if (!f.over && o[2] < 3.0 && o[2] > 0.005) layer.push(x + hx * 0.25, y + hy * 0.25, z, 1.0, 0.95, 0.8, 0.8 * alphaMul, 3, 0);
      // "shadow" on the ground — a depth cue
      if (o[2] > 0.05) layer.push(x, y, ground + 0.03, 0.55, 0.7, 1.0, 0.16 * alphaMul, 1.4, 0);
    }
  }

  // runway lights
  drawAirports(layer, realT, relief, night, alphaMul = 1) {
    for (const ap of this.airports) {
      for (const rw of ap.runways ?? []) {
        const ths = Object.values(rw.thresholds ?? {});
        if (ths.length !== 2) continue;
        const [a, b] = ths;
        const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
        const ux = (b[0] - a[0]) / L, uy = (b[1] - a[1]) / L, px = -uy * 0.03, py = ux * 0.03;
        const z = this.T.at(a[0], a[1]) / 1000 * relief + 0.04;
        const main = ap === this.main;
        const n = Math.ceil(L / 0.12);
        const k = (0.25 + 0.75 * night) * (main ? 1 : 0.6) * alphaMul;
        for (let i = 0; i <= n; i++) {
          const t = i / n;
          const x = a[0] + (b[0] - a[0]) * t, y = a[1] + (b[1] - a[1]) * t;
          layer.push(x + px, y + py, z, 1.0, 0.92, 0.75, 0.5 * k, 1.0, 0);
          layer.push(x - px, y - py, z, 1.0, 0.92, 0.75, 0.5 * k, 1.0, 0);
        }
        if (main && this.rwy) {
          // sequenced approach lights for the active direction
          const { a: th, u } = this.rwy;
          const run = (realT * 2.2) % 1;
          for (let i = 1; i <= 14; i++) {
            const d = i * 0.07;
            const on = Math.abs((1 - i / 14) - run) < 0.08;
            layer.push(th[0] - u[0] * d, th[1] - u[1] * d, z, 1.0, 1.0, 1.0, (on ? 0.95 : 0.25) * k, on ? 2.2 : 1.0, 0);
          }
          layer.push(th[0], th[1], z, 0.2, 1.0, 0.4, 0.8 * k, 1.8, 0);
        }
      }
    }
  }
}
