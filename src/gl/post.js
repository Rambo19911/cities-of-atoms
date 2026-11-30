// Post-processing: HDR scene -> bloom pyramid -> tone mapping, vignette, grain.
import { compile, createTarget, deleteTarget } from './util.js';

const QUAD_VS = `#version 300 es
const vec2 P[3] = vec2[3](vec2(-1.0,-1.0), vec2(3.0,-1.0), vec2(-1.0,3.0));
out vec2 v_uv;
void main() { vec2 p = P[gl_VertexID]; v_uv = p * 0.5 + 0.5; gl_Position = vec4(p, 0.0, 1.0); }`;

const BRIGHT_FS = `#version 300 es
precision highp float;
in vec2 v_uv; uniform sampler2D u_src; uniform float u_thr; out vec4 o;
void main() {
  vec3 c = texture(u_src, v_uv).rgb;
  float l = max(c.r, max(c.g, c.b));
  float k = max(l - u_thr, 0.0) / max(l, 1e-4);
  o = vec4(c * k, 1.0);
}`;

const BLUR_FS = `#version 300 es
precision highp float;
in vec2 v_uv; uniform sampler2D u_src; uniform vec2 u_dir; out vec4 o;
void main() {
  vec3 c = texture(u_src, v_uv).rgb * 0.227027;
  c += texture(u_src, v_uv + u_dir * 1.3846).rgb * 0.316216;
  c += texture(u_src, v_uv - u_dir * 1.3846).rgb * 0.316216;
  c += texture(u_src, v_uv + u_dir * 3.2308).rgb * 0.070270;
  c += texture(u_src, v_uv - u_dir * 3.2308).rgb * 0.070270;
  o = vec4(c, 1.0);
}`;

const COMPOSE_FS = `#version 300 es
precision highp float;
in vec2 v_uv;
uniform sampler2D u_scene, u_b1, u_b2, u_b3;
uniform float u_exposure, u_bloom, u_time;
uniform vec2 u_res;
out vec4 o;
float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
void main() {
  vec3 c = texture(u_scene, v_uv).rgb;
  vec3 b = texture(u_b1, v_uv).rgb * 0.9 + texture(u_b2, v_uv).rgb * 0.8 + texture(u_b3, v_uv).rgb * 0.9;
  c += b * u_bloom;
  c = vec3(1.0) - exp(-c * u_exposure);
  vec2 q = v_uv - 0.5;
  c *= 1.0 - dot(q, q) * 0.85;
  c += (hash(v_uv * u_res + fract(u_time) * 100.0) - 0.5) * 0.012;
  c = pow(max(c, 0.0), vec3(0.92));
  o = vec4(c, 1.0);
}`;

export class Post {
  constructor(gl) {
    this.gl = gl;
    this.float = !!gl.getExtension('EXT_color_buffer_float') || !!gl.getExtension('EXT_color_buffer_half_float');
    gl.getExtension('OES_texture_float_linear');
    this.bright = compile(gl, QUAD_VS, BRIGHT_FS, 'bright');
    this.blur = compile(gl, QUAD_VS, BLUR_FS, 'blur');
    this.compose = compile(gl, QUAD_VS, COMPOSE_FS, 'compose');
    this.vao = gl.createVertexArray();
    this.w = this.h = 0;
    this.exposure = 1.9;
    this.bloom = 1.0;
    this.threshold = 0.22;
  }

  resize(w, h) {
    if (w === this.w && h === this.h) return;
    const { gl } = this;
    for (const t of this.targets ?? []) deleteTarget(gl, t);
    this.w = w; this.h = h;
    const mk = (W, H) => createTarget(gl, Math.max(1, W), Math.max(1, H), { float: this.float }) ??
      createTarget(gl, Math.max(1, W), Math.max(1, H));
    this.scene = mk(w, h);
    const lv = [2, 4, 8];
    this.levels = lv.map((d) => ({ a: mk(w / d | 0, h / d | 0), b: mk(w / d | 0, h / d | 0) }));
    this.targets = [this.scene, ...this.levels.flatMap((l) => [l.a, l.b])];
  }

  beginScene() {
    const { gl } = this;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.scene.fbo);
    gl.viewport(0, 0, this.w, this.h);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
  }

  _pass(prog, target, setup) {
    const { gl } = this;
    gl.bindFramebuffer(gl.FRAMEBUFFER, target ? target.fbo : null);
    gl.viewport(0, 0, target ? target.w : this.w, target ? target.h : this.h);
    gl.useProgram(prog.program);
    setup(prog.uniforms);
    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  _tex(unit, tex, loc) {
    const { gl } = this;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.uniform1i(loc, unit);
  }

  finish(time) {
    const { gl } = this;
    gl.disable(gl.BLEND);
    let src = this.scene;
    this.levels.forEach((L, i) => {
      if (i === 0) this._pass(this.bright, L.a, (u) => { this._tex(0, src.tex, u.u_src); gl.uniform1f(u.u_thr, this.threshold); });
      else this._pass(this.blur, L.a, (u) => { this._tex(0, src.tex, u.u_src); gl.uniform2f(u.u_dir, 0, 0); });
      this._pass(this.blur, L.b, (u) => { this._tex(0, L.a.tex, u.u_src); gl.uniform2f(u.u_dir, 1 / L.a.w, 0); });
      this._pass(this.blur, L.a, (u) => { this._tex(0, L.b.tex, u.u_src); gl.uniform2f(u.u_dir, 0, 1 / L.b.h); });
      src = L.a;
    });
    this._pass(this.compose, null, (u) => {
      this._tex(0, this.scene.tex, u.u_scene);
      this._tex(1, this.levels[0].a.tex, u.u_b1);
      this._tex(2, this.levels[1].a.tex, u.u_b2);
      this._tex(3, this.levels[2].a.tex, u.u_b3);
      gl.uniform1f(u.u_exposure, this.exposure);
      gl.uniform1f(u.u_bloom, this.bloom);
      gl.uniform1f(u.u_time, time);
      gl.uniform2f(u.u_res, this.w, this.h);
    });
  }
}
