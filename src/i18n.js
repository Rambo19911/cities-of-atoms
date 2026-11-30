// UI translations. To add a language: copy the `en` block, translate the values, and set
// "locale" in regions/<region>/region.json (or open the page with ?lang=<code>).
// Weekday and month names come from the browser (Intl), so they need no translation here.

const STRINGS = {
  en: {
    'title.eyebrow': 'Living atom map',
    'loading.data': 'Loading data',
    'loading.atoms': 'Building atoms',
    'loading.traffic': 'Starting traffic',
    'loading.error': 'Error',
    'error.webgl2': 'This browser does not support WebGL2.',
    'subtitle': '{cities} cities · {pop} city dwellers',
    'speed.pause': 'Pause (space)',
    'speed.real': 'Real time',
    'layers': 'Layers',
    'layer.lights': 'Building lights',
    'layer.halos': 'City glow',
    'layer.traffic': 'Road traffic',
    'layer.rail': 'Trains and trams',
    'layer.air': 'Aviation',
    'layer.sea': 'Ships and ferries',
    'layer.rivers': 'Rivers',
    'layer.borders': 'Coast and border',
    'layer.labels': 'Labels',
    'relief': 'Relief',
    'tour.start': '▶ Tour',
    'tour.stop': '■ Stop',
    'home': '⌂ Whole map',
    'goto': 'Fly to…',
    'stats.cars': 'vehicles on the roads',
    'stats.trains': 'trains',
    'stats.planes': 'aircraft',
    'stats.ships': 'ships',
    'stats.atoms': 'atoms',
    'phase.day': 'day · sun {deg}°',
    'phase.twilight': 'twilight · sun {deg}°',
    'phase.nautical': 'nautical twilight',
    'phase.night': 'night',
    'tip.population': 'Population',
    'tip.area': 'Area',
    'tip.density': 'Density',
    'tip.admin': 'Municipality',
    'help': 'Drag — move · Right button / Shift — rotate · Wheel — zoom · Click a city — fly there',
    'data': 'Data',
    'type.capital': 'Capital',
    'type.city': 'City',
    'type.town': 'Town',
    'type.village': 'Village',
  },
  lv: {
    'title.eyebrow': 'Dzīvā atomu karte',
    'loading.data': 'Ielādē datus',
    'loading.atoms': 'Būvē atomus',
    'loading.traffic': 'Iedarbina satiksmi',
    'loading.error': 'Kļūda',
    'error.webgl2': 'Šī pārlūkprogramma neatbalsta WebGL2.',
    'subtitle': '{cities} pilsētas · {pop} pilsētnieku',
    'speed.pause': 'Pauze (atstarpe)',
    'speed.real': 'Reālais laiks',
    'layers': 'Slāņi',
    'layer.lights': 'Ēku gaismas',
    'layer.halos': 'Pilsētu gaismas kupoli',
    'layer.traffic': 'Ceļu satiksme',
    'layer.rail': 'Vilcieni un tramvaji',
    'layer.air': 'Aviācija',
    'layer.sea': 'Kuģi un prāmji',
    'layer.rivers': 'Upes',
    'layer.borders': 'Krasts un robeža',
    'layer.labels': 'Nosaukumi',
    'relief': 'Reljefs',
    'tour.start': '▶ Ekskursija',
    'tour.stop': '■ Apturēt',
    'home': '⌂ Visa karte',
    'goto': 'Lidot uz…',
    'stats.cars': 'transportlīdzekļi uz ceļiem',
    'stats.trains': 'vilcieni',
    'stats.planes': 'lidmašīnas',
    'stats.ships': 'kuģi',
    'stats.atoms': 'atomi',
    'phase.day': 'diena · saule {deg}°',
    'phase.twilight': 'krēsla · saule {deg}°',
    'phase.nautical': 'jūras krēsla',
    'phase.night': 'nakts',
    'tip.population': 'Iedzīvotāji',
    'tip.area': 'Platība',
    'tip.density': 'Blīvums',
    'tip.admin': 'Pašvaldība',
    'help': 'Velc — pārvietot · Labā poga / Shift — griezt · Rullītis — tuvināt · Klikšķis uz pilsētas — lidot',
    'data': 'Dati',
    'type.capital': 'Galvaspilsēta',
    'type.city': 'Pilsēta',
    'type.town': 'Pilsēta',
    'type.village': 'Ciems',
    // Latvian city types used in regions/latvia/cities.json
    'type.valstspilseta': 'Valstspilsēta',
    'type.pilseta': 'Pilsēta',
    'type.ciems': 'Ciems',
  },
};

let lang = 'en';

export function setLanguage(code) {
  lang = STRINGS[code] ? code : 'en';
  document.documentElement.lang = lang;
  return lang;
}

export const locale = () => lang;

// t('subtitle', { cities: 82 }) — falls back to English, then to the key itself
export function t(key, params) {
  let s = STRINGS[lang]?.[key] ?? STRINGS.en[key] ?? key;
  if (params) for (const [k, v] of Object.entries(params)) s = s.replace(`{${k}}`, v);
  return s;
}

// fill every element with data-i18n="key" (text) or data-i18n-title="key" (tooltip)
export function translateDom(root = document) {
  root.querySelectorAll('[data-i18n]').forEach((el) => { el.textContent = t(el.dataset.i18n); });
  root.querySelectorAll('[data-i18n-title]').forEach((el) => { el.title = t(el.dataset.i18nTitle); });
}

export function formatNumber(n) {
  return Math.round(n).toLocaleString(lang).replace(/[  ,]/g, ' ');
}
