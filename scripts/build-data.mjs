#!/usr/bin/env node
/**
 * Builds horses.json for the general team map (all.html) from the Notion "База коней":
 * all horses, city level, status and a link to the Notion card. No addresses, no owners.
 * (Clients see only the per-selection map inside each offer, built by Make.)
 *
 * Coordinates come from City (+ Country). Without a city the horse is put in the centre of
 * its country and marked approx. Full Address is never read.
 * Geocoding uses OpenStreetMap Nominatim; results are cached in data/geocache.json, so
 * each city is looked up only once, ever.
 *
 * Runs in GitHub Actions (see .github/workflows/update-map.yml), costs no Make credits.
 *
 *   NOTION_TOKEN=secret_xxx HORSES_DB_ID=xxxx node scripts/build-data.mjs [--out dir]
 *
 * Property names can be overridden with env vars (defaults in PROPS).
 */
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const OUT = args.includes('--out') ? args[args.indexOf('--out') + 1] : '.';

const TOKEN = process.env.NOTION_TOKEN;
const DB = (process.env.HORSES_DB_ID || '').replace(/-/g, '');
if (!TOKEN || !DB) {
  console.error('Set NOTION_TOKEN and HORSES_DB_ID');
  process.exit(1);
}

const PROPS = {
  id: process.env.P_ID || 'ID Number',
  country: process.env.P_COUNTRY || 'Country',
  city: process.env.P_CITY || 'City',
  sex: process.env.P_SEX || 'Sex',
  age: process.env.P_AGE || 'Age',
  price: process.env.P_PRICE || 'Sell price',
  status: process.env.P_STATUS || 'Status',
  photos: process.env.P_PHOTOS || 'Photos',
};

const COUNTRY_CODES = {
  'голандія': 'nl', 'голландія': 'nl', 'нідерланди': 'nl', 'netherlands': 'nl', 'the netherlands': 'nl', 'holland': 'nl',
  'німеччина': 'de', 'germany': 'de', 'бельгія': 'be', 'belgium': 'be', 'данія': 'dk', 'denmark': 'dk',
  'франція': 'fr', 'france': 'fr', 'польща': 'pl', 'poland': 'pl', 'австрія': 'at', 'austria': 'at',
  'швейцарія': 'ch', 'switzerland': 'ch', 'чехія': 'cz', 'czechia': 'cz', 'czech republic': 'cz',
  'іспанія': 'es', 'spain': 'es', 'португалія': 'pt', 'portugal': 'pt', 'італія': 'it', 'italy': 'it',
  'швеція': 'se', 'sweden': 'se', 'велика британія': 'gb', 'великобританія': 'gb', 'united kingdom': 'gb',
  'uk': 'gb', 'англія': 'gb', 'england': 'gb', 'ірландія': 'ie', 'ireland': 'ie', 'люксембург': 'lu',
  'luxembourg': 'lu', 'норвегія': 'no', 'norway': 'no', 'фінляндія': 'fi', 'finland': 'fi',
  'угорщина': 'hu', 'hungary': 'hu', 'словаччина': 'sk', 'slovakia': 'sk', 'литва': 'lt', 'lithuania': 'lt',
  'латвія': 'lv', 'latvia': 'lv', 'естонія': 'ee', 'estonia': 'ee', 'україна': 'ua', 'ukraine': 'ua',
  'сша': 'us', 'usa': 'us', 'united states': 'us',
};
const CENTER = {
  nl: [52.2, 5.5, 'Netherlands'], de: [51.1, 10.4, 'Germany'], be: [50.6, 4.6, 'Belgium'], dk: [56.0, 9.5, 'Denmark'],
  fr: [46.6, 2.4, 'France'], pl: [52.1, 19.4, 'Poland'], at: [47.6, 14.1, 'Austria'], ch: [46.8, 8.2, 'Switzerland'],
  cz: [49.8, 15.5, 'Czechia'], es: [40.2, -3.6, 'Spain'], pt: [39.6, -8.0, 'Portugal'], it: [42.8, 12.6, 'Italy'],
  se: [62.0, 15.0, 'Sweden'], gb: [53.0, -1.5, 'United Kingdom'], ua: [49.0, 31.3, 'Ukraine'], ie: [53.2, -8.0, 'Ireland'],
  lu: [49.8, 6.1, 'Luxembourg'], no: [61.0, 9.0, 'Norway'], fi: [63.0, 26.0, 'Finland'], hu: [47.2, 19.4, 'Hungary'],
  sk: [48.7, 19.7, 'Slovakia'], lt: [55.3, 23.9, 'Lithuania'], lv: [56.9, 24.6, 'Latvia'], ee: [58.6, 25.0, 'Estonia'],
  us: [39.8, -98.6, 'United States'],
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function notion(p, body, method = 'POST') {
  for (let attempt = 0; attempt < 5; attempt++) {
    const res = await fetch('https://api.notion.com/v1/' + p, {
      method,
      headers: { Authorization: 'Bearer ' + TOKEN, 'Notion-Version': '2022-06-28', 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(30000),
    });
    if (res.status === 429 || res.status >= 500) { await sleep(1000 * (attempt + 1)); continue; }
    const json = await res.json();
    if (!res.ok) throw new Error(`Notion ${res.status}: ${json.message}`);
    await sleep(350);
    return json;
  }
  throw new Error('Notion: too many retries');
}

function text(prop) {
  if (!prop) return '';
  switch (prop.type) {
    case 'title': case 'rich_text': return prop[prop.type].map((t) => t.plain_text).join('').trim();
    case 'select': return prop.select?.name || '';
    case 'status': return prop.status?.name || '';
    case 'multi_select': return prop.multi_select.map((s) => s.name).join(', ');
    case 'number': return prop.number == null ? '' : String(prop.number);
    case 'unique_id': return prop.unique_id?.number == null ? '' : String(prop.unique_id.number);
    case 'formula': return String(prop.formula?.[prop.formula.type] ?? '');
    case 'rollup': return prop.rollup?.type === 'array' ? prop.rollup.array.map(text).filter(Boolean).join(', ') : '';
    default: return '';
  }
}

// First photo, only if it is a permanent (external) link. Files uploaded to Notion expire in ~1 hour.
function photo(prop) {
  const f = prop?.files?.[0];
  if (!f) return '';
  if (f.type === 'external') return f.external.url;
  return '';
}

const cacheFile = path.join(OUT, 'data', 'geocache.json');
const cache = fs.existsSync(cacheFile) ? JSON.parse(fs.readFileSync(cacheFile, 'utf8')) : {};

async function geocodeCity(city, cc) {
  const key = (cc || '-') + '|' + city.toLowerCase();
  if (key in cache) return cache[key];
  console.log('geocoding', city, cc);
  const url = new URL('https://nominatim.openstreetmap.org/search');
  url.search = new URLSearchParams({ q: city, format: 'jsonv2', limit: '1', 'accept-language': 'en', ...(cc ? { countrycodes: cc } : {}) });
  let res;
  try {
    res = await fetch(url, { headers: { 'User-Agent': 'koni-horse-map/1.0 (contact: alex.founder.404solution@gmail.com)' }, signal: AbortSignal.timeout(20000) });
  } catch (e) { console.warn('Nominatim timeout', city); await sleep(1100); return null; }
  await sleep(1100); // Nominatim: max 1 request per second
  if (!res.ok) { console.warn('Nominatim', res.status, city); return null; } // not cached, retried next run
  const [hit] = await res.json();
  cache[key] = hit ? [Number(Number(hit.lat).toFixed(4)), Number(Number(hit.lon).toFixed(4))] : null;
  return cache[key];
}

const team = [];
const stats = { total: 0, city: 0, country: 0, none: 0 };
let cursor;
console.log('Reading Notion database…');
do {
  const page = await notion(`databases/${DB}/query`, { page_size: 100, start_cursor: cursor });
  console.log(`page of ${page.results.length} horses`);
  for (const pg of page.results) {
    if (pg.archived || pg.in_trash) continue;
    const p = pg.properties;
    const country = text(p[PROPS.country]);
    const city = text(p[PROPS.city]);
    const cc = COUNTRY_CODES[country.toLowerCase()] || '';
    let ll = null, approx = false;
    if (city) ll = await geocodeCity(city, cc);
    if (!ll && cc && CENTER[cc]) { ll = CENTER[cc].slice(0, 2); approx = true; }
    stats.total++;
    if (stats.total % 100 === 0) console.log(`${stats.total} horses read, ${Object.keys(cache).length} places in cache`);
    stats[ll ? (approx ? 'country' : 'city') : 'none']++;
    const status = text(p[PROPS.status]);
    const h = {
      id: text(p[PROPS.id]),
      country: cc && CENTER[cc] ? CENTER[cc][2] : country,
      city,
      lat: ll ? ll[0] : null,
      lng: ll ? ll[1] : null,
      approx,
      sex: text(p[PROPS.sex]),
      age: text(p[PROPS.age]),
      price: Number(text(p[PROPS.price])) || null,
      photo: photo(p[PROPS.photos]),
    };
    team.push({ ...h, status, url: pg.url });
  }
  cursor = page.has_more ? page.next_cursor : undefined;
} while (cursor);

const byId = (a, b) => (Number(b.id) || 0) - (Number(a.id) || 0);
const meta = { updated: new Date().toISOString() };
fs.mkdirSync(path.join(OUT, 'data'), { recursive: true });
fs.writeFileSync(cacheFile, JSON.stringify(cache, null, 1));
fs.writeFileSync(path.join(OUT, 'horses.json'), JSON.stringify({ ...meta, horses: team.sort(byId) }));
console.log(stats);
