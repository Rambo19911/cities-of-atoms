// User interface: city labels, hover card, layer toggles, speed, tour, loading bar.
import { t, formatNumber as fmt, locale } from './i18n.js';

const $ = (s) => document.querySelector(s);
const VILLAGE = new Set(['village', 'ciems']);
const glowRadius = (pop) => 0.8 * Math.pow(pop / 1000, 0.45) + 0.6; // km, same formula as the city glow

export function loader() {
  return {
    progress(p, msg) {
      $('#loader-pct').textContent = `${Math.round(p * 100)}%`;
      $('#loader-bar').style.transform = `scaleX(${p})`;
      if (msg) $('#loader-msg').textContent = msg;
    },
    done() { $('#loader').classList.add('done'); },
    error(e) {
      const el = document.createElement('div');
      el.className = 'err';
      el.textContent = e;
      $('#loader').appendChild(el);
      $('#loader-msg').textContent = t('loading.error');
    },
  };
}

// "Whole map" view from region.json -> home_view; in narrower windows the distance grows so the
// same width still fits.
export function homeView(region) {
  const h = region.home_view;
  const aspect = innerWidth / innerHeight;
  return { x: h.x, y: h.y, d: h.dist * Math.max(1, (h.aspect ?? 1.6) / aspect), yaw: h.yaw ?? 0, pitch: h.pitch ?? 1.45 };
}

export class UI {
  constructor(app) {
    this.app = app;
    const { region } = app.data;
    const cities = app.cities;

    // static texts
    const name = region.name?.[locale()] ?? region.name?.en ?? region.id;
    document.title = `${name} — ${t('title.eyebrow')}`;
    $('#region-name').textContent = name.toUpperCase();
    const towns = cities.filter((c) => !VILLAGE.has(c.type));
    $('#sub').textContent = t('subtitle', { cities: towns.length, pop: fmt(towns.reduce((s, c) => s + c.pop, 0)) });
    $('#credits').textContent = region.credits ?? '';

    // layers
    this.layers = {};
    document.querySelectorAll('[data-layer]').forEach((el) => {
      this.layers[el.dataset.layer] = el.checked;
      el.addEventListener('change', () => { this.layers[el.dataset.layer] = el.checked; });
    });
    this.fade = Object.fromEntries(Object.entries(this.layers).map(([k, v]) => [k, v ? 1 : 0]));
    document.querySelectorAll('.speeds button').forEach((b) => b.addEventListener('click', () => this.setRate(+b.dataset.rate)));
    const rel = $('#relief');
    rel.addEventListener('input', () => { app.relief = +rel.value; $('#relief-v').textContent = `${rel.value}×`; });
    const panel = $('.layers'), pt = $('#panel-toggle');
    const setPanel = (open) => {
      panel.classList.toggle('collapsed', !open);
      pt.setAttribute('aria-expanded', open);
      pt.querySelector('span').textContent = open ? '–' : '+';
    };
    pt.addEventListener('click', () => setPanel(panel.classList.contains('collapsed')));
    setPanel(innerWidth >= 1100);
    $('#tour').addEventListener('click', () => this.toggleTour());
    $('#home').addEventListener('click', () => this.home());

    // "fly to" list
    const go = $('#goto');
    const byPop = [...cities].sort((a, b) => b.pop - a.pop);
    for (const c of byPop.filter((c) => !VILLAGE.has(c.type))) {
      const o = document.createElement('option');
      o.value = c.i;
      o.textContent = `${c.name} · ${fmt(c.pop)}`;
      go.appendChild(o);
    }
    go.addEventListener('change', () => {
      if (go.value !== '') this.flyToCity(cities[+go.value]);
      go.value = '';
    });

    window.addEventListener('keydown', (e) => {
      if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return;
      if (e.code === 'Space') { e.preventDefault(); this.setRate(app.clock.paused ? this.lastRate ?? 90 : 0); }
      else if (e.key === 't' || e.key === 'T') this.toggleTour();
      else if (e.key === 'h' || e.key === 'H') this.home();
      else if (e.key === 'u' || e.key === 'U') document.body.classList.toggle('hide-ui');
      else if (e.key >= '1' && e.key <= '4') this.setRate([1, 90, 400, 1500][+e.key - 1]);
      else if (e.key === 'p' || e.key === 'P') this.copyView();
    });

    // labels
    this.labelEls = cities.map((c) => {
      const el = document.createElement('div');
      el.className = 'lbl' + (c.pop > 50000 ? ' big' : '');
      el.textContent = c.name;
      if (c.pop <= 50000) { const s = document.createElement('small'); s.textContent = fmt(c.pop); el.appendChild(s); }
      el.style.opacity = 0;
      $('#labels').appendChild(el);
      return el;
    });
    this.order = byPop.map((c) => c.i);

    // hover / click
    const canvas = app.canvas;
    let down = null;
    canvas.addEventListener('pointerdown', (e) => { down = [e.clientX, e.clientY]; });
    canvas.addEventListener('pointermove', (e) => { if (e.buttons === 0) this.hover(e.clientX, e.clientY); else this.hover(-1e4, -1e4); });
    canvas.addEventListener('pointerleave', () => this.hover(-1e4, -1e4));
    canvas.addEventListener('pointerup', (e) => {
      if (!down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 4) return;
      const i = this.pick(e.clientX, e.clientY);
      if (i >= 0) this.flyToCity(cities[i]);
    });
    this.tour = null;
  }

  setRate(r) {
    const c = this.app.clock;
    if (r === 0) c.paused = true;
    else { c.paused = false; c.rate = r; this.lastRate = r; }
    document.querySelectorAll('.speeds button').forEach((b) => b.classList.toggle('on', +b.dataset.rate === (c.paused ? 0 : c.rate)));
  }

  // P: copy the current camera as a "home_view" block for regions/<id>/region.json
  copyView() {
    const s = this.app.cam.s, r = (v, n = 2) => +v.toFixed(n);
    const json = JSON.stringify({ x: r(s.tx), y: r(s.ty), dist: r(s.dist, 1), yaw: r(s.yaw, 3), pitch: r(s.pitch, 3), aspect: r(innerWidth / innerHeight, 3) });
    console.log(`"home_view": ${json}`);
    navigator.clipboard?.writeText(`"home_view": ${json}`).catch(() => {});
  }

  home() {
    this.stopTour();
    const v = homeView(this.app.data.region);
    this.app.cam.flyTo(v.x, v.y, v.d, v.yaw, v.pitch, 2.6);
  }

  flyToCity(c) {
    this.stopTour();
    const R = glowRadius(c.pop), cam = this.app.cam;
    cam.flyTo(c.x, c.y - R, 10 + R * 5, cam.s.yaw, 0.95, 3.2);
  }

  // tour: the largest cities, plus the main airport after the first stop
  toggleTour() {
    if (this.tour) return this.stopTour();
    const app = this.app;
    const stops = [...app.cities].sort((a, b) => b.pop - a.pop).slice(0, 8)
      .map((c) => ({ x: c.x, y: c.y, d: 40 + Math.sqrt(c.pop) / 12, p: 0.75 }));
    const ap = app.aviation.main;
    if (ap) stops.splice(1, 0, { x: ap.x, y: ap.y, d: 40, p: 0.6 });
    let k = 0;
    const next = () => {
      const s = stops[k++ % stops.length];
      app.cam.flyTo(s.x, s.y - s.d * 0.4, s.d, app.cam.s.yaw + 0.5, s.p, 5);
      this.tour = setTimeout(next, 13000);
    };
    $('#tour').classList.add('on');
    $('#tour').textContent = t('tour.stop');
    next();
  }

  stopTour() {
    if (!this.tour) return;
    clearTimeout(this.tour);
    this.tour = null;
    $('#tour').classList.remove('on');
    $('#tour').textContent = t('tour.start');
  }

  pick(mx, my) {
    const { cam, cities, data, relief } = this.app;
    let best = -1, bd = 1e9;
    for (const c of cities) {
      const p = cam.project(c.x, c.y, data.terrain.at(c.x, c.y) / 1000 * relief, innerWidth, innerHeight);
      if (!p) continue;
      const rpx = Math.max(9, glowRadius(c.pop) * cam.pxPerUnit / devicePixelRatio / p[2]);
      const d = Math.hypot(p[0] - mx, p[1] - my);
      if (d < rpx && d / rpx < bd) { bd = d / rpx; best = c.i; }
    }
    return best;
  }

  hover(mx, my) {
    const i = mx < -1000 ? -1 : this.pick(mx, my);
    this.app.hovered = i;
    document.body.classList.toggle('hover-city', i >= 0);
    const tip = $('#tip');
    if (i < 0) { tip.hidden = true; return; }
    const c = this.app.cities[i];
    tip.hidden = false;
    tip.style.left = `${mx}px`;
    tip.style.top = `${my}px`;
    const row = (k, v) => `<dt>${t(k)}</dt><dd>${v}</dd>`;
    const esc = (s) => String(s).replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
    tip.innerHTML = `<div class="k">${esc(t(`type.${c.type}`))}</div><h3>${esc(c.name)}</h3><dl>`
      + row('tip.population', fmt(c.pop))
      + (c.area ? row('tip.area', `${c.area} km²`) + row('tip.density', `${fmt(c.pop / c.area)} /km²`) : '')
      + (c.admin ? row('tip.admin', esc(c.admin)) : '') + '</dl>';
  }

  // every frame: label positions and visibility (bigger cities win when labels overlap)
  updateLabels() {
    const { cam, cities, data, relief } = this.app;
    const on = this.layers.labels;
    const W = innerWidth, H = innerHeight;
    const thr = 0.03 * cam.s.dist * cam.s.dist;
    const boxes = [];
    for (const i of this.order) {
      const c = cities[i], el = this.labelEls[i];
      let show = on && c.pop > thr;
      let p = null;
      if (show) {
        p = cam.project(c.x, c.y, data.terrain.at(c.x, c.y) / 1000 * relief, W, H);
        show = !!p && p[0] > -50 && p[0] < W + 50 && p[1] > -20 && p[1] < H + 20;
      }
      if (show) {
        const w = (c.pop > 50000 ? 9.5 : 6.8) * c.name.length + (c.pop > 50000 ? 0 : 40), h = 14;
        const x = p[0] - w / 2, y = p[1] - (c.pop > 50000 ? 26 : 18);
        for (const b of boxes) if (x < b[0] + b[2] && x + w > b[0] && y < b[1] + b[3] && y + h > b[1]) { show = false; break; }
        if (show) {
          boxes.push([x, y, w, h]);
          el.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
        }
      }
      const want = show ? 1 : 0;
      if (el._o !== want) { el.style.opacity = want; el._o = want; }
    }
  }

  stats(s) {
    $('#s-cars').textContent = fmt(s.cars);
    $('#s-trains').textContent = fmt(s.trains);
    $('#s-planes').textContent = fmt(s.planes);
    $('#s-ships').textContent = fmt(s.ships);
    $('#s-fps').textContent = `${s.fps} fps · ${fmt(s.atoms)} ${t('stats.atoms')}`;
  }

  clock(clock) {
    $('#time').textContent = clock.label();
    $('#date').textContent = clock.dateLabel();
    const e = clock.sunElevation(), deg = e.toFixed(0);
    $('#phase').textContent = e > 6 ? t('phase.day', { deg }) : e > -6 ? t('phase.twilight', { deg }) : e > -12 ? t('phase.nautical') : t('phase.night');
  }
}
