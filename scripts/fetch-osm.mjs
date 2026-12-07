// One-time download of raw OSM data for the region (NOT done by players at runtime).
// Uses an Overpass API instance and asks only for the features the map builder uses, in tiles, one request at a time.
// Data © OpenStreetMap contributors, ODbL 1.0.
// Usage: node scripts/fetch-osm.mjs [overpassUrl]   (REVERSE=1 to start from the last tile)
import { writeFileSync, readFileSync, mkdirSync, existsSync, readdirSync, rmSync } from 'node:fs';
import { REGION, bbox } from './region.mjs';

const ENDPOINT = process.argv[2] || process.env.OVERPASS_URL || 'https://maps.mail.ru/osm/tools/overpass/api/interpreter';
const b = bbox();
const margin = 0.0015; // fetch a bit beyond the region so edge roads are complete
const N = Math.max(1, Math.ceil(REGION.halfSizeM / 625)); // ~1.25 km tiles
mkdirSync('data/raw', { recursive: true });
// drop stale tiles of this region when the region or tiling changed (tile names alone don't encode the extent)
const sig = JSON.stringify({ center: REGION.center, half: REGION.halfSizeM, N }), SIG = `data/raw/${REGION.id}.tiling`;
if (!existsSync(SIG) || readFileSync(SIG, 'utf8') !== sig) {
  for (const f of readdirSync('data/raw')) if (/^.+_\d+_\d+\.json$/.test(f) && f.startsWith(`${REGION.id}_`)) rmSync(`data/raw/${f}`);
  writeFileSync(SIG, sig);
}
const lat0 = b.minLat - margin, lat1 = b.maxLat + margin, lon0 = b.minLon - margin, lon1 = b.maxLon + margin;

const query = (s, w, n, e) => `[out:json][timeout:300][bbox:${s},${w},${n},${e}];
(
  way[highway]; way[building]; way["building:part"]; way[landuse]; way[leisure]; way[natural]; way[waterway];
  way[railway]; way[amenity]; way[area]; way[man_made=bridge];
  relation[type=multipolygon]; relation[type=building];
  node[highway~"^(traffic_signals|crossing|bus_stop|street_lamp)$"]; node[natural=tree];
  node[name][shop]; node[name][amenity];
);
(._; >;);
out body qt;`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// REVERSE=1 walks the tiles from the other end, so a second instance on another Overpass server can share the work
const order = []; for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) order.push([i, j]);
if (process.env.REVERSE) order.reverse();
async function get(s, w, n, e, tries) {
  const q = query(s.toFixed(6), w.toFixed(6), n.toFixed(6), e.toFixed(6));
  for (let attempt = 1; attempt <= tries; attempt++) {
    const res = await fetch(ENDPOINT, {
      method: 'POST', body: new URLSearchParams({ data: q }),
      headers: { 'User-Agent': 'taichung-open-world-data-builder/0.2 (one-time preprocessing)' },
    }).catch((err) => ({ ok: false, status: 0, text: async () => String(err) }));
    const txt = await res.text();
    if (res.ok && txt.trimStart().startsWith('{') && !/"remark":\s*"runtime error/.test(txt)) return txt;
    console.log(`  attempt ${attempt} failed: ${res.status} ${txt.slice(0, 80).replace(/\s+/g, ' ')}`);
    if (attempt < tries) await sleep(15000 * attempt);
  }
  return null;
}
// dense tiles can time out: fall back to fetching the four quarters and merging them (deduplicated by type + id)
async function fetchTile(s, w, n, e, depth = 0) {
  const txt = await get(s, w, n, e, depth ? 3 : 2);
  if (txt) return txt;
  if (depth >= 3) throw new Error(`tile ${s},${w} failed at depth ${depth}`);
  console.log(`  splitting into quarters (depth ${depth + 1})`);
  const mlat = (s + n) / 2, mlon = (w + e) / 2, seen = new Set(), elements = [];
  let head = null;
  for (const [a, b, c, d] of [[s, w, mlat, mlon], [s, mlon, mlat, e], [mlat, w, n, mlon], [mlat, mlon, n, e]]) {
    const j = JSON.parse(await fetchTile(a, b, c, d, depth + 1)); head ??= j;
    for (const el of j.elements) { const k = el.type + el.id; if (!seen.has(k)) { seen.add(k); elements.push(el); } }
    await sleep(3000);
  }
  return JSON.stringify({ ...head, elements });
}
for (const [i, j] of order) {
  const file = `data/raw/${REGION.id}_${i}_${j}.json`;
  if (existsSync(file) && !process.env.REFETCH) { console.log('skip', file); continue; }
  const s = lat0 + ((lat1 - lat0) * i) / N, n = lat0 + ((lat1 - lat0) * (i + 1)) / N;
  const w = lon0 + ((lon1 - lon0) * j) / N, e = lon0 + ((lon1 - lon0) * (j + 1)) / N;
  console.log(`tile ${i},${j}`);
  const txt = await fetchTile(s, w, n, e);
  if (existsSync(file) && !process.env.REFETCH) { console.log(' (written meanwhile by another instance)'); continue; }
  writeFileSync(file, txt); console.log(' ->', (txt.length / 1e6).toFixed(2), 'MB');
  await sleep(3000);
}
