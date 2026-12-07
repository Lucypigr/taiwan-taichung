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
process.exit(fails ? 1 : 0);
