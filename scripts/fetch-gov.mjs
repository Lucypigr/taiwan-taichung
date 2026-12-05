// One-time download of Taichung City official building footprints (臺中市114年建物成果資料, with floor counts),
// clipped to the region and saved to data/sources/<region>_gov_buildings.json.gz (committed, gzip).
// Source: 臺中市政府 via data.gov.tw dataset 169806. License: 政府資料開放授權條款第1版 (Open Government Data License v1).
// Requires `7z` (p7zip) to extract the archive. Usage: node scripts/fetch-gov.mjs [path/to/already-downloaded.7z]
import { execFileSync } from 'node:child_process';
import { createWriteStream, existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { REGION, bbox } from './region.mjs';
import { readPolygons, dbfReader } from './lib/shapefile.mjs';

const SRC = {
  name: '臺中市114年建物成果資料',
  publisher: '臺中市政府',
  dataset: 'https://data.gov.tw/dataset/169806',
  license: '政府資料開放授權條款－第1版 (Open Government Data License, version 1.0)',
  licenseUrl: 'https://data.gov.tw/license',
  driveId: '1i8TxgAoLGCFdSe5Ug5550oKvjzzGPcr4',
};
const dir = 'data/raw/gov'; mkdirSync(dir, { recursive: true });
let archive = process.argv[2];
if (!archive) {
  archive = `${dir}/buildings114.7z`;
  if (!existsSync(archive)) {
    console.log('downloading', SRC.name, '(~78 MB)…');
    const res = await fetch(`https://drive.usercontent.google.com/download?id=${SRC.driveId}&export=download&confirm=t`);
    if (!res.ok) throw new Error(`download failed ${res.status}`);
    await pipeline(Readable.fromWeb(res.body), createWriteStream(archive));
  }
}
const ext = `${dir}/extract`;
if (!existsSync(ext)) {
  try { execFileSync('7z', ['x', '-y', `-o${ext}`, archive], { stdio: 'ignore' }); }
  catch { throw new Error(`Please extract ${archive} into ${ext} (needs 7z / p7zip).`); }
}
const find = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? find(`${d}/${e.name}`) : [`${d}/${e.name}`]));
const shp = find(ext).find((f) => f.endsWith('.shp')); if (!shp) throw new Error('no .shp found');

// region bbox in TWD97 (approximate inverse via sampling: 1 deg lat ≈ 110.8 km, 1 deg lon ≈ 101.6 km at 24°N)
const b = bbox();
const toTwd = (lat, lon) => { // forward TM for the bbox only (simple series, ample accuracy for clipping)
  const k = Math.PI / 180, a = 6378137, e2 = 0.00669438002290, k0 = 0.9999, ph = lat * k, l = (lon - 121) * k;
  const N = a / Math.sqrt(1 - e2 * Math.sin(ph) ** 2), T = Math.tan(ph) ** 2, C = (e2 / (1 - e2)) * Math.cos(ph) ** 2, A = l * Math.cos(ph);
  const M = a * ((1 - e2 / 4 - (3 * e2 * e2) / 64) * ph - ((3 * e2) / 8 + (3 * e2 * e2) / 32) * Math.sin(2 * ph) + ((15 * e2 * e2) / 256) * Math.sin(4 * ph));
  return [250000 + k0 * N * (A + ((1 - T + C) * A ** 3) / 6), k0 * (M + N * Math.tan(ph) * (A * A / 2 + ((5 - T + 9 * C) * A ** 4) / 24))];
};
const [x0, y0] = toTwd(b.minLat, b.minLon), [x1, y1] = toTwd(b.maxLat, b.maxLon);
const pad = 60; // keep buildings straddling the edge
const rec = dbfReader(shp.replace(/\.shp$/, '.dbf'));
const ringArea = (r) => { let s = 0; for (let i = 0; i < r.length; i++) { const p = r[i], q = r[(i + 1) % r.length]; s += p[0] * q[1] - q[0] * p[1]; } return Math.abs(s / 2); };
const features = [];
for (const f of readPolygons(shp, [x0 - pad, y0 - pad, x1 + pad, y1 + pad])) {
  const r = rec(f.index);
  const outer = f.parts.reduce((m, p) => (ringArea(p) > ringArea(m) ? p : m), f.parts[0]);
  // [floors, heightClass(B1B), structure(B1C), id, x0, y0, x1, y1, ...] in TWD97 meters (cm precision)
  features.push([+r.B1D || 0, +r.B1B || 0, +r.B1C || 0, +r.ID || f.index, ...outer.flatMap((p) => [Math.round(p[0] * 100) / 100, Math.round(p[1] * 100) / 100])]);
}
mkdirSync('data/sources', { recursive: true });
const out = `data/sources/${REGION.id}_gov_buildings.json.gz`;
writeFileSync(out, gzipSync(JSON.stringify({
  source: SRC, crs: 'EPSG:3826 (TWD97 TM2 121)', fields: ['floors(B1D)', 'heightClass(B1B)', 'structure(B1C: 2/5=鐵皮或簡易, 3=磚造, 4=RC)', 'id', 'x,y…'],
  extractedAt: new Date().toISOString().slice(0, 10), features,
}), { level: 9 }));
console.log(`wrote ${out}: ${features.length} buildings`);
