// Atom Map — main loop.
//
// Level of detail (LOD): atoms have a fixed size in pixels. Zoom in k times and every layer draws
// k times more atoms (a longer prefix of its array) until all of the data is visible.
//
// URL parameters: ?region=<id> (folder in data/, default from src/config.js) · ?lang=<code>
import { loadAll } from './data.js';
import { PointRenderer, PointLayer, terrainTexture } from './gl/points.js';
import { Flow } from './gl/flow.js';
import { Post } from './gl/post.js';
import { Camera } from './camera.js';
import { Clock, hourly } from './clock.js';
import { buildWorld, drawHalos } from './world.js';
import { Rail } from './sim/rail.js';
import { Aviation } from './sim/aviation.js';
import { Maritime } from './sim/maritime.js';
import { UI, loader as makeLoader, homeView } from './ui.js';
import { setLanguage, t, translateDom } from './i18n.js';
import { DEFAULT_REGION } from './config.js';

const params = new URLSearchParams(location.search);
const REGION_ID = (params.get('region') || DEFAULT_REGION).replace(/[^a-z0-9_-]/gi, '');
setLanguage(params.get('lang') || navigator.language.slice(0, 2));
translateDom();
const loader = makeLoader();

// distance (km) at which a layer is fully drawn; further away proportionally fewer atoms
const FULL = { lights: 28, roads: 55, rails: 45, rivers: 45, cars: 60, riverFlow: 40 };
// LOD scales with pixels per km (reference: an 837 px tall window), so on-screen density does not depend on window size
let pxScale = 1;
const lodAt = (full, dist) => Math.min(1, pxScale * full / dist);

const ROAD_PROFILE = [0.18, 0.1, 0.07, 0.07, 0.12, 0.3, 0.62, 0.95, 1.0, 0.78, 0.7, 0.72, 0.75, 0.76, 0.8, 0.9, 1.0, 0.98, 0.82, 0.62, 0.48, 0.4, 0.32, 0.24];

async function boot() {
  const canvas = document.getElementById('gl');
  const gl = canvas.getContext('webgl2', { antialias: false, alpha: false, powerPreference: 'high-performance' });
  if (!gl) throw new Error(t('error.webgl2'));

  const data = await loadAll(REGION_ID, (p) => loader.progress(p * 0.85));
  // the region's own language wins unless ?lang= is given
  if (!params.get('lang') && data.region.locale) { setLanguage(data.region.locale); translateDom(); }
  loader.progress(0.88, t('loading.atoms'));
  await new Promise((r) => setTimeout(r, 30));

  const app = { canvas, gl, data, relief: 14, hovered: -1 };
  app.cities = data.sim.meta.cities.map((c, i) => ({ ...c, i }));
  app.renderer = new PointRenderer(gl);
  app.terrainTex = terrainTexture(gl, data.terrain);
  app.post = new Post(gl);
  app.cam = new Camera(canvas);
  const ext = data.region.extent_km;
  app.cam.bounds = [ext[0], ext[1], ext[2], ext[3]];
  app.clock = new Clock(data.region);
  app.world = buildWorld(gl, data);
  loader.progress(0.95, t('loading.traffic'));
  app.flow = new Flow(gl, data.flow, { poolK: 3 });
  app.rail = new Rail(data);
  app.aviation = new Aviation(data);
  app.maritime = new Maritime(data);
  app.dyn = new PointLayer(gl, 60000, true);
  app.halo = new PointLayer(gl, 400, true);
  app.ui = new UI(app);
  app.maritime.prefill();
  const prof = data.sim.meta.road_hourly?.length === 24 ? data.sim.meta.road_hourly : ROAD_PROFILE;
  const pmax = Math.max(...prof), pmean = prof.reduce((a, b) => a + b, 0) / 24;
  window.__app = app; // for debugging in the console

  const hv = homeView(data.region);
  app.cam.s = { tx: hv.x + 20, ty: hv.y - 40, dist: hv.d * 1.9, yaw: hv.yaw - 0.25, pitch: Math.min(1.35, hv.pitch) };
  app.cam.g = { ...app.cam.s };
  app.cam.flyTo(hv.x, hv.y, hv.d, hv.yaw, hv.pitch, 5.5);

  loader.progress(1);
  loader.done();

  let last = performance.now(), fpsAcc = 0, fpsN = 0, fps = 60, statT = 0, realT = 0, simH = app.clock.hours;
  const frame = (now) => {
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    realT += dt;
    fpsAcc += dt; fpsN++;
    if (fpsAcc > 0.5) { fps = Math.round(fpsN / fpsAcc); fpsAcc = 0; fpsN = 0; }

    const dpr = Math.min(devicePixelRatio || 1, 2);
    const w = Math.floor(canvas.clientWidth * dpr), h = Math.floor(canvas.clientHeight * dpr);
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    app.post.resize(w, h);

    // simulation
    const { clock, ui } = app;
    const dtSim = clock.advance(dt);
    simH = (simH + dtSim / 3600) % 168; // continuous time (wraps weekly) for the GPU flow
    const night = clock.night();
    const L = ui.layers, F = ui.fade;
    for (const k in F) F[k] += ((L[k] ? 1 : 0) - F[k]) * Math.min(1, dt * 4);
    app.rail.update(clock.t);
    app.aviation.update(clock, dtSim);
    app.maritime.update(clock, dtSim);

    app.cam.update(dt, now);
    const vp = app.cam.matrices(w, h);
    const R = app.relief, dist = app.cam.s.dist;
    pxScale = h / (837 * Math.min(dpr, 1.5));
    const frameInfo = { viewProj: vp, time: realT, pxPerUnit: app.cam.pxPerUnit, dpr, refW: dist, relief: R,
      terrain: app.terrainTex, fwd: app.cam.fwd };

    // dynamic (CPU) atoms
    const D = app.dyn;
    D.reset();
    if (F.rail > 0.01) {
      app.rail.draw(D, R, night, dt, F.rail);
      app.rail.drawTrams(D, R, clock.t, dtSim, F.rail);
    }
    if (F.sea > 0.01) app.maritime.draw(D, realT, night, dt, F.sea);
    if (F.air > 0.01) {
      app.aviation.drawAirports(D, realT, R, night, F.air);
      app.aviation.draw(D, clock, realT, R, F.air);
    }
    D.upload();
    const Hl = app.halo;
    Hl.reset();
    if (F.halos > 0.01) drawHalos(Hl, app.cities, data.terrain, R, night, dist);
    Hl.upload();

    // drawing
    const W = app.world, r = app.renderer;
    app.post.beginScene();
    r.begin(frameInfo);
    const lodL = lodAt(FULL.lights, dist), lodR = lodAt(FULL.roads, dist);
    if (F.halos > 0.01) r.draw(Hl, { world: true, hard: 0, alpha: F.halos });
    if (F.borders > 0.01) r.draw(W.borders, { ground: true, anim: [0, 0.25, 1.2, 0], alpha: F.borders });
    if (F.rivers > 0.01) r.draw(W.rivers, { ground: true, count: W.rivers.count * lodAt(FULL.rivers, dist), alpha: F.rivers * Math.min(2.2, Math.pow(1 / lodAt(FULL.rivers, dist), 0.3)) });
    r.draw(W.roads, { ground: true, count: W.roads.count * lodR, anim: [0, 0.08, 0.8, 0],
      alpha: (0.5 + 0.55 * night) * (0.4 + 0.6 * F.traffic) * Math.min(2.4, Math.pow(1 / lodR, 0.35)) });
    r.draw(W.rails, { ground: true, count: W.rails.count * lodAt(FULL.rails, dist), alpha: (0.45 + 0.55 * F.rail) * Math.min(2.2, Math.pow(1 / lodAt(FULL.rails, dist), 0.3)) });
    if (F.lights > 0.01) {
      // closer than the full-detail distance there are no more lights to add — they get brighter and slightly
      // bigger instead, so a city does not go dark close up
      const close = Math.max(1, pxScale * FULL.lights / dist);
      r.draw(W.lights, { ground: true, count: W.lights.count * lodL, anim: [3, 0.1, 1, 0], hard: 0.5,
        sizeMul: Math.min(1.3, Math.pow(close, 0.15)),
        alpha: (0.08 + 0.92 * night) * F.lights * 1.7 * Math.min(1.45, Math.pow(1 / lodL, 0.25)) * Math.min(2.6, Math.sqrt(close)) });
    }
    r.draw(D, { hard: 0.6 });
    // GPU flows
    const act = hourly(prof, clock.hours) / pmax;
    let carsDrawn = 0;
    if (F.traffic > 0.01) carsDrawn = app.flow.draw('cars', frameInfo, { t: simH, act, lod: lodAt(FULL.cars, dist), alpha: F.traffic * (0.6 + 0.4 * night) });
    if (F.rivers > 0.01) app.flow.draw('rivers', frameInfo, { t: realT / 3600, lod: lodAt(FULL.riverFlow, dist), alpha: F.rivers });
    app.post.finish(realT);

    // interface
    ui.updateLabels();
    statT += dt;
    if (statT > 0.25) {
      statT = 0;
      ui.clock(clock);
      const atoms = D.count + Math.round(W.lights.count * lodL * F.lights + W.roads.count * lodR + carsDrawn * act);
      ui.stats({
        cars: app.flow.realAvg * hourly(prof, clock.hours) / pmean, // modelled real number of vehicles on the roads
        trains: app.rail.count, planes: app.aviation.count, ships: app.maritime.count, fps, atoms,
      });
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

boot().catch((e) => {
  console.error(e);
  loader.error(String(e?.stack ?? e));
});
