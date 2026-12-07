// Headless test of the ambient traffic (cars, scooters, pedestrians) on the real road graph around the spawn point.
import { createServer } from 'vite';
import { readFileSync, existsSync } from 'node:fs';
const server = await createServer({ server: { middlewareMode: true }, appType: 'custom', logLevel: 'error' });
const THREE = await server.ssrLoadModule('three');
const { Physics } = await server.ssrLoadModule('/src/physics.ts');
const { Traffic } = await server.ssrLoadModule('/src/world/traffic.ts');
let fails = 0;
const ok = (c, msg) => { console.log(c ? 'PASS' : 'FAIL', msg); if (!c) fails++; };

const D = 'public/data/taichung', m = JSON.parse(readFileSync(`${D}/manifest.json`, 'utf8'));
const H = m.halfSize, CS = m.chunkSize, sp = m.spawn;
const chunks = new Map();
for (let cx = 0; cx < m.grid; cx++) for (let cz = 0; cz < m.grid; cz++) {
  const x0 = -H + cx * CS, z0 = -H + cz * CS, d = Math.hypot(Math.max(x0 - sp.x, 0, sp.x - x0 - CS), Math.max(z0 - sp.z, 0, sp.z - z0 - CS));
  const f = `${D}/chunks/${cx}_${cz}.json`;
  if (d < 450 && existsSync(f)) chunks.set(`${cx}_${cz}`, { data: JSON.parse(readFileSync(f, 'utf8')) });
}
const ph = await Physics.create(H);
const t = new Traffic(new THREE.Scene(), { chunks, chunkSize: CS, halfSize: H }, ph, { cars: 40, scooters: 30, peds: 50 });
const focus = new THREE.Vector3(sp.x, 0, sp.z), dt = 1 / 30;
for (let i = 0; i < 30 * 5; i++) t.update(dt, focus);
let c = t.counts;
ok(c[0] === 40 && c[1] === 30 && c[2] === 50, `agents spawned around the player: ${c[0]} cars, ${c[1]} scooters, ${c[2]} pedestrians`);
const start = new Map(t.agents.map((a) => [a, [a.x, a.z]]));
let minSig = 0;
for (let i = 0; i < 30 * 60; i++) { t.update(dt, focus); if (i % 30 === 0) minSig = Math.max(minSig, t.agents.filter((a) => a.sig && a.v < 0.2).length); }
const moved = [...start].filter(([a, p]) => t.agents.includes(a) ? Math.hypot(a.x - p[0], a.z - p[1]) > 20 : true).length;
ok(moved > start.size * 0.6, `agents travel (${moved}/${start.size} moved >20 m or left the area in 60 s)`);
const veh = t.agents.filter((a) => a.kind < 2);
ok(veh.filter((a) => a.wait > 10).length <= veh.length * 0.1, `no gridlock (${veh.filter((a) => a.wait > 10).length}/${veh.length} vehicles stuck >10 s)`);
ok(minSig > 0, `vehicles stop at red lights (up to ${minSig} waiting at once)`);
// right-hand traffic: on two-way roads vehicles keep right of the centre line; pedestrians walk outside the carriageway
const onEdge = t.agents.filter((a) => !a.conn);
const right = onEdge.filter((a) => a.kind < 2 && !(a.e.f & 4) && a.ghost <= 0 && a.nudge === 0);
ok(right.length > 10 && right.every((a) => a.off > 0), `vehicles keep to the right on two-way roads (${right.filter((a) => a.off > 0).length}/${right.length})`);
const walk = onEdge.filter((a) => a.kind === 2 && a.e.s > 0);
ok(walk.length > 5 && walk.every((a) => Math.abs(a.off) >= a.e.w / 2), `pedestrians stay on sidewalks (${walk.length} checked)`);
// a vehicle stops for an obstacle (the player) standing in its lane
const car = t.agents.find((a) => a.kind === 0 && !a.conn && a.v > 3);
if (car) {
  t.obstacles.push({ x: car.x + car.tx * 14, z: car.z + car.tz * 14, r: 0.45 });
  const ox = t.obstacles[0].x, oz = t.obstacles[0].z;
  for (let i = 0; i < 30 * 5; i++) t.update(dt, focus);
  const d = Math.hypot(car.x - ox, car.z - oz);
  ok(car.v < 0.5 && d > 2, `car brakes for the player in its lane (speed ${car.v.toFixed(1)} m/s, ${d.toFixed(1)} m away)`);
  t.obstacles.length = 0;
} else ok(false, 'found a moving car for the brake test');
await server.close();
process.exit(fails ? 1 : 0);
