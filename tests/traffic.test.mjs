// Headless test of the ambient traffic (cars, scooters, pedestrians) on the real road graph around the spawn point.
import { createServer } from 'vite';
import { readFileSync, existsSync } from 'node:fs';
const server = await createServer({ server: { middlewareMode: true }, appType: 'custom', logLevel: 'error' });
const THREE = await server.ssrLoadModule('three');
const { Physics } = await server.ssrLoadModule('/src/physics.ts');
const { Traffic, seedTraffic } = await server.ssrLoadModule('/src/world/traffic.ts');
const SEED = Number(process.env.SEED ?? 7); // deterministic run; SEED=n replays another
seedTraffic(SEED); console.log(`seed ${SEED}`);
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
// pedestrian activities: joggers, people on their phone, small groups standing and chatting
const act = { jog: new Set(), phone: new Set(), groups: new Set(), jogV: [], walkV: [], spread: 0, facing: 1, chatMoved: 0, phoneShown: 0, left: new Set() };
const watchPeds = () => {
  const P = t.agents.filter((a) => a.kind === 2 && !a.script);
  for (const a of P) {
    if (a.act === 1) act.jog.add(a); if (a.act === 2) act.phone.add(a);
    if (!a.conn && a.panic <= 0 && a.v > 0) (a.act === 1 ? act.jogV : a.act === 0 ? act.walkV : []).push(a.v);
    if (a.chat > 0 && a.grp) {
      act.groups.add(a.grp);
      if (a.v > 0) act.chatMoved++;
      const ms = P.filter((b) => b.grp === a.grp);
      for (const b of ms) act.spread = Math.max(act.spread, Math.hypot(a.x - b.x, a.z - b.z));
      if (ms.length > 1 && a.chatT > 1) { // after turning in: faces the middle of the group
        const dx = a.grp.cx - a.x, dz = a.grp.cz - a.z, l = Math.hypot(dx, dz);
        if (l > 0.2) act.facing = Math.min(act.facing, (Math.sin(a.yaw) * dx + Math.cos(a.yaw) * dz) / l);
      }
      a.chatT = (a.chatT ?? 0) + 10 * dt;
    } else if (a.chatT && a.v > 0.5) act.left.add(a); // walked off after the chat
  }
  act.phoneShown = Math.max(act.phoneShown, t.meshes.phone.count);
};
t.recklessT = 1e9; // no reckless drivers while checking that everyone else obeys the lights
for (let i = 0; i < 30 * 60; i++) {
  t.update(dt, focus);
  if (i % 30 === 0) minSig = Math.max(minSig, t.agents.filter((a) => a.sig && a.v < 0.2).length);
  if (i % 10 === 0) watchPeds();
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
const med = walk.filter((a) => a.e.f & 8);
ok(med.every((a) => a.off * a.dir > 0), `pedestrians on divided roads use the outer sidewalk, not the median (${med.length} checked)`);
// a vehicle stops for an obstacle (the player) standing in its lane
const car = t.agents.find((a) => a.kind === 0 && !a.conn && a.v > 3 && a.toLine > 30 && !a.police && !a.reckless && Math.hypot(a.x - focus.x, a.z - focus.z) < 220);
if (car) {
  const at = t.poseAt(car.e, car.dir, car.s + 14, car.off); // in its lane, 14 m ahead along the road
  t.obstacles.push({ x: at[0], z: at[1], r: 0.45 });
  const ox = t.obstacles[0].x, oz = t.obstacles[0].z;
  let vMin = 99, dMin = 99; const e0 = car.e;
  for (let i = 0; i < 30 * 6; i++) { t.update(dt, focus); vMin = Math.min(vMin, car.v); dMin = Math.min(dMin, Math.hypot(car.x - ox, car.z - oz)); }
  const lat = Math.abs((ox - car.x) * car.tz - (oz - car.z) * car.tx), how = vMin < 1.5 ? 'stops' : car.e !== e0 ? 'turns off' : 'changes lane';
  ok(dMin > 1.5 && (vMin < 1.5 || car.e !== e0 || lat > 1.6), `car never runs into the player in its lane: ${how} (min speed ${vMin.toFixed(1)}, closest ${dMin.toFixed(1)} m)`);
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
// a moving NPC vehicle that runs into a pedestrian shatters them too
{
  const pick = () => t.agents.find((a) => a.kind === 0 && !a.conn && a.v > 4 && Math.hypot(a.x - focus.x, a.z - focus.z) < 100);
  let car = pick();
  for (let i = 0; i < 30 * 20 && !car; i++) { ph.world.step(); t.update(dt, focus); car = pick(); }
  const p2 = t.agents.find((a) => a.kind === 2 && !a.conn);
  if (car && p2) {
    const before = t.stats.shattered;
    p2.x = car.x + car.tx * 1.8; p2.z = car.z + car.tz * 1.8;
    t.hits(0);
    ok(t.stats.shattered === before + 1 && !t.agents.includes(p2), `NPC car (${car.v.toFixed(1)} m/s) hitting a pedestrian shatters them`);
  } else ok(false, 'found an NPC car and a pedestrian for the NPC hit test');
}
// a car crashing into an NPC car: the NPC leaves traffic and becomes a physics body that takes the hit
{
  const { RAPIER } = await server.ssrLoadModule('/src/physics.ts');
  const npc = t.agents.find((a) => a.kind === 0 && !a.conn && a.v > 2 && a.toLine > 20 && !a.police && !a.reckless && Math.hypot(a.x - focus.x, a.z - focus.z) < 220 && !t.agents.some((b) => b !== a && b.kind < 2 && Math.hypot(b.x - a.x, b.z - a.z) < 12));
  if (npc) {
    const lead = npc.v * 0.5, sx = npc.x + npc.tz * 7 + npc.tx * lead, sz = npc.z - npc.tx * 7 + npc.tz * lead; // from its right side, aimed at where its doors will be
    const body = ph.world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(sx, 0.75, sz).setLinvel(-npc.tz * 14, 0, npc.tx * 14).setCcdEnabled(true));
    ph.world.createCollider(RAPIER.ColliderDesc.cuboid(0.88, 0.6, 2.1).setDensity(110).setCollisionGroups(0x0001ffff), body);
    body.setRotation({ x: 0, y: Math.sin(Math.atan2(-npc.tz, npc.tx) / 2), z: 0, w: Math.cos(Math.atan2(-npc.tz, npc.tx) / 2) }, true); // its local x = travel direction
    const crashes0 = t.stats.crashes;
    let w = null, v0 = null;
    for (let i = 0; i < 30 * 3; i++) {
      ph.world.step(); ph.world.step();
      const p = body.translation(), v = body.linvel(), q = body.rotation();
      const fx = 1 - 2 * (q.y * q.y + q.z * q.z), fz = 2 * (q.x * q.z - q.w * q.y), fl = Math.hypot(fx, fz) || 1;
      t.hitters.length = 0;
      if (v.x * v.x + v.z * v.z > 6) t.hitters.push({ x: p.x, z: p.z, tx: fx / fl, tz: fz / fl, vx: v.x, vz: v.z, hl: 2.2, hw: 0.95 });
      t.update(dt, focus);
      // the rammer may clip another vehicle on the way in: take the wreck that was spawned where the NPC was
      if (!w && !t.agents.includes(npc)) { w = t.wrecks.find((q) => { const a = q.body.translation(); return Math.hypot(a.x - npc.x, a.z - npc.z) < 1.5; }) ?? null; if (w) { const lv = w.body.linvel(); v0 = [lv.x, lv.z]; } }
    }
    t.hitters.length = 0;
    ok(t.stats.crashes > crashes0 && w && !t.agents.includes(npc), `rammed NPC car leaves traffic and becomes a physics wreck (${t.stats.crashes - crashes0} crash)`);
    if (w) {
      const lv = w.body.linvel(), wp = w.body.translation(), side = (wp.x - npc.x) * -npc.tz + (wp.z - npc.z) * npc.tx;
      ok(side > 0.8, `the wreck is shoved sideways by the impact (${side.toFixed(1)} m), the rammer slowed to ${Math.hypot(body.linvel().x, body.linvel().z).toFixed(1)} m/s`);
      const queued = t.agents.filter((a) => a.kind < 2 && !a.conn && Math.hypot(a.x - wp.x, a.z - wp.z) < 12 && a.v < 1).length;
      console.log(`     wreck at rest speed ${Math.hypot(lv.x, lv.z).toFixed(1)} m/s; ${queued} vehicles stopped behind it`);
    }
    ph.world.removeRigidBody(body);
  } else ok(false, 'found an NPC car for the crash test');
}
// now and then a reckless driver runs a red light or speeds; the police chase and pull it over
t.recklessT = 0;
let chased = false, caught = false, officer = false, pol = null;
for (let i = 0; i < 30 * 300 && !(caught && officer); i++) {
  ph.world.step(); t.update(dt, focus);
  if (!pol) pol = t.agents.find((a) => a.police && a.chase);
  chased ||= t.stats.chases > 0; caught ||= t.stats.caught > 0; officer ||= t.agents.some((a) => a.officer);
  if (i % 30 === 0 && pol) focus.set(pol.x, 0, pol.z); // follow the chase like a player would
  if (!t.agents.some((a) => a.reckless || (a.police && a.chase) || a.officer) && t.recklessT > 5 && !officer) { t.recklessT = 0; pol = null; } // a chase can also end in a crash: try again
}
ok(chased && caught && officer, `reckless driver → police chase → pulled over → officer walks up (${t.stats.reckless} reckless drivers, ${t.stats.crashes} crashes, ${t.stats.chases} chases, ${t.stats.redRuns} red-light runs, ${t.stats.caught} caught)`);
// pedestrian activities, watched during the 60 s run above; with only 50 pedestrians around one spot a seed can come up
// short, so walk the focus around the neighbourhood (new pedestrians spawn) until there is enough to judge
const enough = () => act.jog.size >= 2 && act.jogV.length > 30 && act.phone.size >= 5 && act.groups.size >= 1 && act.left.size >= 1;
for (let k = 0; k < 8 && !enough(); k++) {
  const ang = k * 2.4; focus.set(sp.x + Math.cos(ang) * 220, 0, sp.z + Math.sin(ang) * 220);
  for (let i = 0; i < 30 * 30; i++) { t.update(dt, focus); if (i % 10 === 0) watchPeds(); }
}
const mean = (l) => l.reduce((q, v) => q + v, 0) / Math.max(1, l.length);
ok(act.jog.size >= 2 && mean(act.jogV) > 2.2 && mean(act.jogV) > mean(act.walkV) * 1.7, `some pedestrians jog, clearly faster than walkers (${act.jog.size} joggers at ${mean(act.jogV).toFixed(1)} m/s vs ${mean(act.walkV).toFixed(1)} m/s)`);
ok(act.phone.size >= 5 && act.phoneShown >= 3, `some walk looking at their phone (${act.phone.size} phone users, up to ${act.phoneShown} phones in hand at once)`);
ok(act.groups.size >= 1 && act.chatMoved === 0 && act.spread < 1.6 && act.facing > 0.5, `small groups stand together chatting, facing each other (${act.groups.size} groups, ${act.spread.toFixed(2)} m apart at most, facing ≥ ${act.facing.toFixed(2)})`);
ok(act.left.size >= 1, `chatting groups break up and walk on (${act.left.size} walked off)`);
await server.close();
process.exit(fails ? 1 : 0);
