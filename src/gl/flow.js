// GPU flow: car and river atoms slide along paths stored in a texture (RG32F, 100 m step).
// Each atom's position is a function of time — the CPU computes nothing, so there can be hundreds of thousands.
// The array is randomly shuffled: drawing the first N (LOD) yields a uniform sample.
import { compile, rand32 } from './util.js';

const VS = `#version 300 es
precision highp float;
precision highp int;
layout(location=0) in vec4 a_p;   // path start in texture, point count, speed km/h, seed
uniform highp sampler2D u_paths;
uniform sampler2D u_height;
uniform vec4 u_hInfo;
uniform int u_texW;
uniform float u_step, u_t, u_act, u_relief, u_dpr, u_refW, u_alpha, u_mode;
uniform vec2 u_fwd;
uniform mat4 u_vp;
out vec4 v_col;

float R(float k) { return fract(sin(a_p.w * 12.9898 + k * 78.233) * 43758.5453); }
vec2 P(int i) { return texelFetch(u_paths, ivec2(i % u_texW, i / u_texW), 0).rg; }

void main() {
  bool river = u_mode > 0.5;
  if (!river && R(1.0) > u_act) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); gl_PointSize = 0.0; return; }
  float n = a_p.y;
  float L = (n - 1.0) * u_step;
  float dir = river ? 1.0 : (R(2.0) < 0.5 ? 1.0 : -1.0);
  bool truck = !river && R(3.0) < 0.14;
  float v = a_p.z * (river ? 0.7 + 0.6 * R(4.0) : (truck ? 0.84 : 0.88 + 0.28 * R(4.0)));
  float s = fract(R(5.0) + dir * v * u_t / L) * L;
  float f = s / u_step;
  int i = min(int(f), int(n) - 2);
  float tt = f - float(i);
  int base = int(a_p.x + 0.5);
  vec2 p0 = P(base + i), p1 = P(base + i + 1);
  vec2 pos = mix(p0, p1, tt);
  vec2 d = (p1 - p0) * dir;
  d /= max(length(d), 1e-6);
  if (!river) pos += vec2(d.y, -d.x) * 0.011;      // right-hand lane offset
  else pos += vec2(-d.y, d.x) * (R(6.0) - 0.5) * 0.06; // scatter across river width
  float z = texture(u_height, (pos - u_hInfo.xy) * u_hInfo.zw).r * u_relief + 0.012;
  vec4 clip = u_vp * vec4(pos, z, 1.0);
  float ends = smoothstep(0.0, 0.3, s) * smoothstep(L, L - 0.3, s);
  vec3 c; float a, sz;
  if (river) {
    c = vec3(0.32, 0.72, 1.0); a = 0.6; sz = 1.3;
  } else if (truck) {
    c = vec3(1.0, 0.64, 0.28); a = 0.95; sz = 1.75;
  } else if (dot(d, u_fwd) < 0.0) {
    c = vec3(1.0, 0.95, 0.85); a = 1.0; sz = 1.65;   // oncoming — headlights
  } else {
    c = vec3(1.0, 0.17, 0.1); a = 0.95; sz = 1.55;    // receding — tail lights
  }
  gl_PointSize = max(1.0, sz * u_dpr * clamp(pow(u_refW / max(clip.w, 0.001), 0.35), 0.65, 1.6));
  gl_Position = clip;
  v_col = vec4(c, a * ends * u_alpha);
}`;

const FS = `#version 300 es
precision highp float;
in vec4 v_col;
out vec4 o;
void main() {
  vec2 c = gl_PointCoord * 2.0 - 1.0;
  float r2 = dot(c, c);
  if (r2 > 1.0) discard;
  o = vec4(v_col.rgb * v_col.a * (1.0 - smoothstep(0.1, 1.0, r2)), 0.0);
}`;

export class Flow {
  // flow: { meta, arrays } from data/build/flow.*
  constructor(gl, flow, { poolK = 3 } = {}) {
    this.gl = gl;
    this.prog = compile(gl, VS, FS, 'flow');
    const A = flow.arrays;
    const xy = A.path_xy, st = A.path_start;
    this.step = flow.meta.step;
    // path texture
    const N = xy.length / 2, W = 4096, H = Math.ceil(N / W);
    const tex = new Float32Array(W * H * 2);
    tex.set(xy);
    this.texW = W;
    this.tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG32F, W, H, 0, gl.RG, gl.FLOAT, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);

    // particles
    const rnd = rand32(2026);
    const cars = [], rivers = [];
    let real = 0;
    for (let i = 0; i < st.length - 1; i++) {
      const n = st[i + 1] - st[i];
      const L = (n - 1) * this.step;
      if (A.path_kind[i] === 0) {
        const v = A.path_kmh[i];
        const exp = A.path_aadt[i] * L / (24 * v);
        real += exp;
        const want = exp * poolK;
        let k = Math.floor(want) + (rnd() < want % 1 ? 1 : 0);
        while (k--) cars.push(st[i], n, v, rnd() * 1000);
      } else {
        const big = A.path_aadt[i];
        const want = L / (0.16 - big * 0.06);
        let k = Math.round(want);
        while (k--) rivers.push(st[i], n, 1800 + 2200 * big, rnd() * 1000);
      }
    }
    this.realAvg = real;
    this.poolK = poolK;
    this.cars = this._buffer(shuffle4(cars, rnd));
    this.rivers = this._buffer(shuffle4(rivers, rnd));
  }

  _buffer(arr) {
    const { gl } = this;
    const vao = gl.createVertexArray();
    const vbo = gl.createBuffer();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, arr, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 16, 0);
    gl.bindVertexArray(null);
    return { vao, count: arr.length / 4 };
  }

  // mode 0 = cars (t = simulation hours), 1 = rivers (t = real hours)
  draw(which, frame, { t, act = 1, lod = 1, alpha = 1 }) {
    const buf = which === 'cars' ? this.cars : this.rivers;
    const n = Math.min(buf.count, Math.ceil(buf.count * lod));
    if (n <= 0) return 0;
    const { gl } = this;
    const u = this.prog.uniforms;
    gl.useProgram(this.prog.program);
    gl.uniformMatrix4fv(u.u_vp, false, frame.viewProj);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.uniform1i(u.u_paths, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, frame.terrain.tex);
    gl.uniform1i(u.u_height, 1);
    gl.uniform4fv(u.u_hInfo, frame.terrain.info);
    gl.uniform1i(u.u_texW, this.texW);
    gl.uniform1f(u.u_step, this.step);
    gl.uniform1f(u.u_t, t);
    gl.uniform1f(u.u_act, act);
    gl.uniform1f(u.u_relief, frame.relief);
    gl.uniform1f(u.u_dpr, frame.dpr);
    gl.uniform1f(u.u_refW, frame.refW);
    gl.uniform1f(u.u_alpha, alpha);
    gl.uniform1f(u.u_mode, which === 'cars' ? 0 : 1);
    gl.uniform2f(u.u_fwd, frame.fwd[0], frame.fwd[1]);
    gl.bindVertexArray(buf.vao);
    gl.drawArrays(gl.POINTS, 0, n);
    gl.bindVertexArray(null);
    gl.activeTexture(gl.TEXTURE0);
    return n;
  }
}

function shuffle4(list, rnd) {
  const n = list.length / 4;
  const out = new Float32Array(list.length);
  const idx = new Uint32Array(n);
  for (let i = 0; i < n; i++) idx[i] = i;
  for (let i = n - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); const t = idx[i]; idx[i] = idx[j]; idx[j] = t; }
  for (let i = 0; i < n; i++) {
    const s = idx[i] * 4;
    out[i * 4] = list[s]; out[i * 4 + 1] = list[s + 1]; out[i * 4 + 2] = list[s + 2]; out[i * 4 + 3] = list[s + 3];
  }
  return out;
}
