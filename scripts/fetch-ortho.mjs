// One-time download of aerial orthophoto tiles (內政部國土測繪中心 臺灣通用電子地圖正射影像, WMTS layer PHOTO2)
// for the region, into data/raw/ortho (NOT committed). The imagery is only used offline by sample-ortho.mjs to
// measure roof colours and tree-canopy positions; no imagery is shipped with the game.
// Source: https://maps.nlsc.gov.tw — 政府資料開放授權條款第1版, cite 內政部國土測繪中心.
import { mkdirSync, existsSync, writeFileSync } from 'node:fs';
import { bbox } from './region.mjs';
import { lonLatToPixel, TILE } from './lib/webmerc.mjs';

export const Z = 18; // ≈0.55 m / px at 24°N
const URL = (x, y) => `https://wmts.nlsc.gov.tw/wmts/PHOTO2/default/GoogleMapsCompatible/${Z}/${y}/${x}`;
const dir = `data/raw/ortho/${Z}`; mkdirSync(dir, { recursive: true });
const b = bbox(), m = 0.0006;
const [x0, y0] = lonLatToPixel(b.maxLat + m, b.minLon - m, Z), [x1, y1] = lonLatToPixel(b.minLat - m, b.maxLon + m, Z);
const tiles = [];
for (let ty = Math.floor(y0 / TILE); ty <= Math.floor(y1 / TILE); ty++) for (let tx = Math.floor(x0 / TILE); tx <= Math.floor(x1 / TILE); tx++) tiles.push([tx, ty]);
const todo = tiles.filter(([x, y]) => !existsSync(`${dir}/${y}_${x}.jpg`));
console.log(`${tiles.length} tiles, ${todo.length} to download`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let done = 0, failed = 0;
async function worker() {
  while (todo.length) {
    const [x, y] = todo.shift();
    for (let a = 1; a <= 4; a++) {
      try {
        const res = await fetch(URL(x, y), { headers: { 'User-Agent': 'taichung-open-world-data-builder/0.3 (one-time preprocessing)' } });
        const buf = Buffer.from(await res.arrayBuffer());
        if (res.ok && buf[0] === 0xff && buf[1] === 0xd8) { writeFileSync(`${dir}/${y}_${x}.jpg`, buf); break; }
        throw new Error(`HTTP ${res.status}`);
      } catch (e) { if (a === 4) { failed++; console.warn('failed', x, y, e.message); } else await sleep(2000 * a); }
    }
    if (++done % 100 === 0) console.log(done, 'done');
    await sleep(150); // be gentle with the public service
  }
}
await Promise.all([worker(), worker(), worker()]);
console.log(`finished: ${done} fetched, ${failed} failed`);
