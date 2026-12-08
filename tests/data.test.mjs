// Validates the generated map data in public/data (structure, bounds, real-road presence).
import { readFileSync, existsSync } from 'node:fs';
import { REGION } from '../scripts/region.mjs';
const dir = `public/data/${REGION.id}`;
let fails = 0; const ok = (c, m) => { console.log(c ? 'PASS' : 'FAIL', m); if (!c) fails++; };
const m = JSON.parse(readFileSync(`${dir}/manifest.json`, 'utf8'));
ok(m.chunks.length > 0 && m.chunkSize > 0, `manifest has ${m.chunks.length} chunks`);
ok(/OpenStreetMap/.test(m.attribution), 'manifest carries OSM attribution');
let roads = 0, blds = 0, bad = 0, names = new Set(), real = 0, roofs = 0;
const lms = new Map(); let tkOk = 0, tkTotal = 0; const kinds = new Set();
const ntAll = new Map(); let ntBad = 0;
const chunkData = []; // kept for the street-layout checks below
const H = m.halfSize, CS = m.chunkSize;
for (const k of m.chunks) {
  ok.silent = true;
  if (!existsSync(`${dir}/chunks/${k}.json`)) { bad++; continue; }
  const c = JSON.parse(readFileSync(`${dir}/chunks/${k}.json`, 'utf8'));
  const [cx, cz] = k.split('_').map(Number); const x0 = -H + cx * CS, z0 = -H + cz * CS;
  for (const r of c.roads ?? []) {
    roads++; if (r.n) names.add(r.n);
    for (let i = 0; i < r.p.length; i += 2) if (!(r.p[i] >= x0 - 0.2 && r.p[i] <= x0 + CS + 0.2 && r.p[i + 1] >= z0 - 0.2 && r.p[i + 1] <= z0 + CS + 0.2)) bad++;
  }
  for (const b of c.bld ?? []) {
    blds++; if (!b.g) real++; if (b.rc !== undefined) roofs++;
    if (b.lm) lms.set(b.lm, (lms.get(b.lm) || 0) + 1);
    if (!(b.h > 0) || b.p.length < 6 || b.p.some((v) => !Number.isFinite(v))) bad++;
  }
  for (const e of c.nt || []) { ntAll.set(e.i, e); if (e.p.length < 4 || e.p.some((v) => !Number.isFinite(v)) || !(e.w > 0)) ntBad++; }
  chunkData.push(c);
  if (c.trees?.length) { tkTotal++; if (c.tk?.length === c.trees.length / 3) tkOk++; for (const k of c.tk || []) kinds.add(k); }
}
ok(bad === 0, `all geometry finite and clipped to its chunk (bad=${bad})`);
ok(roads > 100, `roads: ${roads}`);
ok(blds > 120000 && real > 120000, `buildings: ${blds} (${real} real: official or OSM, ${blds - real} inferred)`);
for (const n of ['市政路', '文心路一段', '惠中路一段', '臺灣大道三段', '逢甲路', '文華路', '河南路二段', '南屯路二段', '萬和路一段', '公益路二段', '中山路', '建國路', '自由路二段', '三民路三段', '公園路', '臺灣大道一段', '五權路']) ok(names.has(n), `real road present: ${n}`);
ok(m.stats.officialBuildings > 120000 && m.stats.inferredBuildings === 0, `official footprints used (${m.stats.officialBuildings}), no inferred buildings`);
ok(m.sources?.[0]?.license?.includes('政府資料開放授權'), 'gov data source + license recorded');
ok(roofs > blds * 0.8, `roof colours from the orthophoto on ${roofs}/${blds} buildings`);
ok(m.stats.trees > 40000 && m.sources?.some((x) => x.publisher === '內政部國土測繪中心'), `orthophoto tree positions (${m.stats.trees}) + NLSC source recorded`);
for (const k of ['opera', 'cityhall', 'council', 'shinkong', 'topcity', 'sogo', 'temple', 'nmns', 'ntmofa', 'tent', 'ikea', 'oldstation', 'station', 'prefecture', 'cityoffice', 'pavilion', 'market', 'warehouse', 'chungyo', 'nlpi']) ok(lms.has(k), `landmark present: ${k}`);
ok(lms.size >= 35 && (lms.get('mrt') || 0) >= 7, `${lms.size} landmark models, ${lms.get('mrt') || 0} MRT station parts`);
ok(tkOk === tkTotal && kinds.size >= 8, `tree species model per tree in every chunk (${tkOk}/${tkTotal}), ${kinds.size} kinds`);
ok(m.sources?.some((x) => x.name.includes('喬木植栽')), 'surveyed street-tree source recorded');
ok(Math.abs(m.spawn.x) < H && Math.abs(m.spawn.z) < H, 'spawn inside region');
{ // traffic graph: drivable + walkable edges, connected at shared nodes, with signalled junctions
  const E = [...ntAll.values()], deg = new Map();
  for (const e of E) for (const n of [e.a, e.b]) deg.set(n, (deg.get(n) || 0) + 1);
  const car = E.filter((e) => e.f & 1), ped = E.filter((e) => e.f & 2), sig = E.filter((e) => e.g);
  const joined = car.filter((e) => deg.get(e.a) > 1 && deg.get(e.b) > 1).length;
  ok(ntBad === 0 && car.length > 10000 && ped.length > 10000, `traffic graph: ${car.length} drivable, ${ped.length} walkable edges`);
  ok(joined > car.length * 0.9, `drivable edges connected at both ends (${joined}/${car.length})`);
  ok(sig.length > 1000, `signalled junction approaches: ${sig.length}`);
}
{ // street layout: furniture stands beside the road, pedestrians walk on sidewalks, elevated roads are viaducts
  const DRIVE = new Set(['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'unclassified', 'residential', 'living_street', 'service', 'motorway_link', 'trunk_link', 'primary_link', 'secondary_link', 'tertiary_link']);
  const G = 20, grid = new Map(), key = (x, z) => Math.floor(x / G) + ',' + Math.floor(z / G);
  for (const c of chunkData) for (const r of c.roads ?? []) if (DRIVE.has(r.t)) for (let i = 0; i < r.p.length - 2; i += 2) {
    const A = [r.p[i], r.p[i + 1]], B = [r.p[i + 2], r.p[i + 3]], m = r.w / 2 + 2;
    for (let x = Math.floor((Math.min(A[0], B[0]) - m) / G); x <= Math.floor((Math.max(A[0], B[0]) + m) / G); x++) for (let z = Math.floor((Math.min(A[1], B[1]) - m) / G); z <= Math.floor((Math.max(A[1], B[1]) + m) / G); z++) { const k = x + ',' + z; (grid.get(k) || grid.set(k, []).get(k)).push([A, B, r.w / 2, r.t === 'service']); }
  }
  const inRoad = (x, z, margin, noService = false) => (grid.get(key(x, z)) || []).some(([A, B, hw, sv]) => { if (noService && sv) return false; const ex = B[0] - A[0], ez = B[1] - A[1], l2 = ex * ex + ez * ez || 1, t = Math.max(0, Math.min(1, ((x - A[0]) * ex + (z - A[1]) * ez) / l2)); return Math.hypot(x - A[0] - ex * t, z - A[1] - ez * t) < hw - margin; });
  const count = (k, st) => { let n = 0, bad = 0; for (const c of chunkData) for (let i = 0; i < (c[k]?.length || 0); i += st) { n++; if (inRoad(c[k][i], c[k][i + 1], 0.3)) bad++; } return [bad, n]; };
  for (const [k, st, name] of [['lamps', 3, 'street lamps'], ['bs', 3, 'bus-stop signs'], ['tl', 7, 'signal poles'], ['trees', 3, 'trees'], ['bu', 3, 'median shrubs']]) {
    const [bad, n] = count(k, st); ok(bad === 0, `${name} stand outside the carriageways (${bad} of ${n} in a road)`);
  }
  let hg = 0, hgBad = 0; for (const c of chunkData) for (let i = 0; i < (c.hg?.length || 0); i += 5) { hg++; if (inRoad((c.hg[i] + c.hg[i + 2]) / 2, (c.hg[i + 1] + c.hg[i + 3]) / 2, 0.3)) hgBad++; }
  ok(hgBad === 0, `hedges stay out of the carriageways (${hgBad} of ${hg})`);
  // pedestrians' walking lines (same offsets as the runtime) rarely touch a carriageway
  let samples = 0, onRoad = 0; const seen = new Set();
  for (const c of chunkData) for (const e of c.nt ?? []) {
    if (seen.has(e.i) || !(e.f & 2) || !(e.s > 0)) continue; seen.add(e.i);
    const off = e.s >= 3 ? e.w / 2 + 1.65 + (e.s - 1.65) * 0.5 : e.w / 2 + Math.max(0.55, e.s * 0.55);
    let L = 0; for (let i = 0; i < e.p.length - 2; i += 2) L += Math.hypot(e.p[i + 2] - e.p[i], e.p[i + 3] - e.p[i + 1]);
    for (let i = 0, s0 = 0; i < e.p.length - 2; i += 2) {
      const ax = e.p[i], az = e.p[i + 1], bx = e.p[i + 2], bz = e.p[i + 3], l = Math.hypot(bx - ax, bz - az); s0 += l;
      const sm = s0 - l / 2; if (l < 8 || sm < (e.ra || 0) + 3 || sm > L - (e.rb || 0) - 3) continue; // corners are crossed at junctions
      const tx = (bx - ax) / l, tz = (bz - az) / l, x = (ax + bx) / 2, z = (az + bz) / 2;
      for (const side of [1, -1]) {
        if ((side < 0 && e.f & 8) || (side > 0 && e.f & 32)) continue;
        samples++; if (inRoad(x - tz * off * side, z + tx * off * side, 0.5, true)) onRoad++; // driveways (service roads) are walked across
      }
    }
  }
  ok(samples > 10000 && onRoad < samples * 0.02, `pedestrian walking lines on sidewalks (${onRoad} of ${samples} samples over a carriageway)`);
  let vd = 0, vdBad = 0, vp = 0; for (const c of chunkData) { for (let i = 0; i < (c.vd?.length || 0); i += 7) { vd++; const h = [c.vd[i + 2], c.vd[i + 5]]; if (h.some((y) => !(y >= 0 && y < 20))) vdBad++; } vp += (c.vp?.length || 0) / 5; }
  ok(vd > 500 && vdBad === 0 && vp > 200, `elevated roads drawn as viaducts: ${vd} deck pieces, ${vp} piers`);
}
process.exit(fails ? 1 : 0);
