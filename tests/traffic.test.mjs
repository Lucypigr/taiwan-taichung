// Headless test of the ambient traffic (cars, scooters, pedestrians) on the real road graph around the spawn point.
import { createServer } from 'vite';
import { readFileSync, existsSync } from 'node:fs';
const server = await createServer({ server: { middlewareMode: true }, appType: 'custom', logLevel: 'error' });
const THREE = await server.ssrLoadModule('three');
const { Physics } = await server.ssrLoadModule('/src/physics.ts');
const { Traffic } = await server.ssrLoadModule('/src/world/traffic.ts');
const { signalClock, signalState } = await server.ssrLoadModule('/src/world/signals.ts');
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
ok(c[0] >= 38 && c[1] >= 28 && c[2] >= 48, `agents spawned around the player: ${c[0]} cars, ${c[1]} scooters, ${c[2]} pedestrians`);
const start = new Map(t.agents.map((a) => [a, [a.x, a.z]]));
let minSig = 0, entries = 0, redRuns = 0, crossings = 0, kerbWait = 0, unsafe = 0;
const inConn = new Set();
t.recklessT = 1e9; // no reckless drivers while checking that everyone else obeys the lights
for (let i = 0; i < 30 * 60; i++) {
  t.update(dt, focus);
  if (i % 30 === 0) minSig = Math.max(minSig, t.agents.filter((a) => a.sig && a.v < 0.2).length);
  for (const a of t.agents) {
    if (a.kind === 2 && !a.conn && a.crossWait > 0) kerbWait++;
    if (!a.conn) { inConn.delete(a); continue; }
    if (inConn.has(a)) continue;
    inConn.add(a);
    if (a.kind === 2) { if (a.conn.cross) crossings++; continue; }
    entries++;
    // entered on a light that has been red for a while (amber dilemma excluded)
    const e = a.conn.fromE, dir = a.conn.fromDir;
    if (t.signalAt(e, dir) === 2) {
      const x = dir > 0 ? e.p[e.p.length - 2] : e.p[0], z = dir > 0 ? e.p[e.p.length - 1] : e.p[1], g = (dir > 0 ? e.g & 8 : e.g & 2) ? 1 : 0;
      if (signalState(x, z, g, signalClock.t - 3) === 2 && a.ghost <= 0) redRuns++;
    }
  }
  // two vehicles overlapping inside the same junction = collision
  for (const [, l] of t.inJunction) for (const a of l) for (const b of l) if (a.id < b.id && a.kind < 2 && b.kind < 2 && a.ghost <= 0 && b.ghost <= 0 && Math.hypot(a.x - b.x, a.z - b.z) < (a.kind + b.kind === 0 ? 2.2 : 1.2)) unsafe++;
}
ok(entries > 100 && redRuns === 0, `lawful vehicles never enter on red (${redRuns} of ${entries} junction entries)`);
ok(unsafe < entries * 0.03, `vehicles don't drive into each other inside junctions (${unsafe} overlap-frames over ${entries} entries)`);
ok(crossings > 3 && kerbWait > 30, `pedestrians wait at the kerb and then cross (${crossings} crossings, ${kerbWait} waiting frames)`);
const moved = [...start].filter(([a, p]) => t.agents.includes(a) ? Math.hypot(a.x - p[0], a.z - p[1]) > 20 : true).length;
ok(moved > start.size * 0.6, `agents travel (${moved}/${start.size} moved >20 m or left the area in 60 s)`);
const veh = t.agents.filter((a) => a.kind < 2);
ok(veh.filter((a) => a.wait > 10).length <= veh.length * 0.1, `no gridlock (${veh.filter((a) => a.wait > 10).length}/${veh.length} vehicles stuck >10 s)`);
ok(minSig > 0, `vehicles stop at red lights (up to ${minSig} waiting at once)`);
// right-hand traffic: on two-way roads vehicles keep right of the centre line; pedestrians walk outside the carriageway
const onEdge = t.agents.filter((a) => !a.conn);
const right = onEdge.filter((a) => a.kind < 2 && !(a.e.f & 4) && a.ghost <= 0 && a.nudge === 0);
ok(right.length > 10 && right.every((a) => a.off > 0), `vehicles keep to the right on two-way roads (${right.filter((a) => a.off > 0).length}/${right.length})`);
const walk = onEdge.filter((a) => a.kind === 2 && a.e.s > 0 && a.nudge === 0 && !a.script && a.panic <= 0);
ok(walk.length > 5 && walk.every((a) => Math.abs(a.off) >= a.e.w / 2), `pedestrians stay on sidewalks (${walk.length} checked)`);
// a vehicle stops for an obstacle (the player) standing in its lane
const car = t.agents.find((a) => a.kind === 0 && !a.conn && a.v > 3 && a.toLine > 30 && !a.police && !a.reckless);
if (car) {
  const at = t.poseAt(car.e, car.dir, car.s + 14, car.off); // in its lane, 14 m ahead along the road
  t.obstacles.push({ x: at[0], z: at[1], r: 0.45 });
  const ox = t.obstacles[0].x, oz = t.obstacles[0].z;
  let vMin = 99, dMin = 99, latMax = 0;
  for (let i = 0; i < 30 * 5; i++) {
    t.update(dt, focus); vMin = Math.min(vMin, car.v); dMin = Math.min(dMin, Math.hypot(car.x - ox, car.z - oz));
    if (Math.hypot(car.x - ox, car.z - oz) < 8) latMax = Math.max(latMax, Math.abs((ox - car.x) * car.tz - (oz - car.z) * car.tx));
  }
  ok(dMin > 1.5 && (vMin < 0.3 || latMax > 1.6), `car never runs into the player in its lane: ${vMin < 0.3 ? 'stops' : 'changes lane'} (min speed ${vMin.toFixed(1)}, closest ${dMin.toFixed(1)} m)`);
  t.obstacles.length = 0;
} else ok(false, 'found a moving car for the brake test');
// a car hitting a pedestrian breaks them into physics debris
const ped = t.agents.find((a) => a.kind === 2 && !a.conn);
if (ped) {
  const before = t.stats.shattered;
  t.hitters.push({ x: ped.x - ped.tz * 0.5, z: ped.z + ped.tx * 0.5, tx: ped.tz, tz: -ped.tx, vx: ped.tz * 12, vz: -ped.tx * 12, hl: 2.2, hw: 0.95 });
  t.update(dt, focus); t.hitters.length = 0;
  const pieces = t.debris.slice(-9);
  ok(t.stats.shattered >= before + 1 && !t.agents.includes(ped) && pieces.length === 9, `hit pedestrian shatters into ${pieces.length} pieces (${t.stats.shattered - before} hit, removed ${!t.agents.includes(ped)})`);
  const v0 = pieces.map((d) => d.body.linvel());
  ok(v0.every((v) => v.y > 0) && v0.reduce((s, v) => s + Math.hypot(v.x, v.z), 0) / 9 > 6, 'pieces fly off with the car\'s momentum');
  for (let i = 0; i < 30 * 4; i++) { ph.world.step(); t.update(dt, focus); }
  const ys = pieces.map((d) => d.body.translation().y);
  ok(ys.every((y) => y > -0.5 && y < 3) && [...ys].sort((a, b) => a - b)[4] < 0.8, `pieces land on the ground and stay physical (heights ${ys.map((y) => y.toFixed(2)).join(' ')})`);
} else ok(false, 'found a pedestrian for the hit test');
// now and then a reckless driver runs a red light or speeds; the police chase and pull it over
t.recklessT = 0;
let chased = false, caught = false, officer = false, pol = null;
for (let i = 0; i < 30 * 300 && !(caught && officer); i++) {
  ph.world.step(); t.update(dt, focus);
  if (!pol) pol = t.agents.find((a) => a.police && a.chase);
  chased ||= t.stats.chases > 0; caught ||= t.stats.caught > 0; officer ||= t.agents.some((a) => a.officer);
  if (i % 30 === 0 && pol) focus.set(pol.x, 0, pol.z); // follow the chase like a player would
  if (!t.agents.some((a) => a.reckless || (a.police && a.chase)) && t.recklessT > 5 && !caught) { t.recklessT = 0; pol = null; }
}
ok(chased && caught && officer, `reckless driver → police chase → pulled over → officer walks up (${t.stats.reckless} reckless drivers, ${t.stats.chases} chases, ${t.stats.redRuns} red-light runs, ${t.stats.caught} caught)`);
await server.close();
process.exit(fails ? 1 : 0);
