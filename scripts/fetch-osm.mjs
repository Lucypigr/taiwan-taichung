// One-time download of raw OSM data for the region (NOT done by players at runtime).
// Uses an Overpass API instance and asks only for the features the map builder uses, in tiles, one request at a time.
// Data © OpenStreetMap contributors, ODbL 1.0.
// Usage: node scripts/fetch-osm.mjs [overpassUrl]
import { writeFileSync, mkdirSync, existsSync, readdirSync, rmSync } from 'node:fs';
import { REGION, bbox } from './region.mjs';

const ENDPOINT = process.argv[2] || process.env.OVERPASS_URL || 'https://maps.mail.ru/osm/tools/overpass/api/interpreter';
const b = bbox();
const margin = 0.0015; // fetch a bit beyond the region so edge roads are complete
const N = Math.max(1, Math.ceil(REGION.halfSizeM / 625)); // ~1.25 km tiles
mkdirSync('data/raw', { recursive: true });
// drop stale tiles of this region from a previous tiling
for (const f of readdirSync('data/raw')) if (f.startsWith(`${REGION.id}_`) && !/^.+_\d+_\d+\.json$/.test(f)) rmSync(`data/raw/${f}`);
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
for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) {
  const file = `data/raw/${REGION.id}_${i}_${j}.json`;
  if (existsSync(file) && !process.env.REFETCH) { console.log('skip', file); continue; }
  const s = lat0 + ((lat1 - lat0) * i) / N, n = lat0 + ((lat1 - lat0) * (i + 1)) / N;
  const w = lon0 + ((lon1 - lon0) * j) / N, e = lon0 + ((lon1 - lon0) * (j + 1)) / N;
  const q = query(s.toFixed(6), w.toFixed(6), n.toFixed(6), e.toFixed(6));
  for (let attempt = 1; ; attempt++) {
    console.log(`tile ${i},${j} (attempt ${attempt})`);
    const res = await fetch(ENDPOINT, {
      method: 'POST', body: new URLSearchParams({ data: q }),
      headers: { 'User-Agent': 'taichung-open-world-data-builder/0.2 (one-time preprocessing)' },
    }).catch((err) => ({ ok: false, status: 0, text: async () => String(err) }));
    const txt = await res.text();
    if (res.ok && txt.trimStart().startsWith('{') && !/"remark":\s*"runtime error/.test(txt)) {
      writeFileSync(file, txt); console.log(' ->', (txt.length / 1e6).toFixed(2), 'MB'); break;
    }
    if (attempt >= 5) throw new Error(`tile ${i},${j} failed: ${res.status} ${txt.slice(0, 300)}`);
    await sleep(15000 * attempt);
  }
  await sleep(3000);
}
