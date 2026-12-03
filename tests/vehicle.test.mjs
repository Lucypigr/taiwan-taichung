// Headless physics test for the vehicle + player controllers (runs Rapier in Node via Vite SSR loader).
import { createServer } from 'vite';
const server = await createServer({ server: { middlewareMode: true }, appType: 'custom', logLevel: 'error' });
const { Physics } = await server.ssrLoadModule('/src/physics.ts');
const { Vehicle } = await server.ssrLoadModule('/src/vehicle.ts');
let fails = 0;
const ok = (c, msg) => { console.log(c ? 'PASS' : 'FAIL', msg); if (!c) fails++; };
const dt = 1 / 60;
const run = (ph, car, inp, n) => { for (let i = 0; i < n; i++) { car.drive(inp, dt); car.step(dt); ph.world.step(); } };

const ph = await Physics.create(500);
const car = new Vehicle(ph, { x: 0, z: 0 }, 0, 0, false); // heading 0 => forward +z
run(ph, car, { throttle: 0, steer: 0, handbrake: true }, 120);
const y0 = car.position.y;
ok(y0 > 0.4 && y0 < 1.2 && !car.flipped, `settles on wheels (y=${y0.toFixed(2)})`);
run(ph, car, { throttle: 1, steer: 0, handbrake: false }, 300);
const p1 = car.position;
ok(p1.z > 20 && Math.abs(p1.x) < 3, `accelerates forward along heading (z=${p1.z.toFixed(1)}, x=${p1.x.toFixed(1)}, v=${car.speed.toFixed(1)} m/s)`);
const v1 = car.speed;
ok(v1 > 10 && v1 < 30, `reasonable speed after 5 s: ${(v1 * 3.6).toFixed(0)} km/h`);
run(ph, car, { throttle: 1, steer: 1, handbrake: false }, 90);
const h = car.heading;
ok(h > 0.3, `steer +1 (A key) turns left (heading ${h.toFixed(2)})`);
ok(!car.flipped, 'does not flip while turning at speed');
run(ph, car, { throttle: 0, steer: 0, handbrake: true }, 240);
ok(Math.abs(car.speed) < 1, `brakes to stop (v=${car.speed.toFixed(2)})`);
run(ph, car, { throttle: -1, steer: 0, handbrake: false }, 180);
ok(car.speed < -2, `reverses (v=${car.speed.toFixed(2)})`);

// collision with a wall
const ph2 = await Physics.create(500);
const { RAPIER } = await server.ssrLoadModule('/src/physics.ts');
const wall = ph2.world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
ph2.world.createCollider(RAPIER.ColliderDesc.cuboid(10, 5, 0.5).setTranslation(0, 5, 40), wall);
const car2 = new Vehicle(ph2, { x: 0, z: 0 }, 0, 0, false);
run(ph2, car2, { throttle: 1, steer: 0, handbrake: false }, 600);
ok(car2.position.z < 39.5, `stops at wall (z=${car2.position.z.toFixed(1)})`);

// player character controller: walks, cannot pass a wall, gravity works
const { Player } = await server.ssrLoadModule('/src/player.ts');
const THREE = await server.ssrLoadModule('three');
const pl = new Player(ph2, new THREE.Vector3(5, 3, 30));
const fakeInput = (keys) => ({ axis: (n, p) => (p.some((k) => keys.includes(k)) ? 1 : 0) - (n.some((k) => keys.includes(k)) ? 1 : 0), down: () => false, hit: () => false });
for (let i = 0; i < 400; i++) { pl.update(dt, fakeInput(['KeyW']), new THREE.Vector3(0, 0, 1)); ph2.world.step(); }
const pp = pl.position;
ok(Math.abs(pp.y) < 0.2, `player lands on ground (y=${pp.y.toFixed(2)})`);
ok(pp.z < 39.6 && pp.z > 38, `player blocked by wall (z=${pp.z.toFixed(2)})`);

await server.close();
process.exit(fails ? 1 : 0);
