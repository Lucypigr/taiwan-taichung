// Validates the generated map data in public/data (structure, bounds, real-road presence).
import { readFileSync, existsSync } from 'node:fs';
import { REGION } from '../scripts/region.mjs';
const dir = `public/data/${REGION.id}`;
let fails = 0; const ok = (c, m) => { console.log(c ? 'PASS' : 'FAIL', m); if (!c) fails++; };
const m = JSON.parse(readFileSync(`${dir}/manifest.json`, 'utf8'));
ok(m.chunks.length > 0 && m.chunkSize > 0, `manifest has ${m.chunks.length} chunks`);
ok(/OpenStreetMap/.test(m.attribution), 'manifest carries OSM attribution');
let roads = 0, blds = 0, bad = 0, names = new Set(), real = 0;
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
    blds++; if (!b.g) real++;
    if (!(b.h > 0) || b.p.length < 6 || b.p.some((v) => !Number.isFinite(v))) bad++;
  }
}
ok(bad === 0, `all geometry finite and clipped to its chunk (bad=${bad})`);
ok(roads > 100, `roads: ${roads}`);
ok(blds > 50000 && real > 50000, `buildings: ${blds} (${real} real: official or OSM, ${blds - real} inferred)`);
for (const n of ['市政路', '文心路一段', '惠中路一段', '臺灣大道三段', '逢甲路', '文華路', '河南路二段', '南屯路二段', '萬和路一段', '公益路二段']) ok(names.has(n), `real road present: ${n}`);
ok(m.stats.officialBuildings > 50000 && m.stats.inferredBuildings === 0, `official footprints used (${m.stats.officialBuildings}), no inferred buildings`);
ok(m.sources?.[0]?.license?.includes('政府資料開放授權'), 'gov data source + license recorded');
ok(Math.abs(m.spawn.x) < H && Math.abs(m.spawn.z) < H, 'spawn inside region');
process.exit(fails ? 1 : 0);
