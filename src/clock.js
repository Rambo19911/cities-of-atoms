// Simulation clock: time of day, speed, sun elevation at the region centre -> night factor.
import { locale } from './i18n.js';

export class Clock {
  // region: data/<region>/region.json (center_ll, timezone)
  constructor(region) {
    const now = new Date();
    this.lon = region.center_ll[0];
    this.lat = region.center_ll[1];
    this.tz = region.timezone ?? { utc_offset: 0, dst: 'none' };
    this.date = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    this.t = 16.6 * 3600; // start at dusk — the lights switch on
    this.rate = 90;       // simulated seconds per real second
    this.paused = false;
    this.day = 0;
  }

  advance(dtReal) {
    if (this.paused) return 0;
    const d = dtReal * this.rate;
    this.t += d;
    while (this.t >= 86400) { this.t -= 86400; this.day++; this.date = new Date(this.date.getTime() + 86400000); }
    return d;
  }

  get hours() { return this.t / 3600; }

  label() {
    const h = Math.floor(this.t / 3600), m = Math.floor((this.t % 3600) / 60);
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
  }

  dateLabel() {
    return this.date.toLocaleDateString(locale(), { weekday: 'long', day: 'numeric', month: 'long' });
  }

  utcOffset() {
    const dst = this.tz.dst === 'eu' ? isDstEU(this.date) : this.tz.dst === 'us' ? isDstUS(this.date) : false;
    return this.tz.utc_offset + (dst ? 1 : 0);
  }

  // sun elevation (degrees) at the region centre, NOAA approximation
  sunElevation() {
    const lat = this.lat * Math.PI / 180;
    const doy = Math.floor((this.date - new Date(this.date.getFullYear(), 0, 0)) / 86400000);
    const utcH = this.hours - this.utcOffset();
    const g = 2 * Math.PI / 365 * (doy - 1 + (utcH - 12) / 24);
    const decl = 0.006918 - 0.399912 * Math.cos(g) + 0.070257 * Math.sin(g) - 0.006758 * Math.cos(2 * g)
      + 0.000907 * Math.sin(2 * g) - 0.002697 * Math.cos(3 * g) + 0.00148 * Math.sin(3 * g);
    const eqt = 229.18 * (0.000075 + 0.001868 * Math.cos(g) - 0.032077 * Math.sin(g) - 0.014615 * Math.cos(2 * g) - 0.040849 * Math.sin(2 * g));
    const ha = ((utcH * 60 + eqt + 4 * this.lon) / 4 - 180) * Math.PI / 180;
    const cz = Math.sin(lat) * Math.sin(decl) + Math.cos(lat) * Math.cos(decl) * Math.cos(ha);
    return 90 - Math.acos(Math.max(-1, Math.min(1, cz))) * 180 / Math.PI;
  }

  // 0 = full day, 1 = full night (smooth through twilight)
  night() {
    const t = Math.max(0, Math.min(1, (4 - this.sunElevation()) / 14));
    return t * t * (3 - 2 * t);
  }
}

function lastSunday(y, m) { const x = new Date(y, m + 1, 0); x.setDate(x.getDate() - x.getDay()); return x; }
function nthSunday(y, m, n) { const x = new Date(y, m, 1); x.setDate(1 + ((7 - x.getDay()) % 7) + 7 * (n - 1)); return x; }
// EU: last Sunday of March — last Sunday of October
function isDstEU(d) { const y = d.getFullYear(); return d >= lastSunday(y, 2) && d < lastSunday(y, 9); }
// US: second Sunday of March — first Sunday of November
function isDstUS(d) { const y = d.getFullYear(); return d >= nthSunday(y, 2, 2) && d < nthSunday(y, 10, 1); }

// linear interpolation of a 24-value hourly profile
export function hourly(profile, hours) {
  if (!profile || profile.length !== 24) return 1;
  const h = ((hours % 24) + 24) % 24, i = Math.floor(h), t = h - i;
  return profile[i] * (1 - t) + profile[(i + 1) % 24] * t;
}
