// One-time download of raw OSM data for the region (NOT done by players at runtime).
// Data © OpenStreetMap contributors, ODbL 1.0.
import { writeFileSync, mkdirSync } from 'node:fs';
import { REGION, bbox } from './region.mjs';

const b = bbox();
const margin = 0.0015; // fetch a bit beyond the region so edge roads are complete
const N = 2; // split into N x N tiles to stay under the API node limit
mkdirSync('data/raw', { recursive: true });
const lat0 = b.minLat - margin, lat1 = b.maxLat + margin;
const lon0 = b.minLon - margin, lon1 = b.maxLon + margin;
for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) {
  const s = lat0 + ((lat1 - lat0) * i) / N, n = lat0 + ((lat1 - lat0) * (i + 1)) / N;
  const w = lon0 + ((lon1 - lon0) * j) / N, e = lon0 + ((lon1 - lon0) * (j + 1)) / N;
  const url = `https://api.openstreetmap.org/api/0.6/map.json?bbox=${w.toFixed(6)},${s.toFixed(6)},${e.toFixed(6)},${n.toFixed(6)}`;
  console.log('GET', url);
  const res = await fetch(url, { headers: { 'User-Agent': 'taichung-open-world-data-builder/0.1 (one-time preprocessing)' } });
  if (!res.ok) throw new Error(`${res.status} ${await res.text()}`);
  const txt = await res.text();
  writeFileSync(`data/raw/${REGION.id}_${i}_${j}.json`, txt);
  console.log(' ->', (txt.length / 1e6).toFixed(2), 'MB');
  await new Promise((r) => setTimeout(r, 1500));
}
