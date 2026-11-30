// Maritime traffic: ferries by sailing frequency, cargo ships along shipping lanes, ships anchored off ports.
// Each ship has a V-shaped wake — points that spread sideways over time and fade out.
import { rand32 } from '../gl/util.js';

class Route {
  constructor(path) {
    this.p = path;
    this.cum = [0];
    for (let i = 1; i < path.length; i++) this.cum.push(this.cum[i - 1] + Math.hypot(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1]));
    this.len = this.cum[this.cum.length - 1];
  }
  at(s, o) {
    s = Math.max(0, Math.min(this.len, s));
    let i = 1;
    while (i < this.cum.length - 1 && this.cum[i] < s) i++;
    const a = this.p[i - 1], b = this.p[i], L = this.cum[i] - this.cum[i - 1] || 1;
    const t = (s - this.cum[i - 1]) / L;
    o[0] = a[0] + (b[0] - a[0]) * t; o[1] = a[1] + (b[1] - a[1]) * t;
    o[2] = (b[0] - a[0]) / L; o[3] = (b[1] - a[1]) / L;
    return o;
  }
}

const FERRY_HOURS = [19.5, 21.5, 9.5, 11, 23, 15];

export class Maritime {
  constructor(data) {
    const M = data.sim.meta;
    this.rnd = rand32(77);
    this.ferries = (M.ferries ?? []).filter((f) => (f.per_week ?? 0) > 0 && f.path?.length > 1)
      .map((f, i) => ({ ...f, route: new Route(f.path), idx: i }));
    this.lanes = (M.lanes ?? []).filter((l) => l.path?.length > 1).map((l) => ({ ...l, route: new Route(l.path) }));
    this.ports = M.ports ?? [];
    this.ships = [];
    this.acc = new Float64Array(this.lanes.length);
    this.anchored = [];
    const rnd = this.rnd;
    for (const p of this.ports) {
      const n = p.type === 'large' ? 5 : 1;
      for (let k = 0; k < n; k++) {
        const a = rnd() * Math.PI * 2, r = 2 + rnd() * (p.type === 'large' ? 7 : 2);
        this.anchored.push({ x: p.x + Math.cos(a) * r, y: p.y + Math.sin(a) * r + (p.type === 'large' ? 4 : 1), ph: rnd() });
      }
    }
    this.tmp = new Float64Array(4);
  }

  prefill() {
    this.lanes.forEach((l, i) => {
      const v = 24;
      const present = (l.ships_per_day ?? 10) * (l.route.len / v) / 24;
      for (let k = 0; k < Math.round(present); k++) this._spawnLane(i, this.rnd() * l.route.len);
    });
  }

  _spawnLane(i, s = 0) {
    const l = this.lanes[i], rnd = this.rnd;
    const dir = rnd() < 0.5 ? 1 : -1;
    this.ships.push({ route: l.route, s: dir > 0 ? s : l.route.len - s, dir, v: 20 + rnd() * 10, wake: [], kind: 'cargo', ph: rnd() });
  }

  update(clock, dtSim) {
    // cargo ships
    this.lanes.forEach((l, i) => {
      this.acc[i] += dtSim * (l.ships_per_day ?? 10) / 86400;
      while (this.acc[i] >= 1) { this.acc[i] -= 1; this._spawnLane(i); }
    });
    // ferries: deterministic schedule (per_week in each direction)
    const now = clock.t;
    for (const f of this.ferries) {
      const perDay = f.per_week / 7;
      const v = 33;
      const dur = f.route.len / v * 3600;
      for (const dir of [1, -1]) {
        const n = Math.max(1, Math.round(perDay));
        for (let k = 0; k < n; k++) {
          const dep = ((FERRY_HOURS[(f.idx + k + (dir > 0 ? 0 : 3)) % FERRY_HOURS.length] + k * 24 / n) % 24) * 3600;
          let tau = now - dep;
          if (tau < 0) tau += 86400;
          // if sailings are less than daily, skip service on some days
          if (perDay < 1 && ((clock.day + f.idx + (dir > 0 ? 0 : 1)) % Math.round(1 / perDay)) !== 0) continue;
          const key = `${f.id ?? f.name}|${dir}|${k}`;
          const live = this.ships.find((s) => s.key === key);
          if (tau <= dur) {
            if (!live) this.ships.push({ key, route: f.route, s: 0, dir, v, wake: [], kind: 'ferry', ph: this.rnd(), ferry: f, tau });
            const sh = live ?? this.ships[this.ships.length - 1];
            const s = Math.min(f.route.len, tau / 3600 * v);
            sh.s = dir > 0 ? s : f.route.len - s;
          }
        }
      }
    }
    let w = 0;
    for (const sh of this.ships) {
      if (sh.kind !== 'ferry') sh.s += sh.dir * sh.v * dtSim / 3600;
      if (sh.s < -0.01 || sh.s > sh.route.len + 0.01) continue;
      if (sh.kind === 'ferry' && (sh.dir > 0 ? sh.s >= sh.route.len : sh.s <= 0)) continue;
      this.ships[w++] = sh;
    }
    this.ships.length = w;
    this.count = w;
  }

  draw(layer, realT, night, dtReal, alphaMul = 1) {
    const o = this.tmp;
    for (const sh of this.ships) {
      sh.route.at(sh.s, o);
      const hx = o[2] * sh.dir, hy = o[3] * sh.dir;
      const x = o[0], y = o[1];
      // wake
      const last = sh.wake[sh.wake.length - 1];
      if (!last || Math.hypot(x - last[0], y - last[1]) > 0.18) {
        sh.wake.push([x, y, hx, hy, realT]);
        if (sh.wake.length > (sh.kind === 'ferry' ? 46 : 26)) sh.wake.shift();
      }
      for (let i = 0; i < sh.wake.length; i++) {
        const [wx, wy, dx, dy] = sh.wake[i];
        const age = (sh.wake.length - i) / sh.wake.length;
        const spread = age * (sh.kind === 'ferry' ? 0.9 : 0.5);
        const a = 0.16 * (1 - age) * alphaMul;
        layer.push(wx - dy * spread, wy + dx * spread, 0.02, 0.6, 0.85, 1.0, a * 1.6, 1.0, 0);
        layer.push(wx + dy * spread, wy - dx * spread, 0.02, 0.6, 0.85, 1.0, a * 1.6, 1.0, 0);
      }
      if (sh.kind === 'ferry') {
        // long, brightly lit hull
        for (let j = -2; j <= 2; j++) layer.push(x + hx * j * 0.09, y + hy * j * 0.09, 0.08, 1.0, 0.9, 0.7, (0.55 + 0.4 * night) * alphaMul, 1.8, 0);
        layer.push(x + hx * 0.25, y + hy * 0.25, 0.12, 1, 1, 1, 0.9 * alphaMul, 2.0, 0);
      } else {
        layer.push(x, y, 0.06, 1.0, 0.82, 0.55, (0.55 + 0.35 * night) * alphaMul, 1.8, 0);
        layer.push(x - hx * 0.12, y - hy * 0.12, 0.06, 1.0, 0.75, 0.45, 0.35 * alphaMul, 1.3, 0);
      }
      // side (navigation) lights
      layer.push(x - hy * 0.06, y + hx * 0.06, 0.07, 1, 0.15, 0.1, 0.55 * alphaMul, 1.0, 0);
      layer.push(x + hy * 0.06, y - hx * 0.06, 0.07, 0.1, 1, 0.3, 0.55 * alphaMul, 1.0, 0);
    }
    for (const a of this.anchored) {
      const bob = 0.6 + 0.4 * Math.sin(realT * 1.3 + a.ph * 20);
      layer.push(a.x, a.y, 0.05, 1.0, 0.85, 0.6, 0.55 * bob * alphaMul, 1.6, 0);
    }
    // lighthouses: Kolka, Ovisi, Mersrags... — blinking port entrances
    for (const p of this.ports) {
      const on = ((realT * 0.5 + (p.x * 0.13)) % 1) < 0.18;
      layer.push(p.x, p.y, 0.1, on ? 1 : 0.4, on ? 0.95 : 0.2, on ? 0.8 : 0.2, (on ? 0.9 : 0.35) * alphaMul, on ? 3.5 : 1.4, 0);
    }
  }
}
