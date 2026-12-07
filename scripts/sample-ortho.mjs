// Measures real-world facts from the aerial orthophoto tiles downloaded by fetch-ortho.mjs:
//   - roof colour of every official building footprint (median of interior pixels)
//   - tree-canopy positions (green + textured pixels outside buildings), thinned to one tree per crown
// Output: data/sources/<region>_ortho.json.gz (numbers only; no imagery is stored or shipped).
// Imagery: 內政部國土測繪中心 臺灣通用電子地圖正射影像 (政府資料開放授權條款第1版).
import { readFileSync, existsSync, writeFileSync } from 'node:fs';
import { gunzipSync, gzipSync } from 'node:zlib';
import jpeg from 'jpeg-js';
import { REGION } from './region.mjs';
import { twd97ToWgs84 } from './lib/twd97.mjs';
import { lonLatToPixel, pixelToLonLat, TILE } from './lib/webmerc.mjs';

const Z = 18, DIR = `data/raw/ortho/${Z}`;
const R = 6378137, K = Math.PI / 180, C0 = REGION.center, HALF = REGION.halfSizeM;
const toLocal = (lat, lon) => [(lon - C0.lon) * K * R * Math.cos(C0.lat * K), -(lat - C0.lat) * K * R];
const fromLocal = (x, z) => [C0.lat - z / (K * R), C0.lon + x / (K * R * Math.cos(C0.lat * K))];

// ---------- tile access ----------
const cache = new Map();
function tile(tx, ty) {
  const k = ty * 1e7 + tx; let t = cache.get(k);
  if (t === undefined) {
    const f = `${DIR}/${ty}_${tx}.jpg`;
    t = existsSync(f) ? jpeg.decode(readFileSync(f), { useTArray: true, formatAsRGBA: false }).data : null;
    cache.set(k, t);
  }
  return t;
}
function px(gx, gy, out) { // global pixel -> rgb (raw)
  const tx = Math.floor(gx / TILE), ty = Math.floor(gy / TILE), t = tile(tx, ty);
  if (!t) return false;
  const i = ((Math.floor(gy) - ty * TILE) * TILE + (Math.floor(gx) - tx * TILE)) * 3;
  out[0] = t[i]; out[1] = t[i + 1]; out[2] = t[i + 2]; return true;
}
// region in global pixels (z = south -> larger y)
const [gx0, gy0] = lonLatToPixel(...fromLocal(-HALF, -HALF), Z), [gx1, gy1] = lonLatToPixel(...fromLocal(HALF, HALF), Z);
const W = Math.ceil(gx1 - gx0), H = Math.ceil(gy1 - gy0), mpp = (2 * HALF) / W; // metres per pixel
console.log(`region ${W}x${H}px, ${mpp.toFixed(3)} m/px`);

// ---------- colour correction: per-channel 1%..99% stretch (the mosaic is hazy and dark) ----------
const hist = [new Uint32Array(256), new Uint32Array(256), new Uint32Array(256)], c = [0, 0, 0];
for (let y = 0; y < H; y += 7) for (let x = 0; x < W; x += 7) if (px(gx0 + x, gy0 + y, c)) for (let k = 0; k < 3; k++) hist[k][c[k]]++;
const pct = (h, p) => { let tot = 0; for (const v of h) tot += v; let a = 0; for (let i = 0; i < 256; i++) { a += h[i]; if (a >= tot * p) return i; } return 255; };
const lo = hist.map((h) => pct(h, 0.01)), hi = hist.map((h) => pct(h, 0.99));
const LUT = [0, 1, 2].map((k) => Uint8Array.from({ length: 256 }, (_, v) => Math.max(0, Math.min(255, Math.round(255 * Math.pow(Math.max(0, (v - lo[k]) / (hi[k] - lo[k])), 0.9))))));
console.log('stretch', lo, hi);
const rgb = (gx, gy, out) => { if (!px(gx, gy, out)) return false; for (let k = 0; k < 3; k++) out[k] = LUT[k][out[k]]; return true; };

// ---------- building footprints -> pixel rings, building mask ----------
const gov = JSON.parse(gunzipSync(readFileSync(`data/sources/${REGION.id}_gov_buildings.json.gz`)).toString('utf8'));
const mask = new Uint8Array(W * H);
const pip = (x, y, r) => { let s = false; for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) { const ax = r[i], ay = r[i + 1], bx = r[j], by = r[j + 1]; if ((ay > y) !== (by > y) && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) s = !s; } return s; };
const edgeDist = (x, y, r) => { let d = Infinity; for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) { const ax = r[j], ay = r[j + 1], ex = r[i] - ax, ey = r[i + 1] - ay, l2 = ex * ex + ey * ey || 1, t = Math.max(0, Math.min(1, ((x - ax) * ex + (y - ay) * ey) / l2)); d = Math.min(d, Math.hypot(x - ax - ex * t, y - ay - ey * t)); } return d; };
const roofs = [];
const tmp = [0, 0, 0];
for (const [, , , gid, ...xy] of gov.features) {
  const ring = []; // local pixel coords relative to region origin
  for (let i = 0; i < xy.length; i += 2) { const [la, lo2] = twd97ToWgs84(xy[i], xy[i + 1]); const [gx, gy] = lonLatToPixel(la, lo2, Z); ring.push(gx - gx0, gy - gy0); }
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let i = 0; i < ring.length; i += 2) { x0 = Math.min(x0, ring[i]); x1 = Math.max(x1, ring[i]); y0 = Math.min(y0, ring[i + 1]); y1 = Math.max(y1, ring[i + 1]); }
  if (x1 < 0 || y1 < 0 || x0 >= W || y0 >= H) continue;
  const rs = [], gs = [], bs = [];
  for (let y = Math.max(0, Math.floor(y0)); y <= Math.min(H - 1, Math.ceil(y1)); y++) for (let x = Math.max(0, Math.floor(x0)); x <= Math.min(W - 1, Math.ceil(x1)); x++) {
    if (!pip(x + 0.5, y + 0.5, ring)) continue;
    mask[y * W + x] = 1;
    if (edgeDist(x + 0.5, y + 0.5, ring) < 1.6) continue; // skip eaves / neighbours / misregistration
    if (rgb(gx0 + x, gy0 + y, tmp)) { rs.push(tmp[0]); gs.push(tmp[1]); bs.push(tmp[2]); }
  }
  if (rs.length >= 4) {
    const med = (a) => { a.sort((p, q) => p - q); return a[a.length >> 1]; };
    roofs.push(gid, (med(rs) << 16) | (med(gs) << 8) | med(bs));
  }
}
console.log(`roof colours: ${roofs.length / 2} of ${gov.features.length} buildings`);

// ---------- tree canopy: 2 m cells, fraction of vegetation pixels + texture ----------
const CELL = Math.max(2, Math.round(2 / mpp)); // pixels per cell edge (~2 m)
const CW = Math.floor(W / CELL), CH = Math.floor(H / CELL);
const canopy = new Float32Array(CW * CH);
// per-cell sums of vegetation pixels; this imagery renders foliage olive (r ≈ g, low blue), so test g vs r and b vs g
const cVeg = new Float32Array(CW * CH), cN = new Float32Array(CW * CH), cS = new Float32Array(CW * CH), cS2 = new Float32Array(CW * CH), cB = new Float32Array(CW * CH), cE = new Float32Array(CW * CH);
for (let cy = 0; cy < CH; cy++) for (let cx = 0; cx < CW; cx++) {
  const q = cy * CW + cx;
  for (let y = cy * CELL; y < (cy + 1) * CELL; y++) for (let x = cx * CELL; x < (cx + 1) * CELL; x++) {
    if (mask[y * W + x]) { cB[q]++; continue; }
    if (!rgb(gx0 + x, gy0 + y, tmp)) continue;
    cN[q]++;
    const [r, g, b] = tmp;
    if (2 * g - r - b > 8 && g >= 0.86 * r && b < 0.82 * g && g > 25) { cVeg[q]++; const l = (r + 2 * g + b) / 4; cS[q] += l; cS2[q] += l * l; cE[q] += 2 * g - r - b; }
  }
}
for (let cy = 1; cy < CH - 1; cy++) for (let cx = 1; cx < CW - 1; cx++) {
  const q = cy * CW + cx;
  if (cB[q] > CELL * CELL * 0.3 || cN[q] < 2 || cVeg[q] / cN[q] < 0.45) continue;
  let v = 0, s1 = 0, s2 = 0; // texture over 3x3 cells (~6 m)
  for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) { const k = q + j * CW + i; v += cVeg[k]; s1 += cS[k]; s2 += cS2[k]; }
  const mean = s1 / v, sd = Math.sqrt(Math.max(0, s2 / v - mean * mean));
  if (sd < 4.5) continue; // mown grass is smooth
  const m1 = cS[q] / cVeg[q], sd1 = Math.sqrt(Math.max(0, cS2[q] / cVeg[q] - m1 * m1));
  if (sd1 < 4) continue;
  if (cE[q] / cVeg[q] > 27 && m1 > 80) continue; // vivid, sunlit green = lawn (canopy here is olive and darker) // ...also inside the cell itself (lawn next to a shadow edge is textured only at 6 m)
  canopy[q] = (cVeg[q] / cN[q]) * Math.min(1, sd / 10);
}
// smooth density (3x3) then greedy thinning: one tree per ~5 m crown, larger crowns -> larger trees
const dens = new Float32Array(CW * CH), cand = [];
for (let cy = 1; cy < CH - 1; cy++) for (let cx = 1; cx < CW - 1; cx++) {
  if (!canopy[cy * CW + cx]) continue;
  let d = 0; for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) d += canopy[(cy + j) * CW + cx + i] ? 1 : 0;
  dens[cy * CW + cx] = d; if (d >= 3) cand.push(cy * CW + cx);
}
cand.sort((a, b) => dens[b] - dens[a] || a - b);
const cellM = CELL * mpp, MIN = 5.2, grid = new Map(), trees = [];
const key = (x, z) => `${Math.floor(x / MIN)},${Math.floor(z / MIN)}`;
for (const id of cand) {
  const cx = id % CW, cy = (id / CW) | 0;
  const [la, lo2] = pixelToLonLat(gx0 + (cx + 0.5) * CELL, gy0 + (cy + 0.5) * CELL, Z), [x, z] = toLocal(la, lo2);
  if (Math.abs(x) > HALF || Math.abs(z) > HALF) continue;
  let ok = true;
  for (let i = -1; i <= 1 && ok; i++) for (let j = -1; j <= 1 && ok; j++) for (const t of grid.get(`${Math.floor(x / MIN) + i},${Math.floor(z / MIN) + j}`) || []) if (Math.hypot(t[0] - x, t[1] - z) < MIN) { ok = false; break; }
  if (!ok) continue;
  // crown size: canopy cells within ~5 m
  let big = 0; const rr = Math.round(5 / cellM);
  for (let j = -rr; j <= rr; j++) for (let i = -rr; i <= rr; i++) { const q = (cy + j) * CW + cx + i; if (q >= 0 && q < canopy.length && canopy[q]) big++; }
  const s = Math.max(0.7, Math.min(1.35, 0.6 + big / ((2 * rr + 1) ** 2) * 0.9));
  const t = [Math.round(x * 10) / 10, Math.round(z * 10) / 10, Math.round(s * 100) / 100];
  (grid.get(key(x, z)) || grid.set(key(x, z), []).get(key(x, z))).push(t); trees.push(t);
}
console.log(`trees: ${trees.length}`);

const out = `data/sources/${REGION.id}_ortho.json.gz`;
writeFileSync(out, gzipSync(JSON.stringify({
  source: { name: '臺灣通用電子地圖正射影像', publisher: '內政部國土測繪中心', url: 'https://maps.nlsc.gov.tw/', license: '政府資料開放授權條款－第1版', zoom: Z },
  note: 'Derived measurements only (roof colour per official building id, tree positions in local metres). No imagery.',
  roofs, trees: trees.flat(),
}), { level: 9 }));
console.log('wrote', out);
