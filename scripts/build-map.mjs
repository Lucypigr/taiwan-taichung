// Converts raw OSM JSON (data/raw) into cleaned, projected, chunked map data (public/data/<region>).
// Data © OpenStreetMap contributors, ODbL 1.0. Inferred buildings are flagged with g:1.
import { readFileSync, readdirSync, writeFileSync, mkdirSync, rmSync, existsSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { twd97ToWgs84 } from './lib/twd97.mjs';
import { REGION, project } from './region.mjs';

const HALF = REGION.halfSizeM, CS = REGION.chunkSize, N = Math.round((2 * HALF) / CS);
const OUT = `public/data/${REGION.id}`;
const r1 = (v) => Math.round(v * 10) / 10;
const r2 = (v) => Math.round(v * 100) / 100;

// ---------- seeded RNG ----------
function rng(seed) {
  let a = seed >>> 0 || 1;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = rng(20240607);

// ---------- load ----------
const nodes = new Map(), ways = new Map(), rels = new Map();
for (const f of readdirSync('data/raw').filter((f) => f.startsWith(`${REGION.id}_`) && f.endsWith('.json'))) {
  for (const e of JSON.parse(readFileSync(`data/raw/${f}`, 'utf8')).elements) {
    (e.type === 'node' ? nodes : e.type === 'way' ? ways : rels).set(e.id, e);
  }
}
// surveyed street trees with species (臺中市主要道路喬木植栽, scripts/fetch-trees.mjs)
const TREES_FILE = `data/sources/${REGION.id}_trees.json.gz`;
const treeSrc = existsSync(TREES_FILE) ? JSON.parse(gunzipSync(readFileSync(TREES_FILE)).toString('utf8')) : null;
const survey = treeSrc ? Array.from({ length: treeSrc.trees.length / 7 }, (_, j) => { const t = treeSrc.trees.slice(j * 7, j * 7 + 7); return { x: t[0], z: t[1], sp: treeSrc.species[t[2]], h: t[3], road: t[5] }; }) : null;
const surveyAt = new Map(); // "x,z" (rounded like the chunk data) -> surveyed tree
// measurements from the aerial orthophoto (scripts/sample-ortho.mjs): roof colours + real tree positions
const ORTHO_FILE = `data/sources/${REGION.id}_ortho.json.gz`;
const ortho = existsSync(ORTHO_FILE) ? JSON.parse(gunzipSync(readFileSync(ORTHO_FILE)).toString('utf8')) : null;
const roofColor = new Map(); if (ortho) for (let i = 0; i < ortho.roofs.length; i += 2) roofColor.set(ortho.roofs[i], ortho.roofs[i + 1]);
const P = new Map();
const pt = (id) => {
  let p = P.get(id);
  if (!p) { const n = nodes.get(id); if (!n) return null; p = project(n.lat, n.lon); P.set(id, p); }
  return p;
};
const wayPts = (w) => w.nodes.map(pt).filter(Boolean);

// ---------- geometry helpers ----------
const area = (r) => { let a = 0; for (let i = 0; i < r.length; i++) { const p = r[i], q = r[(i + 1) % r.length]; a += p[0] * q[1] - q[0] * p[1]; } return a / 2; };
const centroid = (r) => { let x = 0, z = 0; for (const p of r) { x += p[0]; z += p[1]; } return [x / r.length, z / r.length]; };
function pip(p, r) {
  let c = false;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const a = r[i], b = r[j];
    if ((a[1] > p[1]) !== (b[1] > p[1]) && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) c = !c;
  }
  return c;
}
function cleanRing(pts) {
  let r = pts.slice();
  if (r.length > 1 && r[0][0] === r.at(-1)[0] && r[0][1] === r.at(-1)[1]) r.pop();
  // drop near-duplicate and collinear points
  for (let pass = 0; pass < 2; pass++) {
    const o = [];
    for (let i = 0; i < r.length; i++) {
      const a = o.length ? o.at(-1) : r.at(-1), b = r[i], c = r[(i + 1) % r.length];
      if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 0.4) continue;
      const cr = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
      const l = Math.hypot(b[0] - a[0], b[1] - a[1]) * Math.hypot(c[0] - b[0], c[1] - b[1]);
      if (l > 0 && Math.abs(cr) / l < 0.02) continue;
      o.push(b);
    }
    r = o;
  }
  if (r.length < 3) return null;
  if (area(r) < 0) r.reverse();
  return r;
}
// Spatial helpers for large regions: chunk range covered by points, and a uniform grid index over rings.
const bboxOf = (pts) => { let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity; for (const p of pts) { if (p[0] < a) a = p[0]; if (p[1] < b) b = p[1]; if (p[0] > c) c = p[0]; if (p[1] > d) d = p[1]; } return [a, b, c, d]; };
function chunkSpan(pts, pad = 0) {
  const [a, b, c, d] = bboxOf(pts), cl = (v) => Math.max(0, Math.min(N - 1, v));
  return [cl(Math.floor((a - pad + HALF) / CS)), cl(Math.floor((b - pad + HALF) / CS)), cl(Math.floor((c + pad + HALF) / CS)), cl(Math.floor((d + pad + HALF) / CS))];
}
function* chunksOf(pts, pad = 0) { const [x0, z0, x1, z1] = chunkSpan(pts, pad); for (let cx = x0; cx <= x1; cx++) for (let cz = z0; cz <= z1; cz++) yield [cx, cz]; }
function gridIndex(items, ringOf, G = 50) {
  const m = new Map();
  for (const it of items) { const [a, b, c, d] = bboxOf(ringOf(it)); for (let x = Math.floor(a / G); x <= Math.floor(c / G); x++) for (let z = Math.floor(b / G); z <= Math.floor(d / G); z++) { const k = x + ',' + z; (m.get(k) || m.set(k, []).get(k)).push(it); } }
  return {
    near: (p) => m.get(Math.floor(p[0] / G) + ',' + Math.floor(p[1] / G)) || [],
    around: (p) => { const o = [], x = Math.floor(p[0] / G), z = Math.floor(p[1] / G); for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) o.push(...(m.get((x + i) + ',' + (z + j)) || [])); return o; },
  };
}
// Join member ways into closed rings (multipolygons).
function assembleRings(wayList) {
  const segs = wayList.map((w) => w.nodes.slice()).filter((s) => s.length > 1);
  const rings = [];
  while (segs.length) {
    let cur = segs.shift();
    let guard = 0;
    while (cur[0] !== cur.at(-1) && guard++ < 1000) {
      const i = segs.findIndex((s) => s[0] === cur.at(-1) || s.at(-1) === cur.at(-1));
      if (i < 0) break;
      const s = segs.splice(i, 1)[0];
      cur = cur.concat(s[0] === cur.at(-1) ? s.slice(1) : s.reverse().slice(1));
    }
    if (cur[0] === cur.at(-1)) rings.push(cur.map(pt).filter(Boolean));
  }
  return rings;
}
// Sutherland–Hodgman polygon clip to axis-aligned rect
function clipPoly(poly, x0, z0, x1, z1) {
  const edges = [[(p) => p[0] >= x0, (a, b) => [x0, a[1] + ((b[1] - a[1]) * (x0 - a[0])) / (b[0] - a[0])]],
    [(p) => p[0] <= x1, (a, b) => [x1, a[1] + ((b[1] - a[1]) * (x1 - a[0])) / (b[0] - a[0])]],
    [(p) => p[1] >= z0, (a, b) => [a[0] + ((b[0] - a[0]) * (z0 - a[1])) / (b[1] - a[1]), z0]],
    [(p) => p[1] <= z1, (a, b) => [a[0] + ((b[0] - a[0]) * (z1 - a[1])) / (b[1] - a[1]), z1]]];
  let out = poly;
  for (const [inside, inter] of edges) {
    const inp = out; out = [];
    for (let i = 0; i < inp.length; i++) {
      const a = inp[i], b = inp[(i + 1) % inp.length];
      if (inside(b)) { if (!inside(a)) out.push(inter(a, b)); out.push(b); } else if (inside(a)) out.push(inter(a, b));
    }
    if (!out.length) return null;
  }
  return out.length >= 3 ? out : null;
}
// Liang–Barsky clip of polyline into pieces inside rect
function clipLine(pts, x0, z0, x1, z1) {
  const pieces = []; let cur = null;
  for (let i = 0; i < pts.length - 1; i++) {
    const [ax, az] = pts[i], [bx, bz] = pts[i + 1];
    const dx = bx - ax, dz = bz - az;
    let t0 = 0, t1 = 1, ok = true;
    for (const [p, q] of [[-dx, ax - x0], [dx, x1 - ax], [-dz, az - z0], [dz, z1 - az]]) {
      if (p === 0) { if (q < 0) { ok = false; break; } continue; }
      const t = q / p;
      if (p < 0) { if (t > t1) { ok = false; break; } if (t > t0) t0 = t; } else { if (t < t0) { ok = false; break; } if (t < t1) t1 = t; }
    }
    if (!ok || t1 - t0 < 1e-6) { if (cur) { pieces.push(cur); cur = null; } continue; }
    const A = [ax + dx * t0, az + dz * t0], B = [ax + dx * t1, az + dz * t1];
    if (!cur || t0 > 0) { if (cur) pieces.push(cur); cur = [A]; }
    cur.push(B);
    if (t1 < 1) { pieces.push(cur); cur = null; }
  }
  if (cur) pieces.push(cur);
  return pieces.filter((p) => p.length >= 2);
}
const inRegion = (p) => Math.abs(p[0]) <= HALF && Math.abs(p[1]) <= HALF;
const chunkOf = (x, z) => {
  const cx = Math.floor((x + HALF) / CS), cz = Math.floor((z + HALF) / CS);
  return cx < 0 || cz < 0 || cx >= N || cz >= N ? null : `${cx}_${cz}`;
};
const chunkRect = (cx, cz) => [-HALF + cx * CS, -HALF + cz * CS, -HALF + (cx + 1) * CS, -HALF + (cz + 1) * CS];
const chunks = new Map();
const C = (key) => {
  if (!chunks.has(key)) chunks.set(key, { roads: [], areas: [], bld: [], mk: [], cw: [], tl: [], lamps: [], trees: [], sc: [], bs: [], rail: [], pil: [] });
  return chunks.get(key);
};
const flat = (pts) => pts.flatMap((p) => [r1(p[0]), r1(p[1])]);
const ruleTree = (x, z, sc) => { if (!ortho) addPoint('trees', x, z, sc); }; // guessed trees, only without aerial data
const addPoint = (list, x, z, ...rest) => { const k = chunkOf(x, z); if (k) (C(k)[list] ||= []).push(r1(x), r1(z), ...rest.map(r2)); };

// ---------- roads ----------
const DRIVE = { motorway: 1, trunk: 1, primary: 1, secondary: 1, tertiary: 1, unclassified: 1, residential: 1, living_street: 1, service: 1, motorway_link: 1, trunk_link: 1, primary_link: 1, secondary_link: 1, tertiary_link: 1 };
const PED = { pedestrian: 1, footway: 1, cycleway: 1, path: 1 };
const DEF_W = { motorway: 24, trunk: 24, primary: 22, secondary: 16, tertiary: 12, unclassified: 8, residential: 7, living_street: 6, service: 4.5, pedestrian: 4, footway: 2.2, cycleway: 2.2, path: 1.8 };
const SIDEWALK = { trunk: 4, primary: 4, secondary: 3.5, tertiary: 3, unclassified: 1.5, residential: 1.2 };
const RANK = { motorway: 6, trunk: 6, primary: 5, secondary: 4, tertiary: 3, unclassified: 2, residential: 2, living_street: 1, service: 1 };
const roadList = [];
for (const w of ways.values()) {
  const t = w.tags || {}; let hw = t.highway;
  if (!hw || t.area === 'yes' || t.tunnel === 'yes' || +t.layer < 0) continue;
  const base = hw.replace('_link', '');
  if (!DRIVE[hw] && !PED[hw]) continue;
  const pts = wayPts(w); if (pts.length < 2) continue;
  let width = parseFloat(t.width);
  if (!(width > 2)) {
    const lanes = parseInt(t.lanes);
    width = lanes > 0 && DRIVE[hw] ? lanes * 3.3 + (lanes >= 4 ? 2 : 0.6) : DEF_W[base] ?? 6;
    if (hw.endsWith('_link')) width = Math.min(width, 8);
  }
  width = Math.min(width, 48);
  const oneway = t.oneway === 'yes' || t.junction === 'roundabout';
  const sw = DRIVE[hw] && t.service !== 'parking_aisle' && hw !== 'service' ? SIDEWALK[base] ?? 0 : 0;
  roadList.push({ id: w.id, hw, base, drive: !!DRIVE[hw], width, sw, oneway, name: t.name || '', nodes: w.nodes, pts, lanes: parseInt(t.lanes) || 0, crossing: t.footway === 'crossing',
    bridge: !!DRIVE[hw] && ((t.bridge && t.bridge !== 'no') || +t.layer > 0), layer: Math.max(1, +t.layer || 1) });
}
// junctions (nodes shared by >=2 drivable ways or interior node used twice)
const nodeRoads = new Map();
for (const r of roadList) if (r.drive) for (const n of new Set(r.nodes)) { if (!nodeRoads.has(n)) nodeRoads.set(n, []); nodeRoads.get(n).push(r); }
// ---------- elevated roads: viaducts, flyovers and their ramps ----------
// OSM bridge/layer tags mark road sections above the ground. A deck's height comes from its distance along the elevated
// network to the nearest point where it meets a ground road (ramps climb at most 6.5 %), up to ~7 m (+4 m per extra
// layer). Bridges with no road passing underneath (over a river, a canal or rails) stay at ground level.
const hNode = new Map(); // OSM node -> deck height (m)
const hAt = (n) => hNode.get(n) || 0;
{
  const elev = roadList.filter((r) => r.bridge);
  const adj = new Map(), Hmax = new Map();
  const link = (a, b, L) => { (adj.get(a) || adj.set(a, []).get(a)).push([b, L]); (adj.get(b) || adj.set(b, []).get(b)).push([a, L]); };
  for (const r of elev) {
    const ns = r.nodes.filter((n) => pt(n));
    ns.forEach((n, i) => { Hmax.set(n, Math.max(Hmax.get(n) || 0, 7 + 4 * (r.layer - 1))); if (i) { const a = pt(ns[i - 1]), b = pt(n); link(ns[i - 1], n, Math.hypot(b[0] - a[0], b[1] - a[1])); } });
  }
  // connected elevated structures, and whether any ground road passes under them
  const comp = new Map(); let nc = 0;
  for (const n of Hmax.keys()) {
    if (comp.has(n)) continue;
    const st = [n]; comp.set(n, nc);
    while (st.length) { const x = st.pop(); for (const [y] of adj.get(x) || []) if (!comp.has(y)) { comp.set(y, nc); st.push(y); } }
    nc++;
  }
  const G = 50, ground = new Map();
  for (const r of roadList) if (r.drive && !r.bridge) for (let i = 0; i < r.pts.length - 1; i++) {
    const A = r.pts[i], B = r.pts[i + 1];
    for (let gx = Math.floor(Math.min(A[0], B[0]) / G); gx <= Math.floor(Math.max(A[0], B[0]) / G); gx++) for (let gz = Math.floor(Math.min(A[1], B[1]) / G); gz <= Math.floor(Math.max(A[1], B[1]) / G); gz++) { const k = gx + ',' + gz; (ground.get(k) || ground.set(k, []).get(k)).push([A, B, r.nodes[i], r.nodes[i + 1]]); }
  }
  const cross = (p, q, a, b) => { const d = (x, y, z) => (y[0] - x[0]) * (z[1] - x[1]) - (y[1] - x[1]) * (z[0] - x[0]); return d(p, q, a) * d(p, q, b) < 0 && d(a, b, p) * d(a, b, q) < 0; };
  const over = new Set();
  for (const r of elev) for (let i = 0; i < r.nodes.length - 1; i++) {
    const A = pt(r.nodes[i]), B = pt(r.nodes[i + 1]); if (!A || !B) continue;
    const c = comp.get(r.nodes[i]); if (over.has(c)) continue;
    for (let gx = Math.floor(Math.min(A[0], B[0]) / G); gx <= Math.floor(Math.max(A[0], B[0]) / G) && !over.has(c); gx++) for (let gz = Math.floor(Math.min(A[1], B[1]) / G); gz <= Math.floor(Math.max(A[1], B[1]) / G); gz++)
      if ((ground.get(gx + ',' + gz) || []).some(([a, b]) => cross(A, B, a, b))) { over.add(c); break; }
  }
  // distance from the ground along the elevated network (Dijkstra from every node shared with a ground road)
  const dist = new Map(), heap = [];
  const pushH = (d, n) => { heap.push([d, n]); let i = heap.length - 1; while (i) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; } };
  const popH = () => { const top = heap[0], last = heap.pop(); if (heap.length) { heap[0] = last; let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r; if (m === i) break; [heap[m], heap[i]] = [heap[i], heap[m]]; i = m; } } return top; };
  for (const n of Hmax.keys()) if ((nodeRoads.get(n) || []).some((r) => !r.bridge)) { dist.set(n, 0); pushH(0, n); }
  while (heap.length) { const [d, n] = popH(); if (d > dist.get(n)) continue; for (const [y, L] of adj.get(n) || []) if (!dist.has(y) || d + L < dist.get(y)) { dist.set(y, d + L); pushH(d + L, y); } }
  for (const [n, H] of Hmax) hNode.set(n, over.has(comp.get(n)) ? Math.min(H, 0.065 * (dist.has(n) ? dist.get(n) : 1e9)) : 0);
  let nElev = 0, km = 0;
  for (const r of elev) {
    const h = r.nodes.filter((n) => pt(n)).map(hAt);
    if (Math.max(...h) < 1.5) { r.bridge = false; continue; } // a low bridge: stays a ground road
    r.h = h; nElev++; for (let i = 0; i < r.pts.length - 1; i++) km += Math.hypot(r.pts[i + 1][0] - r.pts[i][0], r.pts[i + 1][1] - r.pts[i][1]) / 1000;
  }
  hNode.clear();
  for (const r of elev) if (r.h) r.nodes.filter((n) => pt(n)).forEach((n, i) => { if (r.h[i] >= 0.3) hNode.set(n, Math.max(hNode.get(n) || 0, r.h[i])); });
  console.log(`elevated roads: ${nElev} ways, ${km.toFixed(1)} km of viaduct / ramps (${over.size} structures over other roads)`);
}
/** Lowest / highest deck height of segment i of road r (0 on the ground). */
const segLo = (r, i) => (r.h ? Math.min(r.h[i], r.h[i + 1]) : 0), segHi = (r, i) => (r.h ? Math.max(r.h[i], r.h[i + 1]) : 0);
const junction = new Map(); // nodeId -> radius
for (const [n, rs] of nodeRoads) {
  if (rs.length < 2) continue;
  const rad = Math.max(...rs.map((r) => r.width / 2 + r.sw));
  junction.set(n, rad);
}
// planted medians: a one-way carriageway with an opposite one-way carriageway on its left (Taiwan drives on the right)
const SG = 30, onewayGrid = new Map();
for (const r of roadList) if (r.drive && r.oneway && !r.h) for (let i = 0; i < r.pts.length - 1; i++) {
  const A = r.pts[i], B = r.pts[i + 1], k = Math.floor((A[0] + B[0]) / 2 / SG) + ',' + Math.floor((A[1] + B[1]) / 2 / SG);
  if (!onewayGrid.has(k)) onewayGrid.set(k, []); onewayGrid.get(k).push({ r, A, B });
}
/** Gap to the opposite carriageway on the left of segment A→B of road r (null if none within 25 m). */
function leftTwin(r, A, B, minGap = 0.8) {
  const L = Math.hypot(B[0] - A[0], B[1] - A[1]); if (L < 1) return null;
  const dx = (B[0] - A[0]) / L, dz = (B[1] - A[1]) / L, lx = dz, lz = -dx; // left normal
  const m = [(A[0] + B[0]) / 2, (A[1] + B[1]) / 2];
  let best = null;
  for (let gx = -2; gx <= 2; gx++) for (let gz = -2; gz <= 2; gz++) for (const sg of onewayGrid.get((Math.floor(m[0] / SG) + gx) + ',' + (Math.floor(m[1] / SG) + gz)) || []) {
    if (sg.r === r) continue;
    const ex = sg.B[0] - sg.A[0], ez = sg.B[1] - sg.A[1], el = Math.hypot(ex, ez) || 1;
    if ((ex * dx + ez * dz) / el > -0.8) continue; // must run the opposite way
    const t = Math.max(0, Math.min(1, ((m[0] - sg.A[0]) * ex + (m[1] - sg.A[1]) * ez) / (el * el)));
    const vx = sg.A[0] + ex * t - m[0], vz = sg.A[1] + ez * t - m[1], d = Math.hypot(vx, vz);
    if ((vx * lx + vz * lz) < 0.85 * d) continue; // must be on the left
    if (!best || d < best.d) best = { d, o: sg.r };
  }
  if (!best) return null;
  const gap = best.d - r.width / 2 - best.o.width / 2;
  return gap > minGap && gap < 25 ? { gap, o: best.o } : null;
}
// Twin one-way carriageways whose estimated widths (from lane counts) overlap: OSM centrelines are where the lanes really
// are, so narrow both to leave a 1 m kerb median between them instead of overlapping asphalt with kerbs inside the road.
{
  const fit = new Map(); let nFit = 0;
  for (const r of roadList) {
    if (!r.drive || !r.oneway || r.h || (RANK[r.base] || 0) < 2) continue;
    const D = [], tw = new Map(); let segs = 0;
    for (let i = 0; i < r.pts.length - 1; i++) {
      const A = r.pts[i], B = r.pts[i + 1]; if (Math.hypot(B[0] - A[0], B[1] - A[1]) < 8) continue; segs++;
      const t = leftTwin(r, A, B, -60); if (!t || t.gap >= 0.8) continue;
      D.push(t.gap + r.width / 2 + t.o.width / 2); tw.set(t.o, (tw.get(t.o) || 0) + 1);
    }
    if (!segs || D.length < segs * 0.5) continue;
    D.sort((a, b) => a - b); const d = D[D.length >> 1], o = [...tw.entries()].sort((a, b) => b[1] - a[1])[0][0];
    fit.set(r, Math.max(4.5, Math.min(r.width, ((d - 1) * r.width) / (r.width + o.width) * 2)));
  }
  for (const [r, w] of fit) if (w < r.width - 0.05) { r.width = w; nFit++; }
  for (const [n, rs] of nodeRoads) if (rs.length >= 2) junction.set(n, Math.max(...rs.map((r) => r.width / 2 + r.sw)));
  console.log(`twin carriageways narrowed to their centreline spacing: ${nFit}`);
}
for (const r of roadList) {
  if (!r.drive || !r.oneway || r.h || (RANK[r.base] || 0) < 3) continue;
  const gaps = [], pairs = new Map(); let segs = 0;
  for (let i = 0; i < r.pts.length - 1; i++) {
    const A = r.pts[i], B = r.pts[i + 1]; if (Math.hypot(B[0] - A[0], B[1] - A[1]) < 8) continue; segs++;
    const t = leftTwin(r, A, B); if (!t) continue;
    gaps.push(t.gap); pairs.set(t.o.id, (pairs.get(t.o.id) || 0) + 1);
  }
  if (gaps.length && gaps.length >= segs * 0.5) {
    gaps.sort((a, b) => a - b); r.mg = gaps[gaps.length >> 1];
    r.pair = [...pairs.entries()].sort((a, b) => b[1] - a[1])[0][0];
  }
}
const signalNodes = [...nodes.values()].filter((n) => n.tags?.highway === 'traffic_signals').map((n) => pt(n.id));

// elevated sections become viaduct deck pieces [x1, z1, h1, x2, z2, h2, width] (<= 12 m, by midpoint chunk) and piers
// [x, z, h, ang, width]; the rest of the road stays a ground road
function pushDeck(A, ha, B, hb, w) {
  const L = Math.hypot(B[0] - A[0], B[1] - A[1]); const n = Math.max(1, Math.ceil(L / 12));
  for (let i = 0; i < n; i++) {
    const t0 = i / n, t1 = (i + 1) / n, x0 = A[0] + (B[0] - A[0]) * t0, z0 = A[1] + (B[1] - A[1]) * t0, x1 = A[0] + (B[0] - A[0]) * t1, z1 = A[1] + (B[1] - A[1]) * t1;
    const k = chunkOf((x0 + x1) / 2, (z0 + z1) / 2); if (k) (C(k).vd ||= []).push(r1(x0), r1(z0), r2(ha + (hb - ha) * t0), r1(x1), r1(z1), r2(ha + (hb - ha) * t1), r2(w));
  }
}
let nDeck = 0;
for (const r of roadList) if (r.h) {
  let acc = 12;
  for (let i = 0; i < r.pts.length - 1; i++) {
    if (segHi(r, i) < 0.3) continue;
    const A = r.pts[i], B = r.pts[i + 1], L = Math.hypot(B[0] - A[0], B[1] - A[1]); if (L < 0.01) continue;
    pushDeck(A, r.h[i], B, r.h[i + 1], r.width); nDeck++;
    for (let s = (25 - acc % 25) % 25; s < L; s += 25) { // piers every 25 m where the deck is high enough to stand on one
      const t = s / L, h = r.h[i] + (r.h[i + 1] - r.h[i]) * t; if (h < 3) continue;
      const x = A[0] + (B[0] - A[0]) * t, z = A[1] + (B[1] - A[1]) * t, k = chunkOf(x, z);
      if (k) (C(k).vp ||= []).push(r1(x), r1(z), r2(h), r2(Math.atan2(B[0] - A[0], B[1] - A[1])), r2(r.width));
    }
    acc += L;
  }
}
console.log(`viaduct deck segments: ${nDeck}`);
for (const r of roadList) {
  // ground runs only (elevated parts are drawn as viaduct decks)
  const runs = []; if (!r.h) runs.push(r.pts); else { let cur = null; for (let i = 0; i < r.pts.length - 1; i++) { if (segHi(r, i) < 0.3) { if (!cur) runs.push(cur = [r.pts[i]]); cur.push(r.pts[i + 1]); } else cur = null; } }
  for (const run of runs) for (const [cx, cz] of chunksOf(run, 1)) {
    for (const piece of clipLine(run, ...chunkRect(cx, cz))) {
      const o = { t: r.hw, w: r2(r.width), p: flat(piece) };
      if (r.sw) o.s = r.sw;
      if (r.name && !['footway', 'path', 'steps', 'cycleway', 'corridor'].includes(r.base) && !/坡道|導盲|無障礙/.test(r.name)) o.n = r.name; // footpath names (e.g. tactile paving) aren't place names
      if (r.oneway) o.o = 1;
      if (r.mg) o.mg = r2(r.mg);
      C(`${cx}_${cz}`).roads.push(o);
    }
  }
}
// junction pads (fill corners), stored as round fill [x,z,roadRadius,sidewalkRadius]
for (const [n, rad] of junction) {
  const p = pt(n); const rs = nodeRoads.get(n); if (hAt(n) > 0.3) continue; // junctions up on a viaduct have no ground pad
  const rr = Math.max(...rs.map((r) => r.width / 2));
  const k = chunkOf(p[0], p[1]); if (!k) continue;
  (C(k).jn ||= []).push(r1(p[0]), r1(p[1]), r2(rr * 0.97), r2(rad));
}

// lane markings, crosswalks, lamps, trees, scooters
const MARK_DASH = 4, MARK_GAP = 5;
function pushMark(type, ax, az, bx, bz) {
  // split long marks into <=12m pieces and assign by midpoint
  const L = Math.hypot(bx - ax, bz - az); const n = Math.max(1, Math.ceil(L / 12));
  for (let i = 0; i < n; i++) {
    const x0 = ax + ((bx - ax) * i) / n, z0 = az + ((bz - az) * i) / n, x1 = ax + ((bx - ax) * (i + 1)) / n, z1 = az + ((bz - az) * (i + 1)) / n;
    const k = chunkOf((x0 + x1) / 2, (z0 + z1) / 2); if (k) C(k).mk.push(type, r1(x0), r1(z0), r1(x1), r1(z1));
  }
}
function pushSeg(list, p, q, w) {
  const L = Math.hypot(q[0] - p[0], q[1] - p[1]); const n = Math.max(1, Math.ceil(L / 12));
  for (let i = 0; i < n; i++) {
    const a = [p[0] + ((q[0] - p[0]) * i) / n, p[1] + ((q[1] - p[1]) * i) / n], b = [p[0] + ((q[0] - p[0]) * (i + 1)) / n, p[1] + ((q[1] - p[1]) * (i + 1)) / n];
    const k = chunkOf((a[0] + b[0]) / 2, (a[1] + b[1]) / 2); if (k) (C(k)[list] ||= []).push(r1(a[0]), r1(a[1]), r1(b[0]), r1(b[1]), r2(w));
  }
}
const roadById = new Map(roadList.map((r) => [r.id, r]));
let lampCount = 0;
for (const r of roadList) {
  if (!r.drive || r.width < 6) continue;
  const R = rng(r.id);
  const lanesTotal = r.lanes || Math.max(1, Math.round(r.width / 3.4));
  for (let i = 0; i < r.nodes.length - 1; i++) {
    const A = pt(r.nodes[i]), B = pt(r.nodes[i + 1]); if (!A || !B) continue;
    if (hAt(r.nodes[i]) > 0.3 || hAt(r.nodes[i + 1]) > 0.3) continue; // on a viaduct or ramp: no kerbs, lamps or planting at ground level
    const L = Math.hypot(B[0] - A[0], B[1] - A[1]); if (L < 1) continue;
    const dx = (B[0] - A[0]) / L, dz = (B[1] - A[1]) / L, nx = -dz, nz = dx;
    const s0 = junction.has(r.nodes[i]) ? junction.get(r.nodes[i]) + 1.5 : 0;
    const s1 = L - (junction.has(r.nodes[i + 1]) ? junction.get(r.nodes[i + 1]) + 1.5 : 0);
    if (s1 - s0 < 2) continue;
    const at = (s, off) => [A[0] + dx * s + nx * off, A[1] + dz * s + nz * off];
    const solid = (type, off) => { const p = at(s0, off), q = at(s1, off); pushMark(type, p[0], p[1], q[0], q[1]); };
    const dashed = (off) => { for (let s = s0; s + MARK_DASH <= s1; s += MARK_DASH + MARK_GAP) { const p = at(s, off), q = at(s + MARK_DASH, off); pushMark(1, p[0], p[1], q[0], q[1]); } };
    if (!r.oneway) {
      if (r.width >= 13) { solid(0, 0.18); solid(0, -0.18); } else dashed(0); // yellow double / white dashed center
      const perDir = Math.max(1, Math.floor(lanesTotal / 2));
      for (let k = 1; k < perDir; k++) { const off = (k * r.width) / 2 / perDir; dashed(off); dashed(-off); }
    } else {
      for (let k = 1; k < lanesTotal; k++) dashed(-r.width / 2 + (k * r.width) / lanesTotal);
    }
    if (r.width >= 10) { solid(2, r.width / 2 - 0.3); solid(2, -r.width / 2 + 0.3); } // edge lines (white solid)
    const rank = RANK[r.base] || 0;
    if (rank >= 3) { solid(3, r.width / 2 - 0.08); solid(3, -r.width / 2 + 0.08); } // red no-parking curb lines (紅線)
    const sides = r.mg ? [1] : [1, -1]; // with a median the left side is the planted median, not a sidewalk
    // street lamps
    const lampS = [];
    if (r.sw >= 1.2) {
      for (let s = s0 + 4 + R() * 6; s < s1 - 3; s += 32) {
        lampS.push(s);
        for (const side of sides) {
          const p = at(s, side * (r.width / 2 + 0.4));
          addPoint('lamps', p[0], p[1], Math.atan2(-nx * side, -nz * side)); lampCount++;
        }
      }
    }
    const nearLamp = (s) => lampS.some((l) => Math.abs(l - s) < 2.5);
    // street trees (行道樹): dense, both sides on main roads; sparser on local streets
    if (r.sw >= 3 || (rank >= 3 && r.sw > 0)) {
      for (let s = s0 + 3 + R() * 3; s < s1 - 2; s += 7.5 + R() * 2) {
        if (nearLamp(s)) continue;
        for (const side of sides) { const p = at(s, side * (r.width / 2 + Math.min(1.0, r.sw * 0.4))); ruleTree(p[0], p[1], 0.95 + R() * 0.4); }
      }
      // continuous low hedge (綠籬) along the curb
      if (r.sw >= 3) for (const side of sides) { const p = at(s0 + 1, side * (r.width / 2 + 1.0)), q = at(s1 - 1, side * (r.width / 2 + 1.0)); pushSeg('hg', p, q, 1.3); }
    } else if (r.sw > 0) {
      for (let s = s0 + 4 + R() * 6; s < s1 - 3; s += 10 + R() * 8) {
        if (R() < 0.35 || nearLamp(s)) continue;
        const side = R() < 0.5 ? 1 : -1, p = at(s, side * (r.width / 2 + 0.6)); ruleTree(p[0], p[1], 0.7 + R() * 0.35);
      }
    }
    // planted median: hedge + trees along its centre (emitted once per carriageway pair)
    const twin = r.mg && (r.id < r.pair || !roadById.get(r.pair)?.mg) ? leftTwin(r, A, B) : null; // only where the other carriageway runs alongside
    if (twin) {
      // dense planting like 七期's medians: edge hedges, shrub clumps filling the bed, staggered tree rows
      const mg = Math.min(twin.gap, r.mg * 1.5), off = -(r.width / 2 + mg / 2);
      if (mg < 1.2) { /* kerb-only median */ }
      else if (mg < 4) { const p = at(s0 + 1, off), q = at(s1 - 1, off); pushSeg('hg', p, q, mg - 0.4); }
      else for (const e of [-1, 1]) { const o = off + e * (mg / 2 - 0.8), p = at(s0 + 1, o), q = at(s1 - 1, o); pushSeg('hg', p, q, 1.1); }
      if (mg >= 3) for (let s = s0 + 0.5; s < s1 - 0.5; s += 1.2 + R() * 1.0) { // shrub clumps (灌木叢)
        for (let k = 0; k < (mg >= 7 ? 3 : 1); k++) { const p = at(s + R() * 0.8, off + (R() - 0.5) * Math.max(0, mg - 2.8)); addPoint('bu', p[0], p[1], 0.75 + R() * 0.9); }
      }
      if (mg >= 2) {
        const rows = mg >= 7 ? [-mg / 4, mg / 4] : [0];
        rows.forEach((ro, k) => { for (let s = s0 + 3 + R() * 3 + k * 3.2; s < s1 - 2; s += 6 + R() * 2.5) { const p = at(s, off + ro); ruleTree(p[0], p[1], 0.95 + R() * 0.45); } });
      }
    }
    // kerbside parking on local streets: parked cars or clusters of scooters (機車)
    if ((r.base === 'residential' || r.base === 'tertiary' || r.base === 'unclassified') && !r.oneway && L > 12) {
      for (const side of [1, -1]) {
        for (let s = s0 + 3 + R() * 6; s < s1 - 5;) {
          const roll = R();
          if (roll < 0.35) { s += 6 + R() * 10; continue; }
          if (roll < 0.75) { // parked car, parallel to the kerb
            const p = at(s + 2.3, side * (r.width / 2 - 1.1));
            addPoint('pc', p[0], p[1], Math.atan2(dx * side, dz * side), Math.floor(R() * 8)); s += 5.6 + R() * 1.5;
          } else {
            const n = 2 + Math.floor(R() * 6);
            for (let k = 0; k < n && s + k * 0.9 < s1 - 2; k++) { const p = at(s + k * 0.9, side * (r.width / 2 - 0.9)); addPoint('sc', p[0], p[1], Math.atan2(nx, nz) + (R() - 0.5) * 0.3, Math.floor(R() * 5)); }
            s += n * 0.9 + 1;
          }
        }
      }
    }
  }
}
// crosswalks + traffic lights at junctions of significant roads
const ang = (dx, dz) => Math.atan2(dx, dz);
let tlCount = 0;
for (const [n, rad] of junction) {
  const rs = nodeRoads.get(n); const J = pt(n);
  if (Math.max(...rs.map((r) => RANK[r.base] || 0)) < 3 || hAt(n) > 0.3) continue;
  for (const r of rs) {
    if (r.width < 6 || r.h) continue; // no zebra across a ramp
    const idx = r.nodes.indexOf(n);
    for (const nb of [idx - 1, idx + 1]) {
      if (nb < 0 || nb >= r.nodes.length) continue;
      const Q = pt(r.nodes[nb]); if (!Q) continue;
      const L = Math.hypot(Q[0] - J[0], Q[1] - J[1]); if (L < rad + 6) continue;
      const dx = (Q[0] - J[0]) / L, dz = (Q[1] - J[1]) / L;
      const d = rad - 1.5; // crosswalk center, just before the junction box
      addPoint('cw', J[0] + dx * d, J[1] + dz * d, ang(dx, dz), r.width, 3.5);
    }
  }
}
// explicit OSM crossings away from junctions
for (const nd of nodes.values()) {
  if (nd.tags?.highway !== 'crossing') continue;
  const rs = nodeRoads.get(nd.id); if (!rs || junction.has(nd.id)) continue;
  const r = rs[0]; const i = r.nodes.indexOf(nd.id); const a = pt(r.nodes[Math.max(0, i - 1)]), b = pt(r.nodes[Math.min(r.nodes.length - 1, i + 1)]);
  const p = pt(nd.id); if (r.width < 5 || r.h) continue;
  addPoint('cw', p[0], p[1], ang(b[0] - a[0], b[1] - a[1]), r.width, 3.5);
}
for (const nd of nodes.values()) {
  const t = nd.tags || {}; const p = pt(nd.id);
  if (t.highway === 'street_lamp') addPoint('lamps', p[0], p[1], 0);
  if (t.natural === 'tree') ruleTree(p[0], p[1], 1);
  if (t.highway === 'bus_stop') addPoint('bs', p[0], p[1], 0);
}

// ---------- areas ----------
function areaType(t) {
  if (t.leisure === 'park' || t.leisure === 'garden' || ['grass', 'village_green', 'recreation_ground', 'meadow'].includes(t.landuse) || t.natural === 'grassland') return 'park';
  if (t.natural === 'water' || t.waterway === 'riverbank' || t.landuse === 'basin') return 'water';
  if (t.leisure === 'pitch') return 'pitch';
  if (t.leisure === 'track') return 'track';
  if (t.amenity === 'parking' && t.parking !== 'underground') return 'parking';
  if (t.highway === 'pedestrian' && t.area === 'yes') return 'plaza';
  if (t.amenity === 'school' || t.amenity === 'university') return 'school';
  return null;
}
const AREA_ORDER = { school: 0, dirt: 1, parking: 2, plaza: 3, park: 4, pitch: 5, track: 6, water: 7 };
const areaPolys = [];
const addArea = (type, ring, id) => {
  const r = cleanRing(ring); if (!r) return;
  areaPolys.push({ type, ring: r, id });
};
for (const w of ways.values()) {
  const t = w.tags || {}; const type = areaType(t);
  if (!type || w.nodes[0] !== w.nodes.at(-1)) continue;
  addArea(type, wayPts(w), w.id);
}
for (const r of rels.values()) {
  const t = r.tags || {}; if (t.type !== 'multipolygon') continue;
  const type = areaType(t); if (!type) continue;
  for (const ring of assembleRings(r.members.filter((m) => m.type === 'way' && m.role !== 'inner').map((m) => ways.get(m.ref)).filter(Boolean))) addArea(type, ring, r.id);
}
areaPolys.sort((a, b) => AREA_ORDER[a.type] - AREA_ORDER[b.type]);
for (const a of areaPolys) {
  for (const [cx, cz] of chunksOf(a.ring, 1)) {
    const c = clipPoly(a.ring, ...chunkRect(cx, cz));
    if (c && Math.abs(area(c)) > 2) C(`${cx}_${cz}`).areas.push({ t: a.type, p: flat(c) });
  }
}
// park trees
for (const a of areaPolys) {
  if (a.type !== 'park') continue;
  const R = rng(a.id); const A = Math.abs(area(a.ring)); const n = Math.min(200, Math.floor(A / 140));
  const xs = a.ring.map((p) => p[0]), zs = a.ring.map((p) => p[1]);
  const [mx, Mx, mz, Mz] = [Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs)];
  for (let i = 0, tries = 0; i < n && tries < n * 5; tries++) {
    const p = [mx + R() * (Mx - mx), mz + R() * (Mz - mz)];
    if (pip(p, a.ring)) { ruleTree(p[0], p[1], 0.8 + R() * 0.7); i++; }
  }
}
// tree rows
for (const w of ways.values()) {
  if (w.tags?.natural !== 'tree_row') continue;
  const pts = wayPts(w);
  for (let i = 0; i < pts.length - 1; i++) {
    const [A, B] = [pts[i], pts[i + 1]]; const L = Math.hypot(B[0] - A[0], B[1] - A[1]);
    for (let s = 0; s < L; s += 8) ruleTree(A[0] + ((B[0] - A[0]) * s) / L, A[1] + ((B[1] - A[1]) * s) / L, 0.9);
  }
}
// rivers (open channels only; culverts skipped)
for (const w of ways.values()) {
  const t = w.tags || {};
  if (!['river', 'stream', 'canal'].includes(t.waterway) || t.tunnel || +t.layer < 0) continue;
  const width = parseFloat(t.width) || (t.waterway === 'river' ? 10 : 4);
  const wp = wayPts(w); if (wp.length < 2) continue;
  for (const [cx, cz] of chunksOf(wp, 1))
    for (const piece of clipLine(wp, ...chunkRect(cx, cz))) C(`${cx}_${cz}`).roads.push({ t: 'river', w: width, p: flat(piece), n: t.name || undefined });
}
const railLines = [];
// elevated rail (Taichung MRT Green Line viaduct)
for (const w of ways.values()) {
  const t = w.tags || {};
  if (!t.railway || !['yes', 'viaduct'].includes(t.bridge) || !['subway', 'light_rail', 'rail'].includes(t.railway)) continue;
  const pts = wayPts(w); if (pts.length < 2) continue;
  railLines.push(pts);
  for (const [cx, cz] of chunksOf(pts, 1))
    for (const piece of clipLine(pts, ...chunkRect(cx, cz))) C(`${cx}_${cz}`).rail.push({ w: 9.6, p: flat(piece) });
  let acc = 0;
  for (let i = 0; i < pts.length - 1; i++) {
    const [A, B] = [pts[i], pts[i + 1]]; const L = Math.hypot(B[0] - A[0], B[1] - A[1]);
    for (let s = 32 - acc; s < L; s += 32) addPoint('pil', A[0] + ((B[0] - A[0]) * s) / L, A[1] + ((B[1] - A[1]) * s) / L, ang(B[0] - A[0], B[1] - A[1]));
    acc = (acc + L) % 32;
  }
}

// ---------- buildings ----------
const skipOutline = new Set();
for (const r of rels.values()) if (r.tags?.type === 'building') for (const m of r.members) if (m.role === 'outline') skipOutline.add(m.ref);
const blds = [];
function levelsH(t) {
  const h = parseFloat(t.height); if (h > 0) return h;
  const lv = parseFloat(t['building:levels']); if (lv > 0) return lv * 3.3 + 0.8;
  return 0;
}
function addBuilding(ring, t, id) {
  const r = cleanRing(ring); if (!r) return;
  const A = area(r); if (A < 8) return;
  const kind = t.building || (t['building:part'] ? 'part' : 'yes');
  if (['construction', 'roof', 'bridge', 'no'].includes(kind) || +t.layer < 0 || t.location === 'underground') return;
  const R = rng(id);
  let h = levelsH(t);
  if (!h) {
    const pick = (a, b) => (a + Math.floor(R() * (b - a + 1))) * 3.3 + 0.8;
    if (kind === 'house' || kind === 'detached' || kind === 'terrace') h = pick(3, 4);
    else if (kind === 'apartments' || kind === 'residential') h = A < 200 ? pick(4, 6) : A < 700 ? pick(7, 14) : pick(12, 26);
    else if (['commercial', 'retail', 'supermarket'].includes(kind)) h = A > 3000 ? pick(5, 9) : pick(3, 12);
    else if (kind === 'school') h = pick(3, 5);
    else if (kind === 'government' || kind === 'public' || kind === 'office') h = pick(6, 14);
    else if (kind === 'hotel') h = pick(12, 22);
    else if (kind === 'outbuilding' || kind === 'shed' || kind === 'kiosk') h = pick(1, 1);
    else if (kind === 'temple') h = pick(1, 2);
    else if (kind === 'train_station') h = 6;
    else h = A < 150 ? pick(3, 4) : A < 500 ? pick(4, 8) : pick(6, 15);
  }
  let mh = parseFloat(t.min_height) || (parseFloat(t['building:min_level']) || 0) * 3.3;
  if (kind === 'train_station' && !mh) { mh = 9; h = Math.max(h, 17); } // elevated MRT station over the road
  if (h <= mh + 1) h = mh + 3.3;
  blds.push({ id, ring: r, A, kind, h, mh, name: t.name || '', lv: parseFloat(t['building:levels']) || 0, part: !!t['building:part'] });
}
for (const w of ways.values()) {
  const t = w.tags || {};
  if (!(t.building || t['building:part']) || skipOutline.has(w.id) || w.nodes[0] !== w.nodes.at(-1)) continue;
  addBuilding(wayPts(w), t, w.id);
}
for (const r of rels.values()) {
  const t = r.tags || {}; if (t.type !== 'multipolygon' || !t.building) continue;
  for (const ring of assembleRings(r.members.filter((m) => m.type === 'way' && m.role === 'outer').map((m) => ways.get(m.ref)).filter(Boolean))) addBuilding(ring, t, r.id);
}
// drop outlines that contain building:parts (parts already describe them)
const parts = blds.filter((b) => b.part);
const partIdx = gridIndex(parts, (p) => [centroid(p.ring)]); // parts indexed by centroid
const osmBlds = blds.filter((b) => {
  if (b.part) return true;
  const [a, bb, c, d] = bboxOf(b.ring), cand = new Set();
  for (let x = a; x <= c + 50; x += 50) for (let z = bb; z <= d + 50; z += 50) for (const p of partIdx.near([Math.min(x, c), Math.min(z, d)])) cand.add(p);
  for (const p of cand) if (pip(centroid(p.ring), b.ring)) return false;
  return true;
});

// ---------- official footprints + floor counts (臺中市政府 114年建物成果資料), preferred over OSM ----------
const GOV_FILE = `data/sources/${REGION.id}_gov_buildings.json.gz`;
const gov = existsSync(GOV_FILE) ? JSON.parse(gunzipSync(readFileSync(GOV_FILE)).toString('utf8')) : null;
let realBlds = osmBlds;
if (gov) {
  const INHERIT = new Set(['temple', 'shrine', 'school', 'government', 'public', 'office', 'hotel', 'commercial', 'retail', 'supermarket', 'hospital', 'university', 'college']);
  const elevated = osmBlds.filter((o) => o.mh > 0);
  const osmIdx = gridIndex(osmBlds.filter((o) => !o.mh), (o) => o.ring);
  const govBlds = [];
  for (const [floors, , structure, gid, ...xy] of gov.features) {
    const pts = []; for (let i = 0; i < xy.length; i += 2) { const [la, lo] = twd97ToWgs84(xy[i], xy[i + 1]); pts.push(project(la, lo)); }
    const r = cleanRing(pts); if (!r) continue;
    const A = area(r); if (A < 6) continue;
    const c = centroid(r);
    if (elevated.some((o) => pip(c, o.ring))) continue; // MRT station deck sits above the road
    const fl = Math.max(1, floors);
    const b = { id: 3e9 + gid, ring: r, A, kind: structure === 2 || structure === 5 ? 'shed' : 'yes', h: fl * 3.2 + (fl > 1 ? 0.8 : 0.6), mh: 0, name: '', lv: fl, gov: 1, rc: roofColor.get(gid) };
    const o = osmIdx.near(c).find((ob) => pip(c, ob.ring));
    if (o) { if (INHERIT.has(o.kind)) b.kind = o.kind; b.name = o.name; }
    govBlds.push(b);
  }
  // keep OSM buildings the official map doesn't have (elevated structures, very new buildings)
  const govIdx = gridIndex(govBlds, (g) => g.ring);
  const keep = osmBlds.filter((o) => {
    if (o.mh > 0) return true;
    const oc = centroid(o.ring), [a, b, c, d] = bboxOf(o.ring), cand = new Set();
    for (let x = a; x <= c + 50; x += 50) for (let z = b; z <= d + 50; z += 50) for (const g of govIdx.near([Math.min(x, c), Math.min(z, d)])) cand.add(g);
    for (const g of cand) if (pip(centroid(g.ring), o.ring) || pip(oc, g.ring)) return false;
    return true;
  });
  realBlds = govBlds.concat(keep);
  console.log(`official buildings: ${govBlds.length}, OSM-only kept: ${keep.length}, OSM replaced: ${osmBlds.length - keep.length}`);
}

// ---------- hand-modelled landmarks (src/world/landmarks.ts) on their real OSM outlines ----------
// replace: the outline becomes one building with the given height and a custom model;
// tag: the official footprints inside the outline keep their shape/height and get the landmark's style.
const LANDMARKS = [
  { w: 222636759, lm: 'opera', mode: 'replace', h: 32 }, // 臺中國家歌劇院
  { w: 222413435, lm: 'cityhall', mode: 'replace', h: 46 }, // 臺中市政府臺灣大道市政大樓
  { w: 222636758, lm: 'council', mode: 'replace', h: 50 }, // 臺中市議會
  { w: 254001334, lm: 'tent', mode: 'replace', h: 14 }, // 圓滿戶外劇場
  { w: 148849083, lm: 'shinkong', mode: 'replace', h: 50 }, // 新光三越
  { w: 224955652, lm: 'topcity', mode: 'replace', h: 50 }, // 大遠百
  { w: 150999799, lm: 'tiger', mode: 'replace', h: 27 }, // 老虎城
  { w: 456488572, lm: 'lin', mode: 'replace', h: 78 }, // 林酒店
  { w: 853807906, lm: 'baohui', mode: 'replace', h: 142 }, // 寶輝秋紅谷 (41F, newer than the official map)
  { w: 954141801, lm: 'intercon', mode: 'replace', h: 120 }, // 台中勤美洲際酒店 (newer than the official map)
  { w: 238733789, lm: 'cmp', mode: 'tag' }, // 勤美誠品綠園道 (green wall)
  { w: 238906708, lm: 'sogo', mode: 'tag' }, // 廣三SOGO
  { w: 343612907, lm: 'splendor', mode: 'tag' }, // 台中金典酒店
  { w: 238907080, lm: 'evergreen', mode: 'tag' }, // 長榮桂冠酒店
  { w: 340942557, lm: 'temple', mode: 'tag' }, // 萬和宮
  { w: 240137720, lm: 'ntmofa', mode: 'tag' }, // 國立臺灣美術館
  { w: 240137755, lm: 'dadun', mode: 'tag' }, // 大墩文化中心
  { w: 219414222, lm: 'nmns', mode: 'tag', maxH: 45 }, // 國立自然科學博物館 (park outline)
  { w: 219476253, lm: 'greenhouse', mode: 'tag' }, // 科博館熱帶雨林溫室
  { w: 281241347, lm: 'ikea', mode: 'tag', minH: 6 }, // IKEA
  { w: 294790917, lm: 'carrefour', mode: 'tag' }, // 家樂福
  // 捷運綠線 elevated stations
  ...[445361570, 862766886, 223060696, 431599603, 862750722, 445362327, 862752390, 862754016, 870627030, 862747116, 862747117, 445365484, 445364426, 862755667].map((w) => ({ w, lm: 'mrt', mode: 'tag' })),
  // 中區 / 北區 (downtown)
  { w: 223056023, lm: 'oldstation', mode: 'replace', h: 7.2 }, // 臺中驛 (1917 station building)
  { w: 442234244, lm: 'station', mode: 'tag' }, // 臺中車站 (2016 elevated station)
  { w: 1240137344, lm: 'prefecture', mode: 'tag' }, // 臺中州廳
  ...[1240344546, 1240344547, 1240347186, 1240365916, 1240365918, 1240365919, 1240365920, 1240365922, 1240365923, 1240365926].map((w) => ({ w, lm: 'prefectureAnnex', mode: 'tag' })),
  { w: 569913342, lm: 'cityoffice', mode: 'tag' }, // 臺中市役所
  { w: 322820685, lm: 'pavilion', mode: 'replace', h: 4 }, // 台中公園 湖心亭
  { w: 271452260, lm: 'market', mode: 'tag' }, // 第二市場
  { w: 325214326, lm: 'bank', mode: 'tag' }, // 臺灣銀行 臺中分行
  { w: 1097358500, lm: 'church', mode: 'tag' }, // 柳原教會
  ...[1320731712, 1320735258, 1320735259, 1320735260, 1320735261, 1320735262, 1320735263, 1320735264].map((w) => ({ w, lm: 'warehouse', mode: 'tag' })),
  { w: 753462308, lm: 'dojo', mode: 'tag' }, // 臺中刑務所演武場
  { w: 1240674784, lm: 'dojo', mode: 'tag' }, // 臺中刑務所典獄官舍
  { w: 820348064, lm: 'broadcast', mode: 'tag' }, // 臺中放送局
  ...[223053792, 223053791, 223053794].map((w) => ({ w, lm: 'chungyo', mode: 'tag' })), // 中友百貨 A/B/C
  { r: 11523334, lm: 'taroko', mode: 'tag' }, // 大魯閣新時代
  { w: 240137757, lm: 'nlpi', mode: 'tag' }, // 國立公共資訊圖書館
  { w: 325022102, lm: 'zhongshan', mode: 'tag' }, // 中山堂
  { w: 485125572, lm: 'greenlib', mode: 'tag' }, // 臺中綠美圖
];
{
  let nRep = 0, nTag = 0, found = 0;
  const named = new Set();
  for (const L of LANDMARKS) {
    let w = L.w ? ways.get(L.w) : rels.get(L.r), pts = null;
    if (!w) { console.log('  landmark outline not found:', L.w ? `way ${L.w}` : `relation ${L.r}`, L.lm); continue; }
    if (L.r) { const outer = assembleRings(w.members.filter((m) => m.type === 'way' && m.role === 'outer').map((m) => ways.get(m.ref)).filter(Boolean)); pts = outer.sort((p, q) => Math.abs(area(q)) - Math.abs(area(p)))[0]; }
    else pts = wayPts(w);
    const ring = pts && cleanRing(pts); if (!ring) { console.log('  landmark outline unusable:', L.w || L.r, L.lm); continue; }
    found++;
    const name = w.tags?.name || '';
    const [a, b, c, d] = bboxOf(ring);
    const inside = (o) => { const p = centroid(o.ring); return p[0] >= a && p[0] <= c && p[1] >= b && p[1] <= d && pip(p, ring); };
    if (L.mode === 'replace') {
      const before = realBlds.length;
      realBlds = realBlds.filter((o) => !inside(o));
      nRep += before - realBlds.length;
      realBlds.push({ id: L.w, ring, A: area(ring), kind: w.tags.building || 'yes', h: L.h, mh: 0, name, lv: 0, lm: L.lm });
    } else {
      const hit = realBlds.filter((o) => inside(o) && (!L.minH || o.h >= L.minH) && (!L.maxH || o.h <= L.maxH) && (L.lm === 'mrt' || !o.lm || o.lm === 'nmns'));
      if (!hit.length) { // the official map has nothing inside this outline (new or elevated building): use the outline itself
        const lv = parseFloat(w.tags?.['building:levels']) || 2;
        realBlds.push({ id: L.w || L.r, ring, A: area(ring), kind: w.tags?.building || 'yes', h: lv * 3.2 + 0.8, mh: 0, name, lv, lm: L.lm }); nRep++; continue;
      }
      for (const o of hit) o.lm = L.lm;
      nTag += hit.length;
      if (L.lm === 'market') { // 第二市場: the 六角樓 stands at the middle of the block, the other parts are plain market stalls
        const m = centroid(ring), hub = hit.reduce((p, q) => (Math.hypot(...centroid(q.ring).map((v, k) => v - m[k])) < Math.hypot(...centroid(p.ring).map((v, k) => v - m[k])) ? q : p));
        for (const o of hit) if (o !== hub) o.lm = 'marketStall';
      }
      // the largest part carries the name sign
      const big = hit.sort((p, q) => q.A - p.A)[0];
      if (big && name && !named.has(name) && L.lm !== 'nmns') { big.name = name; named.add(name); }
      if (L.lm === 'nmns' && big) big.name = '國立自然科學博物館';
    }
  }
  console.log(`landmarks: ${found}/${LANDMARKS.length} outlines, ${nRep} footprints replaced, ${nTag} tagged`);
}

// ---------- occupancy raster (1 m) for inferring missing buildings ----------
const G = 2 * HALF + 40, OFF = HALF + 20;
const occ = new Uint8Array(gov ? 1 : G * G);
const cell = (x, z) => { const i = Math.floor(x + OFF), j = Math.floor(z + OFF); return i < 0 || j < 0 || i >= G || j >= G ? -1 : j * G + i; };
function rasterPoly(ring, val, pad = 0) {
  const xs = ring.map((p) => p[0]), zs = ring.map((p) => p[1]);
  for (let z = Math.floor(Math.min(...zs) - pad); z <= Math.max(...zs) + pad; z++)
    for (let x = Math.floor(Math.min(...xs) - pad); x <= Math.max(...xs) + pad; x++) {
      const c = cell(x + 0.5, z + 0.5); if (c < 0) continue;
      if (pip([x + 0.5, z + 0.5], ring) || (pad && ring.some((p) => Math.hypot(p[0] - x, p[1] - z) < pad))) occ[c] = val;
    }
}
function rasterLine(pts, half) {
  for (let i = 0; i < pts.length - 1; i++) {
    const [A, B] = [pts[i], pts[i + 1]]; const L = Math.hypot(B[0] - A[0], B[1] - A[1]);
    for (let s = 0; s <= L; s += 0.5) {
      const x = A[0] + ((B[0] - A[0]) * s) / L, z = A[1] + ((B[1] - A[1]) * s) / L;
      for (let dz = -half; dz <= half; dz++) for (let dx = -half; dx <= half; dx++) {
        if (dx * dx + dz * dz > half * half) continue;
        const c = cell(x + dx, z + dz); if (c >= 0) occ[c] = 1;
      }
    }
  }
}
if (!gov) { // occupancy is only needed to infer missing buildings
  for (const b of realBlds) rasterPoly(b.ring, 1, 1.5);
  for (const r of roadList) rasterLine(r.pts, Math.ceil(r.width / 2 + r.sw + (r.drive ? 0.5 : 0)));
  for (const a of areaPolys) rasterPoly(a.ring, 1);
  for (const w of ways.values()) { const t = w.tags || {}; if (t.landuse === 'construction' || t.landuse === 'brownfield' || t.amenity === 'parking_space') if (w.nodes[0] === w.nodes.at(-1)) rasterPoly(wayPts(w), 1); }
  for (const w of ways.values()) if (w.tags?.waterway) rasterLine(wayPts(w), 3);
}
const free = (x, z) => { const c = cell(x, z); return c >= 0 && !occ[c]; };
function rectFree(o, u, v, w, d) { // o origin, u along (unit), v inward (unit)
  for (let a = 0.4; a < w - 0.3; a += 0.9) for (let b = 0.4; b < d - 0.3; b += 0.9) {
    const x = o[0] + u[0] * a + v[0] * b, z = o[1] + u[1] * a + v[1] * b;
    if (!free(x, z) || !inRegion([x, z])) return false;
  }
  return true;
}
function rectMark(o, u, v, w, d) {
  for (let a = 0; a < w; a += 0.5) for (let b = 0; b < d; b += 0.5) { const c = cell(o[0] + u[0] * a + v[0] * b, o[1] + u[1] * a + v[1] * b); if (c >= 0) occ[c] = 1; }
}
let genId = 1; const genBlds = [];
const landuse = [];
for (const w of ways.values()) { const t = w.tags || {}; if (['residential', 'commercial', 'retail'].includes(t.landuse) && w.nodes[0] === w.nodes.at(-1)) { const r = cleanRing(wayPts(w)); if (r) landuse.push({ r, t: t.landuse, id: w.id }); } }
for (const rel of rels.values()) { const t = rel.tags || {}; if (t.type === 'multipolygon' && ['residential', 'commercial'].includes(t.landuse)) for (const ring of assembleRings(rel.members.filter((m) => m.type === 'way' && m.role === 'outer').map((m) => ways.get(m.ref)).filter(Boolean))) { const r = cleanRing(ring); if (r) landuse.push({ r, t: t.landuse, id: rel.id }); } }
for (const lu of gov ? [] : landuse) {
  const R = rng(lu.id); const ring = lu.r;
  // 1) rows of townhouses (透天厝) facing the block edges
  for (let i = 0; i < ring.length; i++) {
    const A = ring[i], B = ring[(i + 1) % ring.length];
    const L = Math.hypot(B[0] - A[0], B[1] - A[1]); if (L < 8) continue;
    const u = [(B[0] - A[0]) / L, (B[1] - A[1]) / L], v = [-u[1], u[0]]; // inward for CCW-positive ring
    let s = 1, floors = 0, rowLeft = 0;
    while (s < L - 4) {
      const w = 4 + R() * 2, d = 12 + R() * 5;
      if (rowLeft <= 0) { floors = 3 + Math.floor(R() * 3); rowLeft = 3 + Math.floor(R() * 5); if (R() < 0.15) floors += 2; }
      let placed = false;
      for (const sb of [0, 1, 2, 3, 4, 6, 8, 10, 12]) {
        const o = [A[0] + u[0] * s + v[0] * sb, A[1] + u[1] * s + v[1] * sb];
        if (s + w > L - 1) break;
        if (rectFree(o, u, v, w, d) && pip([o[0] + u[0] * w / 2 + v[0] * d / 2, o[1] + u[1] * w / 2 + v[1] * d / 2], ring)) {
          rectMark(o, u, v, w, d);
          // corners: front-left, front-right, back-right, back-left → make CCW below
          const q = [o, [o[0] + u[0] * w, o[1] + u[1] * w], [o[0] + u[0] * w + v[0] * d, o[1] + u[1] * w + v[1] * d], [o[0] + v[0] * d, o[1] + v[1] * d]];
          genBlds.push({ id: -(genId++), ring: area(q) < 0 ? q.reverse() : q, A: w * d, kind: 'house', h: floors * 3.3 + 0.8, mh: 0, name: '', lv: floors, gen: 1, front: area(q) < 0 ? 2 : 0 });
          placed = true; break;
        }
      }
      s += placed ? w : 2; rowLeft--;
    }
  }
  // 2) apartment blocks in the interior (公寓/大樓)
  const xs = ring.map((p) => p[0]), zs = ring.map((p) => p[1]);
  for (let z = Math.min(...zs) + 6; z < Math.max(...zs) - 6; z += 26) for (let x = Math.min(...xs) + 6; x < Math.max(...xs) - 6; x += 30) {
    const w = 16 + R() * 10, d = 14 + R() * 8;
    const o = [x, z], u = [1, 0], v = [0, 1];
    if (!pip([x + w / 2, z + d / 2], ring) || !rectFree([x - 3, z - 3], u, v, w + 6, d + 6)) continue;
    rectMark(o, u, v, w, d);
    const fl = R() < 0.6 ? 5 + Math.floor(R() * 4) : 10 + Math.floor(R() * 12);
    genBlds.push({ id: -(genId++), ring: [[x, z], [x + w, z], [x + w, z + d], [x, z + d]], A: w * d, kind: 'apartments', h: fl * 3.3 + 0.8, mh: 0, name: '', lv: fl, gen: 1 });
  }
}
for (const b of genBlds) if (area(b.ring) < 0) b.ring.reverse();

// front edge = edge closest to a drivable road
const segGrid = new Map(); const GS = 40;
for (const r of roadList) if (r.drive) for (let i = 0; i < r.pts.length - 1; i++) {
  if (segLo(r, i) > 2.5) continue; // high viaduct: trees and buildings may stand underneath
  const [A, B] = [r.pts[i], r.pts[i + 1]];
  for (let gx = Math.floor(Math.min(A[0], B[0]) / GS) - 1; gx <= Math.floor(Math.max(A[0], B[0]) / GS) + 1; gx++)
    for (let gz = Math.floor(Math.min(A[1], B[1]) / GS) - 1; gz <= Math.floor(Math.max(A[1], B[1]) / GS) + 1; gz++) {
      const k = gx + ',' + gz; if (!segGrid.has(k)) segGrid.set(k, []); segGrid.get(k).push([A, B, r.width / 2]);
    }
}
function roadDist(p) {
  let best = 1e9;
  for (const [A, B, hw] of segGrid.get(Math.floor(p[0] / GS) + ',' + Math.floor(p[1] / GS)) || []) {
    const dx = B[0] - A[0], dz = B[1] - A[1]; const l2 = dx * dx + dz * dz || 1;
    const t = Math.max(0, Math.min(1, ((p[0] - A[0]) * dx + (p[1] - A[1]) * dz) / l2));
    best = Math.min(best, Math.hypot(p[0] - A[0] - dx * t, p[1] - A[1] - dz * t) - hw);
  }
  return best;
}
// POI names -> signboards on real buildings
const pois = [];
for (const nd of nodes.values()) {
  const t = nd.tags || {};
  if (t.name && (t.shop || ['restaurant', 'cafe', 'fast_food', 'bank', 'pharmacy', 'dentist', 'doctors', 'clinic', 'bar', 'ice_cream'].includes(t.amenity))) pois.push({ p: pt(nd.id), name: t.name });
}
const poiIdx = gridIndex(pois, (q) => [q.p], 80);
const allBlds = realBlds.concat(genBlds);
for (const b of allBlds) {
  const c = centroid(b.ring); if (!inRegion(c)) continue;
  const k = chunkOf(c[0], c[1]); if (!k) continue;
  let fe = b.front ?? 0;
  if (b.front === undefined) {
    let best = 1e9;
    for (let i = 0; i < b.ring.length; i++) {
      const A = b.ring[i], B = b.ring[(i + 1) % b.ring.length];
      if (Math.hypot(B[0] - A[0], B[1] - A[1]) < 3) continue;
      const d = roadDist([(A[0] + B[0]) / 2, (A[1] + B[1]) / 2]); if (d < best) { best = d; fe = i; }
    }
  }
  const o = { id: b.id, h: r1(b.h), p: flat(b.ring), k: b.kind, fe };
  if (b.mh) o.mh = r1(b.mh);
  if (b.name) o.n = b.name;
  if (b.gen) o.g = 1;
  if (b.gov) o.v = 1;
  if (b.rc !== undefined) o.rc = b.rc;
  if (b.lm) o.lm = b.lm;
  const signs = b.gen ? [] : poiIdx.around(c).filter((q) => pip(q.p, b.ring) || Math.hypot(q.p[0] - c[0], q.p[1] - c[1]) < Math.sqrt(b.A) / 2 + 6).map((q) => q.name).slice(0, 3);
  if (signs.length) o.s = signs;
  C(k).bld.push(o);
}

// ---------- real trees from the orthophoto: off the viaduct, trunks pushed out of carriageways ----------
if (ortho) {
  const segDist = (p, A, B) => { const dx = B[0] - A[0], dz = B[1] - A[1], l2 = dx * dx + dz * dz || 1, t = Math.max(0, Math.min(1, ((p[0] - A[0]) * dx + (p[1] - A[1]) * dz) / l2)); const q = [A[0] + dx * t, A[1] + dz * t]; return [Math.hypot(p[0] - q[0], p[1] - q[1]), q]; };
  let moved = 0, dropped = 0, kept = 0;
  const T = ortho.trees.slice();
  // surveyed street trees: snap the nearest photo-detected tree to the surveyed trunk, or add the tree if the photo missed it
  if (survey) {
    const G = 7, grid = new Map();
    for (let i = 0; i < T.length; i += 3) { const k = Math.floor(T[i] / G) + ',' + Math.floor(T[i + 1] / G); (grid.get(k) || grid.set(k, []).get(k)).push(i); }
    const claimed = new Set(); let snapped = 0, added = 0;
    for (const s of survey) {
      let best = -1, bd = 6.5;
      const gx = Math.floor(s.x / G), gz = Math.floor(s.z / G);
      for (let u = -1; u <= 1; u++) for (let v = -1; v <= 1; v++) for (const i of grid.get(gx + u + ',' + (gz + v)) || []) { const d = Math.hypot(T[i] - s.x, T[i + 1] - s.z); if (d < bd && !claimed.has(i)) { bd = d; best = i; } }
      if (best >= 0) { claimed.add(best); T[best] = s.x; T[best + 1] = s.z; snapped++; } else { T.push(s.x, s.z, 1); added++; }
      surveyAt.set(r1(s.x) + ',' + r1(s.z), s);
    }
    console.log(`surveyed street trees: ${survey.length} (${snapped} matched a photo-detected crown, ${added} added)`);
  }
  for (let i = 0; i < T.length; i += 3) {
    let p = [T[i], T[i + 1]];
    if (railLines.some((l) => { for (let k = 0; k < l.length - 1; k++) if (segDist(p, l[k], l[k + 1])[0] < 5.8) return true; return false; })) { dropped++; continue; }
    for (let it = 0; it < 3; it++) { // canopy over the road: move the trunk to just beyond the kerb
      let worst = null;
      for (const [A, B, hw] of segGrid.get(Math.floor(p[0] / GS) + ',' + Math.floor(p[1] / GS)) || []) { const [d, q] = segDist(p, A, B); if (d < hw + 0.6 && (!worst || hw + 0.6 - d > worst.pen)) worst = { pen: hw + 0.6 - d, d, q, hw }; }
      if (!worst) break;
      if (worst.hw > 9 && worst.d < worst.hw - 4) { p = null; break; } // deep inside a wide carriageway: not a trunk
      const ux = worst.d > 0.01 ? (p[0] - worst.q[0]) / worst.d : 1, uz = worst.d > 0.01 ? (p[1] - worst.q[1]) / worst.d : 0;
      p = [worst.q[0] + ux * (worst.hw + 0.9), worst.q[1] + uz * (worst.hw + 0.9)]; moved++;
    }
    if (!p) { dropped++; continue; }
    const sv = surveyAt.get(r1(T[i]) + ',' + r1(T[i + 1]));
    if (sv && (p[0] !== T[i] || p[1] !== T[i + 1])) surveyAt.set(r1(p[0]) + ',' + r1(p[1]), sv);
    addPoint('trees', p[0], p[1], T[i + 2]); kept++;
  }
  console.log(`orthophoto trees: ${kept} (moved off roads ${moved}, dropped ${dropped}); roof colours ${roofColor.size}`);
}

// ---------- keep median planting clear of MRT piers ----------
{
  const piers = new Map(), cell = (x, z) => `${Math.floor(x / 8)},${Math.floor(z / 8)}`;
  for (const c of chunks.values()) for (let i = 0; i < (c.pil?.length || 0); i += 3) { const k = cell(c.pil[i], c.pil[i + 1]); (piers.get(k) || piers.set(k, []).get(k)).push([c.pil[i], c.pil[i + 1]]); }
  const nearPier = (x, z, r) => { const cx = Math.floor(x / 8), cz = Math.floor(z / 8); for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (const p of piers.get(`${cx + i},${cz + j}`) || []) if (Math.hypot(p[0] - x, p[1] - z) < r) return true; return false; };
  const strip = (arr, stride, r) => { if (!arr) return arr; const o = []; for (let i = 0; i < arr.length; i += stride) if (!nearPier(arr[i], arr[i + 1], r)) o.push(...arr.slice(i, i + stride)); return o; };
  for (const c of chunks.values()) { c.trees = strip(c.trees, 3, 3.2); c.bu = strip(c.bu, 3, 1.8); }
}


// ---------- keep carriageways, junction boxes and crosswalks clear of street furniture, planting and signal poles ----------
// Props are placed per road, so where roads run side by side (slow lanes, ramps, divided roads) or meet at an angle they
// can land in another road. Push poles/trees out to the nearest kerb (lengthening signal arms so the heads stay put) and
// drop what cannot be moved; hedges are cut where they cross a road or a crosswalk.
const CG = 20, cgrid = new Map();
const cellKey = (x, z) => Math.floor(x / CG) + ',' + Math.floor(z / CG);
const addBox = (x0, z0, x1, z1, v) => { for (let i = Math.floor(x0 / CG); i <= Math.floor(x1 / CG); i++) for (let j = Math.floor(z0 / CG); j <= Math.floor(z1 / CG); j++) { const k = i + ',' + j; (cgrid.get(k) || cgrid.set(k, []).get(k)).push(v); } };
for (const r of roadList) if (r.drive) for (let i = 0; i < r.pts.length - 1; i++) {
  if (segLo(r, i) > 2.5) continue; // the ground under a high viaduct is free
  const A = r.pts[i], B = r.pts[i + 1], hw = r.width / 2;
  addBox(Math.min(A[0], B[0]) - hw - 3, Math.min(A[1], B[1]) - hw - 3, Math.max(A[0], B[0]) + hw + 3, Math.max(A[1], B[1]) + hw + 3, { k: 0, A, B, hw, r });
}
for (const [n] of junction) {
  const p = pt(n); if (!p || hAt(n) > 0.3) continue; const R = Math.max(...nodeRoads.get(n).map((r) => r.width / 2)) * 0.97;
  addBox(p[0] - R - 3, p[1] - R - 3, p[0] + R + 3, p[1] + R + 3, { k: 1, x: p[0], z: p[1], R });
}
for (const c of chunks.values()) for (let i = 0; i < (c.cw?.length || 0); i += 5) {
  const [x, z, a, w, d] = c.cw.slice(i, i + 5), R = Math.hypot(w / 2, d / 2);
  addBox(x - R - 3, z - R - 3, x + R + 3, z + R + 3, { k: 2, x, z, dx: Math.sin(a), dz: Math.cos(a), hl: d / 2, hw: w / 2 });
}
/** Deepest intrusion of point (x,z), grown by margin m, into a carriageway / junction box / crosswalk, with the way out. */
function intrusion(x, z, m, kinds = 7, skip = null) {
  let best = null;
  for (const v of cgrid.get(cellKey(x, z)) || []) {
    if (!(kinds & (1 << v.k)) || v.r === skip) continue;
    let pen, ux, uz;
    if (v.k === 0) {
      const ex = v.B[0] - v.A[0], ez = v.B[1] - v.A[1], l2 = ex * ex + ez * ez || 1, t = Math.max(0, Math.min(1, ((x - v.A[0]) * ex + (z - v.A[1]) * ez) / l2));
      const qx = v.A[0] + ex * t, qz = v.A[1] + ez * t, d = Math.hypot(x - qx, z - qz);
      pen = v.hw + m - d; if (pen <= 0) continue;
      if (d > 0.01) { ux = (x - qx) / d; uz = (z - qz) / d; } else { const l = Math.sqrt(l2); ux = -ez / l; uz = ex / l; }
    } else if (v.k === 1) {
      const d = Math.hypot(x - v.x, z - v.z); pen = v.R + m - d; if (pen <= 0) continue;
      ux = d > 0.01 ? (x - v.x) / d : 1; uz = d > 0.01 ? (z - v.z) / d : 0;
    } else {
      const a = (x - v.x) * v.dx + (z - v.z) * v.dz, b = (x - v.x) * v.dz - (z - v.z) * v.dx;
      if (Math.abs(a) >= v.hl + m || Math.abs(b) >= v.hw + m) continue;
      pen = v.hl + m - Math.abs(a); const s = a >= 0 ? 1 : -1; ux = v.dx * s; uz = v.dz * s; // step off the crosswalk along the road
    }
    if (!best || pen > best.pen) best = { pen, ux, uz };
  }
  return best;
}
// viaduct decks overhead: nothing taller than the clearance may stand under them
const dgrid = new Map();
for (const c of chunks.values()) for (let i = 0; i < (c.vd?.length || 0); i += 7) {
  const [ax, az, ha, bx, bz, hb, w] = c.vd.slice(i, i + 7), m = w / 2 + 1;
  for (let x = Math.floor((Math.min(ax, bx) - m) / CG); x <= Math.floor((Math.max(ax, bx) + m) / CG); x++) for (let z = Math.floor((Math.min(az, bz) - m) / CG); z <= Math.floor((Math.max(az, bz) + m) / CG); z++) { const k = x + ',' + z; (dgrid.get(k) || dgrid.set(k, []).get(k)).push([ax, az, ha, bx, bz, hb, w]); }
}
/** Clearance (m) under any viaduct deck over (x,z) within pad of its edge; Infinity in the open. */
function clearance(x, z, pad) {
  let best = Infinity;
  for (const [ax, az, ha, bx, bz, hb, w] of dgrid.get(cellKey(x, z)) || []) {
    const ex = bx - ax, ez = bz - az, l2 = ex * ex + ez * ez || 1, t = Math.max(0, Math.min(1, ((x - ax) * ex + (z - az) * ez) / l2));
    if (Math.hypot(x - ax - ex * t, z - az - ez * t) < w / 2 + pad) best = Math.min(best, ha + (hb - ha) * t - 1.1);
  }
  return best;
}
/** Push a point out of every carriageway (margin m); null when it cannot get out. */
function pushOut(x, z, m, kinds = 7) {
  let u = null;
  for (let it = 0; it < 5; it++) {
    const w = intrusion(x, z, m, kinds); if (!w) return { x, z, u };
    x += w.ux * (w.pen + 0.15); z += w.uz * (w.pen + 0.15); u = [w.ux, w.uz];
  }
  return intrusion(x, z, m, kinds) ? null : { x, z, u };
}
{
  const stat = {};
  const bump = (k) => (stat[k] = (stat[k] || 0) + 1);
  const all = (key, stride) => { const out = []; for (const c of chunks.values()) { const a = c[key] || []; for (let i = 0; i < a.length; i += stride) out.push(a.slice(i, i + stride)); c[key] = []; } return out; };
  // lamps and bus-stop signs stand just beyond the kerb
  for (const [key, m] of [['lamps', 0.35], ['bs', 0.4]]) for (const rec of all(key, 3)) {
    const p = pushOut(rec[0], rec[1], m);
    if (!p || (key === 'lamps' && clearance(p.x, p.z, 1.5) < 10)) { bump(key + ' dropped'); continue; }
    if (p.u) { bump(key + ' moved'); if (key === 'lamps') rec[2] = Math.atan2(-p.u[0], -p.u[1]); } // the arm reaches back over the road
    addPoint(key, p.x, p.z, ...rec.slice(2));
  }
  // trees: trunk beyond the kerb (keep the surveyed species with the moved trunk)
  for (const rec of all('trees', 3)) {
    const p = pushOut(rec[0], rec[1], 0.5);
    if (!p || clearance(p.x, p.z, 2.5) < 13 * rec[2]) { bump('trees dropped'); continue; } // no room for the crown under a viaduct
    if (p.u) { bump('trees moved'); const sv = surveyAt.get(r1(rec[0]) + ',' + r1(rec[1])); if (sv) surveyAt.set(r1(p.x) + ',' + r1(p.z), sv); }
    addPoint('trees', p.x, p.z, rec[2]);
  }
  // shrub clumps only grow inside medians / beds
  for (const rec of all('bu', 3)) { if (intrusion(rec[0], rec[1], 0.5 * rec[2])) { bump('shrubs dropped'); continue; } addPoint('bu', ...rec); }
  // parked cars / scooters belong at their own kerb: not in junction boxes, crosswalks or deep inside another carriageway
  for (const [key, st] of [['pc', 4], ['sc', 4]]) for (const rec of all(key, st)) {
    if (intrusion(rec[0], rec[1], 0.8, 6) || intrusion(rec[0], rec[1], -1.6, 1)) { bump(key + ' dropped'); continue; }
    addPoint(key, ...rec);
  }
  // hedges: keep only the stretches clear of roads and crosswalks
  for (const [ax, az, bx, bz, w] of all('hg', 5)) {
    const L = Math.hypot(bx - ax, bz - az), n = Math.max(1, Math.ceil(L / 0.5)); let run = null; const runs = [];
    for (let i = 0; i <= n; i++) {
      const x = ax + ((bx - ax) * i) / n, z = az + ((bz - az) * i) / n, ok = !intrusion(x, z, w / 2 + 0.05);
      if (ok) { if (!run) run = [x, z, x, z]; else { run[2] = x; run[3] = z; } } else if (run) { runs.push(run); run = null; }
    }
    if (run) runs.push(run);
    if (runs.length !== 1 || runs[0][0] !== ax || runs[0][1] !== az || runs[0][2] !== bx || runs[0][3] !== bz) bump('hedges cut');
    for (const [x0, z0, x1, z1] of runs) if (Math.hypot(x1 - x0, z1 - z0) >= 1) pushSeg('hg', [x0, z0], [x1, z1], w);
  }
  console.log('clear carriageways:', Object.entries(stat).map(([k, v]) => `${k} ${v}`).join(', '));
}

// ---------- tree species: surveyed trees keep their real species/size; others get one species per road or a park mix ----------
{
  // model kinds (src/world/props.ts): 0 broad 1 upright 2 tiered-dark 3 tiered-light 4 palm 5 swamp-cypress 6 small-flowering 7 banyan 8 臺灣欒樹
  const KIND = {
    黑板樹: 2, 小葉欖仁樹: 3, 欖仁: 3, 臺灣欒樹: 8, 榕樹: 7, 垂榕: 7, 雀榕: 7, 菩提樹: 7, 稜果榕: 7,
    大王椰子: 4, 羅比親王海棗: 4, 蒲葵: 4, 黃椰子: 4, 落羽松: 5, 小葉南洋杉: 5, 肯氏南洋杉: 5, 臺灣肖楠: 5,
    光蠟樹: 1, 桃花心木: 1, 大葉桃花心木: 1, 印度紫檀: 1, 大葉桉: 1, 檸檬桉: 1, 白千層: 1, 木棉: 1, 美人樹: 1, 杜英: 1,
    櫻花: 6, 羊蹄甲: 6, 艷紫荊: 6, 洋紫荊: 6, 大花紫薇: 6, 梅花: 6, 桃: 6, 緬梔: 6, 風鈴木: 6, 黃金風鈴木: 6, 水黃皮: 6, 阿勃勒: 6, 鐵刀木: 6, 藍花楹: 6, 青楓: 6, 馬拉巴栗: 6,
  };
  const kindOf = (sp) => KIND[sp] ?? 0;
  // per-road species mix from the survey (路段名稱 → kinds), and the overall street mix
  const roadKinds = new Map(), streetMix = [];
  for (const sv of survey || []) { const k = kindOf(sv.sp); streetMix.push(k); if (sv.road) (roadKinds.get(sv.road) || roadKinds.set(sv.road, []).get(sv.road)).push(k); }
  if (!streetMix.length) streetMix.push(0, 2, 3, 8, 6, 7);
  const hashStr = (t) => { let h = 2166136261; for (const ch of t) h = Math.imul(h ^ ch.codePointAt(0), 16777619); return h >>> 0; };
  const roadKind = new Map(); // dominant kind per OSM road name
  const pick = (name) => {
    if (roadKind.has(name)) return roadKind.get(name);
    const base = name.replace(/[一二三四五六七八九十]+段$/, '');
    const own = roadKinds.get(name) || [...roadKinds.entries()].filter(([n]) => n.startsWith(base)).flatMap(([, v]) => v);
    let k;
    if (own.length) { const c = new Map(); for (const x of own) c.set(x, (c.get(x) || 0) + 1); k = [...c].sort((p, q) => q[1] - p[1])[0][0]; }
    else k = streetMix[hashStr(base) % streetMix.length];
    roadKind.set(name, k); return k;
  };
  const PARK = [0, 0, 0, 0, 0, 0, 0, 7, 7, 7, 7, 2, 2, 2, 8, 8, 8, 6, 6, 6, 1, 1, 1, 4]; // 落羽松 only where surveyed
  const NG = 40, named = new Map();
  for (const r of roadList) {
    if (!r.drive || !r.name) continue;
    for (let i = 0; i < r.pts.length - 1; i++) {
      const A = r.pts[i], B = r.pts[i + 1];
      for (let x = Math.floor(Math.min(A[0], B[0]) / NG) - 1; x <= Math.floor(Math.max(A[0], B[0]) / NG) + 1; x++)
        for (let z = Math.floor(Math.min(A[1], B[1]) / NG) - 1; z <= Math.floor(Math.max(A[1], B[1]) / NG) + 1; z++) (named.get(x + ',' + z) || named.set(x + ',' + z, []).get(x + ',' + z)).push([A, B, r.width / 2 + (r.sw || 0) + 4.5, r.name]);
    }
  }
  const streetOf = (x, z) => {
    let best = null, bd = Infinity;
    for (const [A, B, reach, name] of named.get(Math.floor(x / NG) + ',' + Math.floor(z / NG)) || []) {
      const dx = B[0] - A[0], dz = B[1] - A[1], l2 = dx * dx + dz * dz || 1, t = Math.max(0, Math.min(1, ((x - A[0]) * dx + (z - A[1]) * dz) / l2));
      const d = Math.hypot(x - A[0] - dx * t, z - A[1] - dz * t);
      if (d < reach && d < bd) { bd = d; best = name; }
    }
    return best;
  };
  const kinds = new Array(9).fill(0); let real = 0;
  for (const c of chunks.values()) {
    if (!c.trees?.length) continue;
    c.tk = [];
    for (let i = 0; i < c.trees.length; i += 3) {
      const x = c.trees[i], z = c.trees[i + 1], sv = surveyAt.get(x + ',' + z);
      let k;
      if (sv) { k = kindOf(sv.sp); real++; if (sv.h > 0) c.trees[i + 2] = r2(Math.max(0.45, Math.min(1.5, sv.h / 9.5))); }
      else {
        const name = streetOf(x, z), R = rng((Math.round(x * 10) * 73856093) ^ (Math.round(z * 10) * 19349663));
        k = name ? (R() < 0.85 ? pick(name) : streetMix[Math.floor(R() * streetMix.length)]) : PARK[Math.floor(R() * PARK.length)];
      }
      c.tk.push(k); kinds[k]++;
    }
  }
  console.log(`tree species: ${real} surveyed, kinds ${kinds.join('/')} (broad/upright/黑板樹/小葉欖仁/palm/落羽松/flowering/榕樹/欒樹)`);
}

/** Pedestrian walking line from the road centre (must match laneOff in src/world/traffic.ts): beyond the kerb hedge on wide sidewalks. */
const walkOff = (w, s) => (s >= 3 ? w / 2 + 1.65 + (s - 1.65) * 0.5 : w / 2 + Math.max(0.55, s * 0.55));
// ---------- traffic network (moving cars, scooters, pedestrians) ----------
// A graph of the real road network: edges run between junctions (split to <= 150 m), stored in the chunk of each
// end node so the runtime can follow them as chunks stream in. Flags: 1 cars, 2 pedestrians, 4 one-way,
// 8 no left sidewalk (planted median or another road there), 16 kerbside parking, 32 no right sidewalk. g: traffic-signal bits (1 signal at a,
// 2 phase group at a, 4 signal at b, 8 phase group at b). ra/rb: junction radius to cut the corner at each end.
{
  const CAR_OK = (r) => r.drive && r.hw !== 'service' && r.base !== 'living_street' && r.width >= 4.5;
  const PED_OK = (r) => !r.crossing && (r.sw > 0 || ['pedestrian', 'footway', 'path', 'living_street'].includes(r.base)); // crossings: peds cross at junction crosswalks instead
  const netRoads = roadList.filter((r) => CAR_OK(r) || PED_OK(r));
  const use = new Map();
  for (const r of netRoads) { r.nodes.forEach((n, i) => use.set(n, (use.get(n) || 0) + (i === 0 || i === r.nodes.length - 1 ? 2 : 1))); }
  const isNode = (n) => use.get(n) >= 2;
  const idx = new Map(); let nNodes = 0, nEdges = 0, nCar = 0, nPed = 0, lenCar = 0, nMedian = 0, nNoLeft = 0, nNoRight = 0, nNoWalk = 0;
  const nodeIdx = (key) => { if (!idx.has(key)) idx.set(key, nNodes++); return idx.get(key); };
  const edges = [];
  for (const r of netRoads) {
    let cur = [];
    const flush = (endKey) => {
      if (cur.length < 2) return;
      if (cur.some((c) => hAt(c.k) > 0.3)) return; // viaducts and ramps: no ground traffic (agents drive at street level)
      const pts = cur.map((c) => c.p), keys = [cur[0].k, endKey];
      // split long edges with virtual nodes
      let L = 0; const cum = [0]; for (let i = 1; i < pts.length; i++) cum.push(L += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
      if (L < 0.5) return;
      const parts = Math.max(1, Math.ceil(L / 150));
      let start = 0, prevKey = keys[0];
      for (let k = 1; k <= parts; k++) {
        const target = (L * k) / parts; let end = start; while (end < pts.length - 1 && cum[end] < target - 1e-6) end++;
        if (k < parts && (end === start || end === pts.length - 1)) continue; // can't split at a vertex here
        const key = k === parts ? keys[1] : `v${r.id}_${end}`;
        edges.push({ r, pts: pts.slice(start, end + 1), a: prevKey, b: key });
        start = end; prevKey = key;
      }
    };
    for (let i = 0; i < r.nodes.length; i++) {
      const n = r.nodes[i], p = pt(n); if (!p) { cur = []; continue; }
      cur.push({ p, k: n });
      if (i > 0 && isNode(n)) { flush(n); cur = [{ p, k: n }]; }
    }
  }
  // per graph node: incident edges, junction radius, signal + phase group
  const inc = new Map();
  for (const e of edges) for (const [end, k] of [[0, e.a], [1, e.b]]) { if (!inc.has(k)) inc.set(k, []); inc.get(k).push({ e, end }); }
  const nodeInfo = new Map();
  for (const [k, list] of inc) {
    const P0 = list[0].end ? list[0].e.pts[list[0].e.pts.length - 1] : list[0].e.pts[0];
    const cars = list.filter((x) => CAR_OK(x.e.r));
    const rad = list.length >= 3 ? Math.max(...list.map((x) => x.e.r.drive ? x.e.r.width / 2 : 0)) : 0;
    const signal = typeof k === 'number' && cars.length >= 3 && Math.max(...cars.map((x) => RANK[x.e.r.base] || 0)) >= 3 && signalNodes.some((s) => Math.hypot(s[0] - P0[0], s[1] - P0[1]) < 30);
    let ref = null; const group = new Map();
    if (signal) {
      const out = (x) => { const q = x.end ? x.e.pts[x.e.pts.length - 2] : x.e.pts[1]; return Math.atan2(q[0] - P0[0], q[1] - P0[1]); };
      const widest = cars.reduce((p, q) => (q.e.r.width > p.e.r.width || (q.e.r.width === p.e.r.width && q.e.r.id < p.e.r.id) ? q : p));
      ref = out(widest);
      for (const x of cars) group.set(x, Math.abs(Math.sin(out(x) - ref)) > 0.7 ? 1 : 0);
      // traffic-light pole on the right-hand corner of every approach (Taiwan drives on the right), lamp state follows the
      // same phase group the cars obey: [x, z, ang, armLen, junctionX, junctionZ, group]
    }
    nodeInfo.set(k, { rad, signal, group, P0, cars });
  }
  const edgeLen = (e) => e.pts.reduce((s, p, i) => (i ? s + Math.hypot(p[0] - e.pts[i - 1][0], p[1] - e.pts[i - 1][1]) : 0), 0);
  for (const [k, { signal, group, P0, cars }] of nodeInfo) {
    if (!signal) continue;
    {
      const rr = Math.max(...cars.map((x) => x.e.r.width / 2 + x.e.r.sw));
      for (const x of cars) {
        const r = x.e.r; if (r.width < 6) continue;
        const q = x.end ? x.e.pts[x.e.pts.length - 2] : x.e.pts[1], L = Math.hypot(q[0] - P0[0], q[1] - P0[1]); if (L < 1) continue;
        const dx = (q[0] - P0[0]) / L, dz = (q[1] - P0[1]) / L, nx = dz, nz = -dx, off = r.width / 2 + 0.8;
        if (!x.end && r.oneway) continue; // one-way leaving the junction: no approach to signal
        if (edgeLen(x.e) < 35 && nodeInfo.get(x.end ? x.e.a : x.e.b)?.signal) continue; // link inside a divided junction (cars don't stop here either)
        addPoint('tl', P0[0] + dx * (rr + 0.5) + nx * off, P0[1] + dz * (rr + 0.5) + nz * off, Math.atan2(-dx, -dz), Math.min(r.width / 2 + 0.5, 9), r1(P0[0]), r1(P0[1]), group.get(x));
        tlCount++;
      }
    }
  }
  for (const e of edges) {
    const inR = (p) => Math.abs(p[0]) < HALF - 2 && Math.abs(p[1]) < HALF - 2;
    if (!e.pts.every(inR)) continue;
    const r = e.r, car = CAR_OK(r), ped = PED_OK(r);
    const A = nodeInfo.get(e.a), B = nodeInfo.get(e.b);
    let g = 0;
    for (const [info, end, bitS, bitG] of [[A, 0, 1, 2], [B, 1, 4, 8]]) {
      if (!info.signal || !car) continue;
      const x = inc.get(end ? e.b : e.a).find((y) => y.e === e && y.end === end);
      g |= bitS; if (info.group.get(x)) g |= bitG;
    }
    const parking = (r.base === 'residential' || r.base === 'tertiary' || r.base === 'unclassified') && !r.oneway;
    // median on the left of this piece (divided road): pedestrians keep to the outer sidewalk
    let median = !!r.mg;
    if (!median && car && r.oneway) {
      let with_ = 0, all = 0;
      for (let i = 0; i < e.pts.length - 1; i++) { const L = Math.hypot(e.pts[i + 1][0] - e.pts[i][0], e.pts[i + 1][1] - e.pts[i][1]); all += L; if (leftTwin(r, e.pts[i], e.pts[i + 1], -5)) with_ += L; }
      median = all > 0 && with_ >= all * 0.4;
    }
    if (median) nMedian++;
    // a sidewalk side whose walking line runs over another carriageway (slow lanes, ramps, a parallel road) or its kerb
    // planting is not walkable; mapped footpaths lying on a carriageway are dropped (pedestrians would walk in traffic)
    let noLeft = median, noRight = false, walk = ped;
    if (ped) {
      const L = edgeLen(e), lo = (A.rad || 0) + 3, hi = L - (B.rad || 0) - 3;
      const off = r.sw > 0 ? walkOff(r.width, r.sw) : 0;
      const frac = (sideAbs) => {
        let n = 0, bad = 0, s = 0;
        for (let i = 0; i < e.pts.length - 1; i++) {
          const P = e.pts[i], Q = e.pts[i + 1], l = Math.hypot(Q[0] - P[0], Q[1] - P[1]); if (l < 0.01) continue;
          const tx = (Q[0] - P[0]) / l, tz = (Q[1] - P[1]) / l;
          for (let u = (3 - (s % 3)) % 3; u < l; u += 3) {
            if (s + u < lo || s + u > hi) continue;
            const x = P[0] + tx * u - tz * off * sideAbs, z = P[1] + tz * u + tx * off * sideAbs; n++;
            for (const v of cgrid.get(cellKey(x, z)) || []) {
              if (v.k !== 0 || v.r === r) continue;
              const ex = v.B[0] - v.A[0], ez = v.B[1] - v.A[1], l2 = ex * ex + ez * ez || 1, t = Math.max(0, Math.min(1, ((x - v.A[0]) * ex + (z - v.A[1]) * ez) / l2));
              const d = Math.hypot(x - v.A[0] - ex * t, z - v.A[1] - ez * t);
              if (d < v.hw + (v.r.sw >= 3 ? 1.8 : off === 0 ? 0.3 : 0.6)) { bad++; break; } // the carriageway or its kerb hedge
            }
          }
          s += l;
        }
        return n ? bad / n : 0;
      };
      if (off === 0) { if (frac(1) > 0.3) walk = false; }
      else {
        if (!noLeft && frac(-1) > 0.3) noLeft = true;
        if (frac(1) > 0.3) noRight = true;
        if (noLeft && noRight) walk = false;
      }
      if (walk && noLeft && !median) nNoLeft++; if (walk && noRight) nNoRight++; if (!walk) nNoWalk++;
    }
    const o = { i: nEdges++, a: nodeIdx(e.a), b: nodeIdx(e.b), p: flat(e.pts), w: r2(r.width), s: r.sw || 0, k: RANK[r.base] || 0,
      f: (car ? 1 : 0) | (walk ? 2 : 0) | (r.oneway ? 4 : 0) | (noLeft ? 8 : 0) | (parking ? 16 : 0) | (noRight ? 32 : 0) };
    if (g) o.g = g;
    if (A.rad) o.ra = r1(A.rad); if (B.rad) o.rb = r1(B.rad);
    const L = e.pts.reduce((s, p, i) => (i ? s + Math.hypot(p[0] - e.pts[i - 1][0], p[1] - e.pts[i - 1][1]) : 0), 0);
    if (car) { nCar++; lenCar += L; } if (walk) nPed++;
    for (const key of new Set([chunkOf(...e.pts[0]), chunkOf(...e.pts[e.pts.length - 1])])) if (key) (C(key).nt ||= []).push(o);
  }
  console.log(`traffic network: ${nEdges} edges (${nCar} for cars, ${(lenCar / 1000).toFixed(0)} km; ${nPed} walkable), ${nNodes} nodes, ${nMedian} edges beside a median; sidewalk over another road: ${nNoLeft} left / ${nNoRight} right sides closed, ${nNoWalk} paths not walkable`);
}

// signal poles are placed with the traffic network: same clearing rule
{
  const stat = {}, bump = (k) => (stat[k] = (stat[k] || 0) + 1);
  const all = (key, stride) => { const out = []; for (const c of chunks.values()) { const a = c[key] || []; for (let i = 0; i < a.length; i += stride) out.push(a.slice(i, i + stride)); c[key] = []; } return out; };
  // signal poles: slide out beyond the kerb (arm lengthened so the heads stay over the lanes), or further from the junction
  for (const rec of all('tl', 7)) {
    const [x, z, a, arm] = rec, ox = -Math.cos(a), oz = Math.sin(a), dx = -Math.sin(a), dz = -Math.cos(a); // outward (right of the approach), away from the junction
    let best = null;
    if (!intrusion(x, z, 0.45)) best = { x, z, arm, cost: 0 };
    else for (const sg of [0, 1.5, 3, 5, 7, 9]) for (let dl = 0; dl <= 10; dl += 0.5) {
      const cost = dl + sg * 1.5; if (best && cost >= best.cost) break;
      const px = x + ox * dl + dx * sg, pz = z + oz * dl + dz * sg;
      if (!intrusion(px, pz, 0.45)) best = { x: px, z: pz, arm: Math.min(16, arm + dl / 0.8), cost };
    }
    if (best && clearance(best.x, best.z, 0.6) < 6.2) best = null; // under a low deck
    if (!best) { bump('signal poles dropped'); continue; }
    if (best.cost) bump('signal poles moved');
    addPoint('tl', best.x, best.z, a, best.arm, rec[4], rec[5], rec[6]);
  }
  console.log('clear signal poles:', Object.entries(stat).map(([k, v]) => `${k} ${v}`).join(', ') || 'none in the road');
}

// ---------- spawn + cars ----------
const shizheng = roadList.filter((r) => r.name === '市政路');
const [sx0, sz0] = project(24.1575, 120.6445); // spawn near 台中七期 (the original map centre), not the region centre
let best = null;
for (const r of shizheng) for (let i = 0; i < r.pts.length - 1; i++) {
  const [A, B] = [r.pts[i], r.pts[i + 1]]; const L = Math.hypot(B[0] - A[0], B[1] - A[1]);
  if (L < 30) continue;
  const m = [(A[0] + B[0]) / 2, (A[1] + B[1]) / 2]; const d = Math.hypot(m[0] - sx0, m[1] - sz0);
  if (!best || d < best.d) best = { d, A, B, L, r };
}
if (!best) throw new Error('市政路 not found in region');
const dx = (best.B[0] - best.A[0]) / best.L, dz = (best.B[1] - best.A[1]) / best.L, nx = -dz, nz = dx;
const mid = [(best.A[0] + best.B[0]) / 2, (best.A[1] + best.B[1]) / 2];
const edge = best.r.width / 2 + best.r.sw / 2;
// spawn on the sidewalk at a spot with no tree / lamp / pole between the player and the street
const obstacles = [];
for (const c of chunks.values()) for (const [arr, st] of [[c.trees, 3], [c.lamps, 3], [c.tl, 7], [c.bu, 3]]) for (let i = 0; i < (arr?.length || 0); i += st) if (Math.hypot(arr[i] - mid[0], arr[i + 1] - mid[1]) < 60) obstacles.push([arr[i], arr[i + 1]]);
const clear = (x, z) => obstacles.every((o) => Math.hypot(o[0] - x, o[1] - z) > 2.2);
let so = 0;
for (const t of [0, 1, -1, 2, -2, 3, -3, 4, -4, 5, -5, 6, -6, 8, -8, 10, -10]) {
  const x = mid[0] + dx * t + nx * edge, z = mid[1] + dz * t + nz * edge;
  if ([0, 1.5, 3, 4.5].every((k) => clear(x - nx * k, z - nz * k))) { so = t; break; }
}
const spawn = { x: r1(mid[0] + dx * so + nx * edge), z: r1(mid[1] + dz * so + nz * edge), heading: r2(Math.atan2(-nx, -nz)) };
const cars = [-9, 3, 15].map((s, i) => ({ x: r1(mid[0] + dx * s - nx * (best.r.width / 2 - 2.2)), z: r1(mid[1] + dz * s - nz * (best.r.width / 2 - 2.2)), heading: r2(Math.atan2(-dx, -dz)), color: i }));

// ---------- write ----------
rmSync(OUT, { recursive: true, force: true });
mkdirSync(`${OUT}/chunks`, { recursive: true });
const list = [];
const stats = { roads: 0, buildings: 0, officialBuildings: 0, inferredBuildings: 0, areas: 0, lamps: 0, trees: 0, scooters: 0, trafficLights: 0, crosswalks: 0 };
for (const [k, c] of chunks) {
  if (!c.roads.length && !c.bld.length && !c.areas.length) continue;
  for (const key of Object.keys(c)) if (Array.isArray(c[key]) && !c[key].length) delete c[key];
  writeFileSync(`${OUT}/chunks/${k}.json`, JSON.stringify(c));
  list.push(k);
  stats.roads += c.roads?.length || 0; stats.areas += c.areas?.length || 0;
  stats.buildings += c.bld?.length || 0; stats.inferredBuildings += c.bld?.filter((b) => b.g).length || 0; stats.officialBuildings += c.bld?.filter((b) => b.v).length || 0;
  stats.lamps += (c.lamps?.length || 0) / 3; stats.trees += (c.trees?.length || 0) / 3; stats.scooters += (c.sc?.length || 0) / 4;
  stats.trafficLights += (c.tl?.length || 0) / 7; stats.parkedCars = (stats.parkedCars || 0) + (c.pc?.length || 0) / 4; stats.hedgeSegments = (stats.hedgeSegments || 0) + (c.hg?.length || 0) / 5; stats.shrubs = (stats.shrubs || 0) + (c.bu?.length || 0) / 3; stats.crosswalks += (c.cw?.length || 0) / 5; stats.trafficEdges = (stats.trafficEdges || 0) + (c.nt?.length || 0);
}
const manifest = {
  version: 1, region: REGION.id, name: REGION.name, center: REGION.center, halfSize: HALF, chunkSize: CS, grid: N,
  chunks: list.sort(), spawn, cars, stats, builtAt: new Date().toISOString().slice(0, 10),
  attribution: '地圖資料 © OpenStreetMap contributors，依 ODbL 授權 (openstreetmap.org/copyright)。'
    + (gov ? `建物輪廓與樓層：${gov.source.publisher}「${gov.source.name}」，依${gov.source.license}。` : '')
    + '建築外觀細節為程序化生成，非精確實景。',
  sources: [...(gov ? [{ name: gov.source.name, publisher: gov.source.publisher, url: gov.source.dataset, license: gov.source.license }] : []),
    ...(ortho ? [{ name: ortho.source.name + '（屋頂顏色、樹木位置取樣）', publisher: ortho.source.publisher, url: ortho.source.url, license: ortho.source.license }] : []),
    ...(treeSrc ? [{ name: treeSrc.source.name + '（行道樹樹種、樹高）', publisher: treeSrc.source.publisher, url: treeSrc.source.dataset, license: treeSrc.source.license }] : [])],
};
writeFileSync(`${OUT}/manifest.json`, JSON.stringify(manifest, null, 1));
console.log(stats, 'chunks', list.length, 'spawn', spawn);
