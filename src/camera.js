// Orbit camera over the map plane (z = up), with inertia and "flights" to cities.

export const mat4 = {
  perspective(fovy, aspect, near, far) {
    const f = 1 / Math.tan(fovy / 2), nf = 1 / (near - far);
    return new Float32Array([f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) * nf, -1, 0, 0, 2 * far * near * nf, 0]);
  },
  lookAt(e, c, up) {
    let zx = e[0] - c[0], zy = e[1] - c[1], zz = e[2] - c[2];
    let l = Math.hypot(zx, zy, zz); zx /= l; zy /= l; zz /= l;
    let xx = up[1] * zz - up[2] * zy, xy = up[2] * zx - up[0] * zz, xz = up[0] * zy - up[1] * zx;
    l = Math.hypot(xx, xy, xz); xx /= l; xy /= l; xz /= l;
    const yx = zy * xz - zz * xy, yy = zz * xx - zx * xz, yz = zx * xy - zy * xx;
    return new Float32Array([xx, yx, zx, 0, xy, yy, zy, 0, xz, yz, zz, 0,
      -(xx * e[0] + xy * e[1] + xz * e[2]), -(yx * e[0] + yy * e[1] + yz * e[2]), -(zx * e[0] + zy * e[1] + zz * e[2]), 1]);
  },
  mul(a, b) {
    const o = new Float32Array(16);
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) {
      let s = 0;
      for (let k = 0; k < 4; k++) s += a[k * 4 + j] * b[i * 4 + k];
      o[i * 4 + j] = s;
    }
    return o;
  },
  invert(m) {
    const inv = new Float32Array(16);
    const a = m;
    inv[0] = a[5] * a[10] * a[15] - a[5] * a[11] * a[14] - a[9] * a[6] * a[15] + a[9] * a[7] * a[14] + a[13] * a[6] * a[11] - a[13] * a[7] * a[10];
    inv[4] = -a[4] * a[10] * a[15] + a[4] * a[11] * a[14] + a[8] * a[6] * a[15] - a[8] * a[7] * a[14] - a[12] * a[6] * a[11] + a[12] * a[7] * a[10];
    inv[8] = a[4] * a[9] * a[15] - a[4] * a[11] * a[13] - a[8] * a[5] * a[15] + a[8] * a[7] * a[13] + a[12] * a[5] * a[11] - a[12] * a[7] * a[9];
    inv[12] = -a[4] * a[9] * a[14] + a[4] * a[10] * a[13] + a[8] * a[5] * a[14] - a[8] * a[6] * a[13] - a[12] * a[5] * a[10] + a[12] * a[6] * a[9];
    inv[1] = -a[1] * a[10] * a[15] + a[1] * a[11] * a[14] + a[9] * a[2] * a[15] - a[9] * a[3] * a[14] - a[13] * a[2] * a[11] + a[13] * a[3] * a[10];
    inv[5] = a[0] * a[10] * a[15] - a[0] * a[11] * a[14] - a[8] * a[2] * a[15] + a[8] * a[3] * a[14] + a[12] * a[2] * a[11] - a[12] * a[3] * a[10];
    inv[9] = -a[0] * a[9] * a[15] + a[0] * a[11] * a[13] + a[8] * a[1] * a[15] - a[8] * a[3] * a[13] - a[12] * a[1] * a[11] + a[12] * a[3] * a[9];
    inv[13] = a[0] * a[9] * a[14] - a[0] * a[10] * a[13] - a[8] * a[1] * a[14] + a[8] * a[2] * a[13] + a[12] * a[1] * a[10] - a[12] * a[2] * a[9];
    inv[2] = a[1] * a[6] * a[15] - a[1] * a[7] * a[14] - a[5] * a[2] * a[15] + a[5] * a[3] * a[14] + a[13] * a[2] * a[7] - a[13] * a[3] * a[6];
    inv[6] = -a[0] * a[6] * a[15] + a[0] * a[7] * a[14] + a[4] * a[2] * a[15] - a[4] * a[3] * a[14] - a[12] * a[2] * a[7] + a[12] * a[3] * a[6];
    inv[10] = a[0] * a[5] * a[15] - a[0] * a[7] * a[13] - a[4] * a[1] * a[15] + a[4] * a[3] * a[13] + a[12] * a[1] * a[7] - a[12] * a[3] * a[5];
    inv[14] = -a[0] * a[5] * a[14] + a[0] * a[6] * a[13] + a[4] * a[1] * a[14] - a[4] * a[2] * a[13] - a[12] * a[1] * a[6] + a[12] * a[2] * a[5];
    inv[3] = -a[1] * a[6] * a[11] + a[1] * a[7] * a[10] + a[5] * a[2] * a[11] - a[5] * a[3] * a[10] - a[9] * a[2] * a[7] + a[9] * a[3] * a[6];
    inv[7] = a[0] * a[6] * a[11] - a[0] * a[7] * a[10] - a[4] * a[2] * a[11] + a[4] * a[3] * a[10] + a[8] * a[2] * a[7] - a[8] * a[3] * a[6];
    inv[11] = -a[0] * a[5] * a[11] + a[0] * a[7] * a[9] + a[4] * a[1] * a[11] - a[4] * a[3] * a[9] - a[8] * a[1] * a[7] + a[8] * a[3] * a[5];
    inv[15] = a[0] * a[5] * a[10] - a[0] * a[6] * a[9] - a[4] * a[1] * a[10] + a[4] * a[2] * a[9] + a[8] * a[1] * a[6] - a[8] * a[2] * a[5];
    let det = a[0] * inv[0] + a[1] * inv[4] + a[2] * inv[8] + a[3] * inv[12];
    if (!det) return null;
    det = 1 / det;
    for (let i = 0; i < 16; i++) inv[i] *= det;
    return inv;
  },
};

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const damp = (cur, goal, k, dt) => cur + (goal - cur) * (1 - Math.exp(-k * dt));
const angDiff = (a, b) => Math.atan2(Math.sin(b - a), Math.cos(b - a));

export class Camera {
  constructor(canvas) {
    this.canvas = canvas;
    this.fov = 0.62;
    // current and target state
    this.s = { tx: 18, ty: -6, dist: 640, yaw: 0, pitch: 1.12 };
    this.g = { ...this.s };
    this.lastInput = -1e9;
    this.flight = null;
    this.bounds = [-300, -170, 260, 180];
    this._bind();
  }

  _bind() {
    const c = this.canvas;
    const pointers = new Map();
    let mode = null, last = null, pinch = null;
    c.addEventListener('contextmenu', (e) => e.preventDefault());
    c.addEventListener('pointerdown', (e) => {
      c.setPointerCapture(e.pointerId);
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      this.flight = null;
      this.lastInput = performance.now();
      if (pointers.size === 2) {
        const [a, b] = [...pointers.values()];
        pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), ang: Math.atan2(b.y - a.y, b.x - a.x), mid: [(a.x + b.x) / 2, (a.y + b.y) / 2] };
        mode = 'pinch';
      } else {
        mode = (e.button === 2 || e.ctrlKey || e.shiftKey) ? 'rotate' : 'pan';
        last = { x: e.clientX, y: e.clientY, ground: this.groundAt(e.clientX, e.clientY) };
      }
    });
    c.addEventListener('pointermove', (e) => {
      if (!pointers.has(e.pointerId)) return;
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      this.lastInput = performance.now();
      if (mode === 'pinch' && pointers.size === 2) {
        const [a, b] = [...pointers.values()];
        const d = Math.hypot(a.x - b.x, a.y - b.y), ang = Math.atan2(b.y - a.y, b.x - a.x);
        this.g.dist = clamp(this.g.dist * pinch.d / d, 6, 900);
        this.g.yaw += angDiff(ang, pinch.ang);
        pinch.d = d; pinch.ang = ang;
        return;
      }
      if (!last) return;
      const dx = e.clientX - last.x, dy = e.clientY - last.y;
      if (mode === 'rotate') {
        this.g.yaw -= dx * 0.005;
        this.g.pitch = clamp(this.g.pitch + dy * 0.004, 0.25, 1.52);
      } else if (mode === 'pan' && last.ground) {
        const now = this.groundAt(e.clientX, e.clientY, true);
        if (now) {
          this.g.tx += last.ground[0] - now[0];
          this.g.ty += last.ground[1] - now[1];
          this.s.tx = this.g.tx; this.s.ty = this.g.ty;
        }
      }
      last.x = e.clientX; last.y = e.clientY;
    });
    const up = (e) => {
      pointers.delete(e.pointerId);
      if (pointers.size === 0) { mode = null; last = null; }
    };
    c.addEventListener('pointerup', up);
    c.addEventListener('pointercancel', up);
    c.addEventListener('wheel', (e) => {
      e.preventDefault();
      this.flight = null;
      this.lastInput = performance.now();
      const k = Math.exp(e.deltaY * 0.0012);
      const before = this.groundAt(e.clientX, e.clientY);
      const nd = clamp(this.g.dist * k, 6, 900);
      if (before) {
        // zoom toward the cursor
        const f = 1 - nd / this.g.dist;
        this.g.tx += (before[0] - this.g.tx) * f;
        this.g.ty += (before[1] - this.g.ty) * f;
      }
      this.g.dist = nd;
    }, { passive: false });
  }

  flyTo(x, y, dist, yaw = null, pitch = null, dur = 3.2) {
    this.flight = {
      from: { ...this.s }, to: { tx: x, ty: y, dist, yaw: yaw ?? this.s.yaw, pitch: pitch ?? this.s.pitch },
      t: 0, dur,
    };
    this.lastInput = performance.now();
  }

  update(dt, now) {
    const s = this.s, g = this.g;
    if (this.flight) {
      const f = this.flight;
      f.t += dt;
      const u = Math.min(1, f.t / f.dur);
      const e = u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2;
      // "hop" — zoom out mid-flight
      const hop = Math.sin(u * Math.PI) * Math.min(260, Math.hypot(f.to.tx - f.from.tx, f.to.ty - f.from.ty) * 0.6);
      g.tx = f.from.tx + (f.to.tx - f.from.tx) * e;
      g.ty = f.from.ty + (f.to.ty - f.from.ty) * e;
      g.dist = f.from.dist + (f.to.dist - f.from.dist) * e + hop;
      g.yaw = f.from.yaw + angDiff(f.from.yaw, f.to.yaw) * e;
      g.pitch = f.from.pitch + (f.to.pitch - f.from.pitch) * e;
      Object.assign(s, g);
      if (u >= 1) this.flight = null;
    } else {
      s.tx = damp(s.tx, g.tx, 10, dt);
      s.ty = damp(s.ty, g.ty, 10, dt);
      s.dist = damp(s.dist, g.dist, 8, dt);
      s.yaw = damp(s.yaw, g.yaw, 8, dt);
      s.pitch = damp(s.pitch, g.pitch, 8, dt);
    }
    g.tx = clamp(g.tx, this.bounds[0], this.bounds[2]);
    g.ty = clamp(g.ty, this.bounds[1], this.bounds[3]);
  }

  matrices(w, h) {
    const s = this.s;
    const cp = Math.cos(s.pitch), sp = Math.sin(s.pitch);
    const eye = [s.tx - Math.sin(s.yaw) * cp * s.dist, s.ty - Math.cos(s.yaw) * cp * s.dist, sp * s.dist];
    const target = [s.tx, s.ty, 0];
    const up = [Math.sin(s.yaw), Math.cos(s.yaw), 0];
    const view = mat4.lookAt(eye, target, sp > 0.999 ? up : [0, 0, 1]);
    const proj = mat4.perspective(this.fov, w / h, s.dist * 0.02, s.dist * 6 + 400);
    this.viewProj = mat4.mul(proj, view);
    this.inv = mat4.invert(this.viewProj);
    this.eye = eye;
    this.w = w; this.h = h;
    this.pxPerUnit = h / (2 * Math.tan(this.fov / 2));
    // camera view direction in the ground plane (for car light colors)
    this.fwd = [Math.sin(s.yaw), Math.cos(s.yaw)];
    return this.viewProj;
  }

  // screen point (CSS px) -> ground plane (z=0) point
  groundAt(cx, cy, useCurrent = false) {
    if (!this.inv) return null;
    const r = this.canvas.getBoundingClientRect();
    const nx = ((cx - r.left) / r.width) * 2 - 1;
    const ny = 1 - ((cy - r.top) / r.height) * 2;
    const un = (z) => {
      const m = this.inv;
      const x = m[0] * nx + m[4] * ny + m[8] * z + m[12];
      const y = m[1] * nx + m[5] * ny + m[9] * z + m[13];
      const zz = m[2] * nx + m[6] * ny + m[10] * z + m[14];
      const w = m[3] * nx + m[7] * ny + m[11] * z + m[15];
      return [x / w, y / w, zz / w];
    };
    const a = un(-1), b = un(1);
    const dz = b[2] - a[2];
    if (Math.abs(dz) < 1e-9) return null;
    const t = -a[2] / dz;
    if (t < 0) return null;
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  }

  // world point -> screen CSS px (or null if behind the camera)
  project(x, y, z, cssW, cssH) {
    const m = this.viewProj;
    if (!m) return null;
    const cx = m[0] * x + m[4] * y + m[8] * z + m[12];
    const cy = m[1] * x + m[5] * y + m[9] * z + m[13];
    const cw = m[3] * x + m[7] * y + m[11] * z + m[15];
    if (cw <= 0.01) return null;
    return [(cx / cw * 0.5 + 0.5) * cssW, (1 - (cy / cw * 0.5 + 0.5)) * cssH, cw];
  }
}
