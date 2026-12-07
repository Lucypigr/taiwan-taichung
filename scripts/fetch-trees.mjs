// One-time download of Taichung's surveyed street trees (臺中市主要道路喬木植栽: species, height, crown, TWD97 position),
// clipped to the region and saved to data/sources/<region>_trees.json.gz (committed, gzip).
// Source: 臺中市政府建設局 via data.gov.tw dataset 108167. License: 政府資料開放授權條款第1版.
// Usage: NODE_USE_ENV_PROXY=1 node scripts/fetch-trees.mjs [path/to/already-downloaded.csv]
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { REGION, project } from './region.mjs';
import { twd97ToWgs84 } from './lib/twd97.mjs';

const SRC = {
  name: '臺中市主要道路喬木植栽',
  publisher: '臺中市政府建設局',
  dataset: 'https://data.gov.tw/dataset/108167',
  license: '政府資料開放授權條款－第1版 (Open Government Data License, version 1.0)',
  url: 'https://newdatacenter.taichung.gov.tw/api/v1/no-auth/resource.download?rid=56fa93c4-0c2c-4210-9f6a-3c4033e91c23',
};
const dir = 'data/raw/trees'; mkdirSync(dir, { recursive: true });
let file = process.argv[2];
if (!file) {
  file = `${dir}/main_trees.csv`;
  if (!existsSync(file)) {
    console.log('downloading', SRC.name, '…');
    const res = await fetch(SRC.url);
    if (!res.ok) throw new Error(`download failed ${res.status}`);
    writeFileSync(file, Buffer.from(await res.arrayBuffer()));
  }
}
const lines = readFileSync(file, 'utf8').replace(/^﻿+/, '').split(/\r?\n/).filter(Boolean);
const head = lines[0].replace(/^﻿+/, '').split(',');
const col = (n) => { const i = head.indexOf(n); if (i < 0) throw new Error(`missing column ${n}`); return i; };
const [cSp, cH, cCrown, cX, cY, cRoad, cDate] = ['樹種', '樹高數值', '樹冠投影面數值', 'X座標', 'Y座標', '路段名稱', '調查日期'].map(col);
const species = [], spIdx = new Map(), trees = [];
let total = 0;
for (const l of lines.slice(1)) {
  const f = (l.match(/"([^"]*)"/g) || []).map((s) => s.slice(1, -1)); if (f.length < head.length) continue;
  total++;
  const X = +f[cX], Y = +f[cY]; if (!(X > 1e5 && Y > 2e6)) continue; // the 緯度/經度 columns are swapped in the source; TWD97 is reliable
  const [lat, lon] = twd97ToWgs84(X, Y), [x, z] = project(lat, lon);
  if (Math.abs(x) > REGION.halfSizeM || Math.abs(z) > REGION.halfSizeM) continue;
  const sp = f[cSp].trim() || '未知';
  if (!spIdx.has(sp)) { spIdx.set(sp, species.length); species.push(sp); }
  trees.push(Math.round(x * 10) / 10, Math.round(z * 10) / 10, spIdx.get(sp), Math.round((+f[cH] || 0) * 10) / 10, Math.round(+f[cCrown] || 0), f[cRoad].trim(), f[cDate].slice(0, 4));
}
const out = `data/sources/${REGION.id}_trees.json.gz`;
writeFileSync(out, gzipSync(JSON.stringify({ source: SRC, species, fields: ['x', 'z', 'species', 'height_m', 'crown_m2', 'road', 'survey_year'], trees }), { level: 9 }));
console.log(`${trees.length / 7} of ${total} surveyed trees inside the region, ${species.length} species → ${out}`);
