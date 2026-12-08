import * as THREE from 'three';
import { GeoBuilder, col } from './builder';
import { propGeos } from './props';
import type { ChunkManager } from './chunkManager';
import type { NetEdge } from './types';
import { RAPIER, type Physics } from '../physics';
import { signalClock, signalState, greenLeft } from './signals';

/**
 * Ambient traffic and pedestrians on the real road graph (ChunkData.nt, built by scripts/build-map.mjs).
 *
 * Vehicles keep to the right-hand lanes, follow the vehicle ahead, stop at red lights (the same clock drives the lamps)
 * and only enter a junction when their path through it is clear: at unsignalled junctions the bigger road has priority,
 * at a green light left turns wait for oncoming traffic. Now and then a reckless driver speeds, weaves and runs red
 * lights; a police car then follows its route with flashing lights, pulls it over and an officer walks up to it.
 * Pedestrians walk the sidewalks, turn corners without crossing, cross at junctions only on the walk phase (or when no
 * car is coming), step aside for each other and sometimes pause. Some jog, some walk looking at their phone, and small
 * groups stand on wide sidewalks chatting before they walk on. A car hitting a pedestrian breaks them into physics
 * pieces. Agents exist only around the player; the nearest get kinematic colliders.
 */

/** Random source for the simulation; tests seed it so a run can be replayed exactly. */
let rand = Math.random;
export function seedTraffic(seed: number) {
  let a = seed >>> 0 || 1;
  rand = () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

const F_CAR = 1, F_PED = 2, F_ONEWAY = 4, F_NO_LEFT = 8, F_PARKING = 16, F_NO_RIGHT = 32;
const enum Kind { Car = 0, Scooter = 1, Ped = 2 }
/** Collision groups: traffic bodies (camera / wheel rays skip them); pedestrians only block the player on foot. */
export const GROUP_TRAFFIC = 0x0002ffff, GROUP_PED = 0x00040008;

interface Edge {
  i: number; a: number; b: number; p: number[]; cum: number[]; L: number;
  w: number; s: number; k: number; f: number; g: number; ra: number; rb: number;
}
interface Curve { p0: number[]; c: number[]; p1: number[]; len: number; pts: number[] }
interface Plan { e: Edge; dir: 1 | -1; s0: number; off1: number; side: 1 | -1; node: number; curve: Curve; turn: number; cross: boolean; fromE: Edge; fromDir: 1 | -1 }
interface Script { pts: number[][]; i: number; hold: number; holdAt: number }
/** a few pedestrians standing together on the sidewalk, talking */
interface ChatGroup { cx: number; cz: number; seed: number; n: number }
/** what a pedestrian is doing while walking: an ordinary walk, a jog, or walking while looking at their phone */
const WALK = 0, JOG = 1, PHONE = 2;
interface Agent {
  kind: Kind; e: Edge; dir: 1 | -1; s: number; seg: number; lane: number; side: 1 | -1;
  v: number; vmax: number; off: number; nudge: number; nudgeT: number;
  plan: Plan | null; conn: (Plan & { t: number }) | null; toLine: number;
  x: number; z: number; tx: number; tz: number; yaw: number;
  color: number; color2: number; scale: number; phase: number; wait: number; id: number; sig: boolean; ghost: number;
  // vehicles
  reckless: boolean; police: boolean; chase: Agent | null; route: { e: Edge; dir: 1 | -1 }[]; trail: { e: Edge; dir: 1 | -1 }[];
  pulled: number; weaveT: number; badT: number; lights: boolean; committed: boolean; stuck: number;
  // pedestrians
  idle: number; idleAt: number; panic: number; crossWait: number; script: Script | null; officer: boolean;
  act: number; chat: number; grp: ChatGroup | null; gi: number;
}

const SPEED = [7, 7, 8, 11, 12, 14, 16]; // m/s by road rank (residential … trunk)
const CAR_HALF = 2.2, SC_HALF = 0.95;

const SHIRTS = ['#f2f2f2', '#2b2d31', '#1f3a5f', '#8d939a', '#b8312f', '#d9c9a8', '#8fb3d9', '#e7a3b5', '#4f7a52', '#f0d264', '#ffffff', '#3d4a6b'].map((c) => new THREE.Color(c));
const JOG_SHIRTS = ['#ff5a3c', '#2fd0c0', '#f4e04d', '#ff7fb0', '#3f8cff', '#9be15d', '#ffffff', '#202226'].map((c) => new THREE.Color(c));
const JOG_PANTS = ['#16181c', '#23262e', '#3a3f4a'].map((c) => new THREE.Color(c));
const PANTS = ['#2f3d55', '#1d1f22', '#bfa982', '#5b5f66', '#3a4f70', '#e8e4da'].map((c) => new THREE.Color(c));
const HELMETS = ['#f4f4f4', '#d6332f', '#2659a8', '#f2c230', '#1e1e1e', '#e88fb0', '#7fb3d5'].map((c) => new THREE.Color(c));
const CARS = ['#f2f2f2', '#f2f2f2', '#f2f2f2', '#c9ccd0', '#9aa0a6', '#3a3d42', '#1f2124', '#e9e6df', '#7d2a2a', '#26466d', '#f2c230'].map((c) => new THREE.Color(c)); // #f2c230 = taxi
const SCOOTERS = ['#e8e8e8', '#c43b3b', '#3a6fb7', '#2b2b2b', '#e6c229', '#9fb7a6', '#d7d2c8'].map((c) => new THREE.Color(c));
const WHITE = new THREE.Color('#ffffff'), OFFICER = new THREE.Color('#22345e'), OFFICER_PANTS = new THREE.Color('#1b1d22'), SKIN = new THREE.Color('#e2b892');
const RED_ON = new THREE.Color('#ff2020'), BLUE_ON = new THREE.Color('#2a5bff'), LIGHT_OFF = new THREE.Color('#3a3a3a');

function geos() {
  const white = col('#ffffff'), skin = col('#e2b892'), hair = col('#1d1a18'), pants = col('#2b3140'), shoe = col('#262626'), blue = col('#1f4fb8');
  // pedestrian: torso (tinted shirt), head (fixed), one arm pivoted at the shoulder and one leg at the hip (2 instances each)
  const pedShirt = new GeoBuilder(); pedShirt.box(0, 1.17, 0, 0.21, 0.3, 0.12, 0, white);
  // head pivots at the neck (y 1.48) so it can look down at a phone or nod
  const pedHead = new GeoBuilder(); pedHead.box(0, 0.14, 0, 0.12, 0.14, 0.12, 0, skin); pedHead.box(0, 0.29, -0.01, 0.13, 0.05, 0.13, 0, hair);
  pedHead.box(0, 0.17, -0.115, 0.13, 0.1, 0.02, 0, hair); // hair at the back, eyes in front: you can tell which way someone faces
  pedHead.box(-0.048, 0.16, 0.121, 0.02, 0.017, 0.004, 0, col('#1a1716')); pedHead.box(0.048, 0.16, 0.121, 0.02, 0.017, 0.004, 0, col('#1a1716'));
  // phone held in the hand: dark body, screen on the -z face (toward the holder once tilted up)
  const phone = new GeoBuilder(); phone.box(0, 0, 0, 0.045, 0.09, 0.008, 0, col('#151517')); // a little oversized so it reads at a distance
  const phoneScr = new GeoBuilder(); phoneScr.box(0, 0.005, -0.0085, 0.039, 0.076, 0.001, 0, col('#bfe3ff'));
  const arm = new GeoBuilder(); arm.box(0, -0.25, 0, 0.06, 0.25, 0.07, 0, white); arm.box(0, -0.54, 0, 0.05, 0.05, 0.05, 0, skin.clone().multiplyScalar(1));
  const leg = new GeoBuilder(); leg.box(0, -0.42, 0, 0.085, 0.42, 0.1, 0, white); leg.box(0, -0.84, 0.04, 0.085, 0.04, 0.14, 0, shoe);
  // scooter rider, sitting (+z forward): shirt (tinted), helmet (tinted), face/hands/legs (fixed)
  const rShirt = new GeoBuilder();
  rShirt.box(0, 1.32, -0.22, 0.2, 0.28, 0.12, 0, white);
  rShirt.box(-0.2, 1.3, 0.16, 0.055, 0.055, 0.32, 0, white); rShirt.box(0.2, 1.3, 0.16, 0.055, 0.055, 0.32, 0, white);
  const rHelmet = new GeoBuilder(); rHelmet.box(0, 1.85, -0.2, 0.15, 0.12, 0.16, 0, white);
  const rFixed = new GeoBuilder();
  rFixed.box(0, 1.72, -0.16, 0.11, 0.1, 0.11, 0, skin);
  rFixed.box(-0.12, 1.02, -0.02, 0.08, 0.08, 0.24, 0, pants); rFixed.box(0.12, 1.02, -0.02, 0.08, 0.08, 0.24, 0, pants);
  rFixed.box(-0.12, 0.78, 0.2, 0.07, 0.22, 0.07, 0, pants); rFixed.box(0.12, 0.78, 0.2, 0.07, 0.22, 0.07, 0, pants);
  rFixed.box(-0.2, 1.3, 0.5, 0.05, 0.05, 0.05, 0, skin); rFixed.box(0.2, 1.3, 0.5, 0.05, 0.05, 0.05, 0, skin);
  // police car extras: blue side stripes + roof light bar (red left, blue right)
  const stripe = new GeoBuilder(); stripe.box(0.89, 0.66, 0, 0.012, 0.09, 1.9, 0, blue); stripe.box(-0.89, 0.66, 0, 0.012, 0.09, 1.9, 0, blue);
  stripe.box(0, 1.6, -0.2, 0.62, 0.05, 0.14, 0, col('#2a2a2a'));
  const lbRed = new GeoBuilder(); lbRed.box(-0.3, 1.7, -0.2, 0.28, 0.07, 0.12, 0, white);
  const lbBlue = new GeoBuilder(); lbBlue.box(0.3, 1.7, -0.2, 0.28, 0.07, 0.12, 0, white);
  return { pedShirt: pedShirt.build(), pedHead: pedHead.build(), phone: phone.build(), phoneScr: phoneScr.build(), arm: arm.build(), leg: leg.build(), rShirt: rShirt.build(), rHelmet: rHelmet.build(), rFixed: rFixed.build(), stripe: stripe.build(), lbRed: lbRed.build(), lbBlue: lbBlue.build() };
}

function makeEdge(n: NetEdge): Edge {
  const cum = [0]; let L = 0;
  for (let i = 2; i < n.p.length; i += 2) cum.push(L += Math.hypot(n.p[i] - n.p[i - 2], n.p[i + 1] - n.p[i - 1]));
  return { i: n.i, a: n.a, b: n.b, p: n.p, cum, L: Math.max(L, 0.01), w: n.w, s: n.s, k: n.k, f: n.f, g: n.g ?? 0, ra: n.ra ?? 0, rb: n.rb ?? 0 };
}
const endXZ = (e: Edge, dir: 1 | -1) => (dir > 0 ? [e.p[e.p.length - 2], e.p[e.p.length - 1]] : [e.p[0], e.p[1]]);
function curve(p0: number[], t0: number[], p1: number[], t1: number[], straight = false): Curve {
  // control point where the two lanes meet (falls back to the midpoint for straight-through, U-turns and crossings)
  const mx = (p0[0] + p1[0]) / 2, mz = (p0[1] + p1[1]) / 2; let cx = mx, cz = mz;
  const den = t0[0] * t1[1] - t0[1] * t1[0];
  if (!straight && Math.abs(den) > 0.25) {
    const t = ((p1[0] - p0[0]) * t1[1] - (p1[1] - p0[1]) * t1[0]) / den, qx = p0[0] + t0[0] * t, qz = p0[1] + t0[1] * t;
    if (t > 0 && Math.hypot(qx - mx, qz - mz) < 30) { cx = qx; cz = qz; }
  }
  const pts: number[] = [];
  for (let i = 0; i <= 12; i++) { const t = i / 12, u = 1 - t; pts.push(u * u * p0[0] + 2 * u * t * cx + t * t * p1[0], u * u * p0[1] + 2 * u * t * cz + t * t * p1[1]); }
  let len = 0; for (let i = 2; i < pts.length; i += 2) len += Math.hypot(pts[i] - pts[i - 2], pts[i + 1] - pts[i - 1]);
  return { p0: [p0[0], p0[1]], c: [cx, cz], p1: [p1[0], p1[1]], len: Math.max(0.01, len), pts };
}
function conflict(a: Curve, b: Curve, d = 2.1, bFrom = 0) {
  const j0 = Math.max(0, Math.floor((bFrom / b.len) * 12) - 1) * 2;
  for (let i = 0; i < a.pts.length; i += 2) for (let j = j0; j < b.pts.length; j += 2) if (Math.abs(a.pts[i] - b.pts[j]) < d && Math.abs(a.pts[i + 1] - b.pts[j + 1]) < d && Math.hypot(a.pts[i] - b.pts[j], a.pts[i + 1] - b.pts[j + 1]) < d) return true;
  return false;
}

interface Debris { body: RAPIER.RigidBody; mesh: THREE.Mesh; t: number }
interface Wreck { body: RAPIER.RigidBody; mesh: THREE.Object3D; t: number; hl: number; hw: number }
interface Box { x: number; z: number; tx: number; tz: number; vx: number; vz: number; hl: number; hw: number }
/** 2D oriented-box overlap (separating axes). */
function boxesOverlap(a: Box, b: Box, ta: number, tb: number, pad: number) {
  const ax = a.x + a.vx * ta, az = a.z + a.vz * ta, bx = b.x + b.vx * tb, bz = b.z + b.vz * tb, dx = bx - ax, dz = bz - az;
  for (const [ux, uz] of [[a.tx, a.tz], [a.tz, -a.tx], [b.tx, b.tz], [b.tz, -b.tx]]) {
    const ra = a.hl * Math.abs(a.tx * ux + a.tz * uz) + a.hw * Math.abs(a.tz * ux - a.tx * uz);
    const rb = b.hl * Math.abs(b.tx * ux + b.tz * uz) + b.hw * Math.abs(b.tz * ux - b.tx * uz);
    if (Math.abs(dx * ux + dz * uz) > ra + rb + pad) return false;
  }
  return true;
}
export interface Hitter { x: number; z: number; tx: number; tz: number; vx: number; vz: number; hl: number; hw: number }

export class Traffic {
  agents: Agent[] = [];
  /** player + player vehicles: traffic stops for them (set by main every frame) */
  obstacles: { x: number; z: number; r: number }[] = [];
  /** moving player vehicles that can hit pedestrians (set by main every frame) */
  hitters: Hitter[] = [];
  stats = { shattered: 0, crashes: 0, reckless: 0, chases: 0, caught: 0, redRuns: 0 };
  /** latest notable event for the HUD */
  message = ''; messageT = 0;
  private edges = new Map<number, Edge>();
  private nodeEdges = new Map<number, Edge[]>();
  private byChunk = new Map<string, Edge[]>();
  private seen = new Set<string>();
  private group = new THREE.Group();
  private meshes: Record<'car' | 'scooter' | 'rShirt' | 'rHelmet' | 'rFixed' | 'pedShirt' | 'pedHead' | 'arm' | 'leg' | 'phone' | 'phoneScr' | 'stripe' | 'lbRed' | 'lbBlue', THREE.InstancedMesh>;
  private age = 0; private scanT = 0; private nextId = 1; private recklessT = 40 + rand() * 40;
  private o = new THREE.Object3D(); private hand = new THREE.Vector3();
  private target: Record<Kind, number>;
  private pools: { body: RAPIER.RigidBody; col: RAPIER.Collider; agent: Agent | null; kind: Kind }[] = [];
  private inJunction = new Map<number, Agent[]>();
  private approaching = new Map<number, Agent[]>();
  private debris: Debris[] = [];
  /** vehicles knocked out of traffic by a crash: dynamic rigid bodies until they are cleared away */
  wrecks: Wreck[] = [];
  private obsAll: { x: number; z: number; r: number }[] = [];
  private g: ReturnType<typeof geos>; private pg: ReturnType<typeof propGeos>;
  private vehMats = new Map<string, THREE.MeshLambertMaterial>();
  private boxGeos = new Map<string, THREE.BoxGeometry>();
  private boxMats = new Map<string, THREE.MeshLambertMaterial>();
  private focus = { x: 0, z: 0 };

  constructor(scene: THREE.Scene, private chunks: Pick<ChunkManager, 'chunks' | 'chunkSize' | 'halfSize'>, private physics: Physics, opts: { cars: number; scooters: number; peds: number }) {
    this.target = { [Kind.Car]: opts.cars, [Kind.Scooter]: opts.scooters, [Kind.Ped]: opts.peds } as Record<Kind, number>;
    const g = (this.g = geos()), pg = (this.pg = propGeos()), mat = new THREE.MeshLambertMaterial({ vertexColors: true }), glow = new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: false });
    const nP = opts.peds + 4, nC = opts.cars + 2; // peds: + a chat group spilling over the target, + an officer
    const mk = (geo: THREE.BufferGeometry, n: number, m0: THREE.Material = mat, shadow = true) => {
      const m = new THREE.InstancedMesh(geo, m0, Math.max(1, n));
      m.count = 0; m.frustumCulled = false; m.castShadow = shadow; m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      m.setColorAt(0, WHITE); this.group.add(m); return m;
    };
    this.meshes = {
      car: mk(pg.car, nC), scooter: mk(pg.scooter, opts.scooters), rShirt: mk(g.rShirt, opts.scooters), rHelmet: mk(g.rHelmet, opts.scooters), rFixed: mk(g.rFixed, opts.scooters),
      pedShirt: mk(g.pedShirt, nP), pedHead: mk(g.pedHead, nP), arm: mk(g.arm, nP * 2), leg: mk(g.leg, nP * 2),
      phone: mk(g.phone, nP, mat, false), phoneScr: mk(g.phoneScr, nP, glow, false),
      stripe: mk(g.stripe, 2, mat, false), lbRed: mk(g.lbRed, 2, glow, false), lbBlue: mk(g.lbBlue, 2, glow, false),
    };
    this.group.name = 'traffic';
    scene.add(this.group);
    // kinematic colliders for the agents closest to the player: cars and scooters push back on the player's car,
    // pedestrians only block the player on foot (a car drives into them and they break apart instead)
    const w = physics.world;
    const add = (kind: Kind, n: number, groups: number, desc: () => RAPIER.ColliderDesc) => {
      for (let i = 0; i < n; i++) {
        const body = w.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(0, -50 - i, 0));
        const c = w.createCollider(desc().setCollisionGroups(groups), body); c.setEnabled(false);
        this.pools.push({ body, col: c, agent: null, kind });
      }
    };
    add(Kind.Car, 10, GROUP_TRAFFIC, () => RAPIER.ColliderDesc.cuboid(0.88, 0.7, 2.15).setTranslation(0, 0.75, 0));
    add(Kind.Scooter, 8, GROUP_TRAFFIC, () => RAPIER.ColliderDesc.cuboid(0.35, 0.65, 0.9).setTranslation(0, 0.7, 0));
    add(Kind.Ped, 12, GROUP_PED, () => RAPIER.ColliderDesc.capsule(0.5, 0.28).setTranslation(0, 0.85, 0));
  }

  get counts() { const c = [0, 0, 0]; for (const a of this.agents) c[a.kind]++; return c; }
  private say(msg: string, x: number, z: number) { if (Math.hypot(x - this.focus.x, z - this.focus.z) < 320) { this.message = msg; this.messageT = 6; } }

  // ---------------- network ----------------
  private scan() {
    for (const [key, ch] of this.chunks.chunks) {
      if (this.seen.has(key)) continue;
      this.seen.add(key);
      const list: Edge[] = [];
      for (const n of ch.data.nt ?? []) {
        let e = this.edges.get(n.i);
        if (!e) {
          e = makeEdge(n); this.edges.set(n.i, e);
          for (const k of e.a === e.b ? [e.a] : [e.a, e.b]) { const l = this.nodeEdges.get(k); if (l) l.push(e); else this.nodeEdges.set(k, [e]); }
        }
        list.push(e);
      }
      this.byChunk.set(key, list);
    }
  }

  /** Point and unit tangent at distance s along e in travel direction dir, with lateral offset (right = +). */
  private pose(a: Agent, e: Edge, dir: 1 | -1, s: number, off: number, out: number[]) {
    const u = dir > 0 ? s : e.L - s, n = e.cum.length;
    let i = Math.min(Math.max(a.seg, 0), n - 2);
    while (i < n - 2 && e.cum[i + 1] < u) i++;
    while (i > 0 && e.cum[i] > u) i--;
    a.seg = i;
    const ax = e.p[i * 2], az = e.p[i * 2 + 1], bx = e.p[i * 2 + 2], bz = e.p[i * 2 + 3];
    const sl = e.cum[i + 1] - e.cum[i] || 1e-6, t = Math.min(1, Math.max(0, (u - e.cum[i]) / sl));
    let tx = (bx - ax) / sl, tz = (bz - az) / sl; if (dir < 0) { tx = -tx; tz = -tz; }
    out[0] = ax + (bx - ax) * t - tz * off; out[1] = az + (bz - az) * t + tx * off; out[2] = tx; out[3] = tz;
    return out;
  }
  private poseAt(e: Edge, dir: 1 | -1, s: number, off: number) { const tmp = { seg: dir > 0 ? 0 : e.cum.length - 2 } as Agent; return this.pose(tmp, e, dir, s, off, [0, 0, 0, 0]); }

  private laneOff(e: Edge, a: Agent, dir: 1 | -1, side = a.side) {
    if (a.kind === Kind.Ped) {
      const abs = side * dir; // side relative to the edge's own direction
      if ((abs < 0 && e.f & F_NO_LEFT) || (abs > 0 && e.f & F_NO_RIGHT)) side = -side as 1 | -1; // no sidewalk there (median, slow lane, another road)
      // walking line beyond the kerb hedge on wide sidewalks (matches walkOff in scripts/build-map.mjs)
      return e.s > 0 ? side * (e.s >= 3 ? e.w / 2 + 1.65 + (e.s - 1.65) * 0.5 : e.w / 2 + Math.max(0.55, e.s * 0.55)) : side * Math.min(0.7, e.w * 0.25);
    }
    if (a.pulled > 0 || (a.police && a.chase && a.chase.pulled > 0)) return (e.f & F_ONEWAY ? e.w / 2 : Math.max(1.3, e.w / 2 - (e.f & F_PARKING ? 2 : 0.3))) - 1.1; // pulled over at the kerb
    if (e.f & F_ONEWAY) {
      if (a.kind === Kind.Scooter) return e.w / 2 - 0.75;
      const n = Math.max(1, Math.round(e.w / 3.3)), k = Math.min(n - 1, Math.floor(a.lane * n));
      return -e.w / 2 + ((k + 0.5) * e.w) / n;
    }
    const usable = Math.max(1.3, e.w / 2 - (e.f & F_PARKING ? 2.0 : 0.3));
    if (a.kind === Kind.Scooter) return Math.max(0.8, usable - 0.55);
    const n = Math.max(1, Math.round(usable / 3.2)), k = Math.min(n - 1, Math.floor(a.lane * n));
    return ((k + 0.5) * usable) / n;
  }
  private laneFree(a: Agent, lane: number) {
    const off = this.laneOff(a.e, { ...a, lane }, a.dir);
    if (Math.abs(off - a.off) < 0.5) return false;
    return !this.agents.some((b) => b !== a && b.kind !== Kind.Ped && !b.conn && b.e === a.e && b.dir === a.dir && Math.abs(b.s - a.s) < 9 + Math.abs(a.v - b.v) * 1.5 && Math.abs(b.off - off) < 1.8);
  }
  /** No oncoming vehicle on this stretch for the next ~45 m (before pulling out to pass). */
  private oncomingClear(a: Agent) {
    if (a.e.f & F_ONEWAY) return true;
    return !this.agents.some((b) => b.kind !== Kind.Ped && b.tx * a.tx + b.tz * a.tz < -0.5 && Math.abs(b.x - a.x) < 50 && Math.abs(b.z - a.z) < 50 &&
      (b.x - a.x) * a.tx + (b.z - a.z) * a.tz > -3 && (b.x - a.x) * a.tx + (b.z - a.z) * a.tz < 45 && Math.abs((b.x - a.x) * a.tz - (b.z - a.z) * a.tx) < 7);
  }
  private multiLane(a: Agent) { return a.kind === Kind.Car && (a.e.f & F_ONEWAY ? a.e.w > 6 : a.e.w / 2 - (a.e.f & F_PARKING ? 2 : 0.3) > 4.6); }

  private trims(e: Edge, a: Agent, dir: 1 | -1) {
    const f = a.kind === Kind.Ped ? 0.45 : 1, pad = a.kind === Kind.Ped ? 0 : 1.5;
    let t0 = (dir > 0 ? e.ra : e.rb), t1 = (dir > 0 ? e.rb : e.ra);
    t0 = t0 ? t0 * f + pad : 0; t1 = t1 ? t1 * f + pad : 0;
    const max = Math.max(0, e.L - 1);
    if (t0 + t1 > max) { const k = max / (t0 + t1 || 1); t0 *= k; t1 *= k; }
    return [t0, e.L - t1];
  }

  private canUse(e: Edge, a: Agent, node: number) {
    if (a.kind === Kind.Ped) return (e.f & F_PED) !== 0;
    return (e.f & F_CAR) !== 0 && (!(e.f & F_ONEWAY) || e.a === node) && e.w >= (a.kind === Kind.Car ? 5 : 3.5);
  }

  /** Signal state for the approach the agent is on: -1 none, 0 green, 1 amber, 2 red. */
  private signalAt(e: Edge, dir: 1 | -1) {
    const g = e.g, end = dir > 0 ? 4 : 1, start = dir > 0 ? 1 : 4;
    if (!(g & end) || (e.L < 35 && g & start)) return -1; // short links inside divided junctions: one stop only
    const [x, z] = endXZ(e, dir);
    return signalState(x, z, (dir > 0 ? g & 8 : g & 2) ? 1 : 0);
  }

  /** Choose the way on at the end of the current edge and the curve through the junction. */
  private makePlan(a: Agent, avoidCross = false): Plan | null {
    const node = a.dir > 0 ? a.e.b : a.e.a, list = this.nodeEdges.get(node) ?? [];
    const [, t1] = this.trims(a.e, a, a.dir), p0 = this.poseAt(a.e, a.dir, t1, a.kind === Kind.Ped ? this.laneOff(a.e, a, a.dir) : a.off);
    let total = 0; const c: (Plan & { w: number })[] = [];
    const consider = (e: Edge, dir: 1 | -1, uturn: boolean) => {
      const sides: (1 | -1)[] = a.kind === Kind.Ped ? [1, -1] : [a.side];
      for (const side of sides) {
        const [s0] = this.trims(e, a, dir), off1 = this.laneOff(e, a, dir, side), p1 = this.poseAt(e, dir, s0, off1);
        const gapLen = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
        const cross = a.kind === Kind.Ped && gapLen > 4.5 && (e.f & F_CAR || a.e.f & F_CAR) !== 0;
        if (cross) { // cross one road at a time, never diagonally through the middle of the junction
          const [nx, nz] = endXZ(a.e, a.dir), sx = p1[0] - p0[0], sz = p1[1] - p0[1], t = Math.max(0, Math.min(1, ((nx - p0[0]) * sx + (nz - p0[1]) * sz) / (gapLen * gapLen)));
          if (Math.hypot(p0[0] + sx * t - nx, p0[1] + sz * t - nz) < Math.max(2.5, gapLen * 0.22)) continue;
        }
        const cos = p0[2] * p1[2] + p0[3] * p1[3], turn = Math.abs(cos) > 0.85 && cos > 0 ? 0 : Math.sign(p0[2] * p1[3] - p0[3] * p1[2]);
        let w = uturn ? 0.08 : cos > 0.7 ? 4 : cos > -0.4 ? 1.3 : 0.12;
        if (a.kind !== Kind.Ped) w *= 1 + e.k * 0.6;
        else { if (cross) w *= avoidCross ? 0.01 : gapLen > 16 ? 0.08 : 0.45; if (a.kind === Kind.Ped && gapLen > 25) continue; }
        c.push({ e, dir, s0, off1, side, node, curve: curve(p0, [p0[2], p0[3]], p1, [p1[2], p1[3]], cross || uturn), turn: uturn ? 2 : turn, cross, fromE: a.e, fromDir: a.dir, w });
        total += w;
      }
    };
    for (const e of list) {
      if (e === a.e || e.a === e.b || !this.canUse(e, a, node)) continue;
      consider(e, e.a === node ? 1 : -1, false);
    }
    if (!c.length || (a.kind === Kind.Ped && avoidCross && c.every((x) => x.cross))) {
      if (a.kind === Kind.Ped || !(a.e.f & F_ONEWAY)) consider(a.e, (-a.dir) as 1 | -1, true); // dead end: turn around
    }
    if (a.police && a.chase && a.route.length) { // follow the violator's route
      const r = a.route[0], m = c.find((x) => x.e === r.e && x.dir === r.dir);
      if (m) { a.route.shift(); return m; }
    }
    if (a.police && a.chase && c.length) { // lost the route: head toward the violator
      a.route = [];
      let best = c[0], bd = Infinity;
      for (const x of c) { const d = Math.hypot(x.curve.p1[0] - a.chase.x, x.curve.p1[1] - a.chase.z) - (x.turn === 2 ? -50 : 0); if (d < bd) { bd = d; best = x; } }
      return best;
    }
    if (!c.length) return null;
    let r = rand() * total;
    for (const x of c) { r -= x.w; if (r <= 0) return x; }
    return c[c.length - 1];
  }

  /** True when the vehicle has to wait at the stop line before entering the junction. */
  private mustYield(a: Agent, sig: number) {
    const P = a.plan!;
    for (const b of this.agents) // no room on the exit: don't block the junction
      if (b !== a && b.kind !== Kind.Ped && !b.conn && b.e === P.e && b.dir === P.dir && b.s < P.s0 + (b.kind === Kind.Car ? 5 : 3) && Math.abs(b.off - P.off1) < 2.2) return true;
    const sameLane = (c: Curve) => Math.abs(c.p0[0] - P.curve.p0[0]) + Math.abs(c.p0[1] - P.curve.p0[1]) < 1.8; // queue behind it instead
    for (const b of this.inJunction.get(P.node) ?? []) {
      if (b === a || !b.conn || (b.conn.fromE === P.fromE && b.conn.fromDir === P.fromDir && sameLane(b.conn.curve))) continue;
      if (conflict(P.curve, b.conn.curve, b.kind === Kind.Ped ? 1.6 : a.kind === Kind.Car && b.kind === Kind.Car ? 2.4 : 1.9, b.conn.t)) return true;
    }
    const eta = (x: Agent) => x.toLine / Math.max(x.v, 2);
    for (const b of this.approaching.get(P.node) ?? []) {
      if (b === a || !b.plan || (b.plan.fromE === P.fromE && b.plan.fromDir === P.fromDir && sameLane(b.plan.curve)) || b.toLine > 18) continue;
      if (b.committed || b.reckless || (b.police && b.chase)) { if (conflict(b.plan.curve, P.curve, 2.3)) return true; continue; } // can't stop any more / get out of their way
      if (b.plan.fromE === P.fromE && b.plan.fromDir === P.fromDir) { // side by side, merging into the same lane: the one behind waits
        if ((b.toLine < a.toLine - 0.5 || (Math.abs(b.toLine - a.toLine) <= 0.5 && b.id < a.id)) && conflict(b.plan.curve, P.curve, 2.3)) return true;
        continue;
      }
      if (sig >= 0) { // at a green light only left turns wait for oncoming traffic that is also on green
        if (P.turn !== -1 || b.plan.turn === -1 || this.signalAt(b.e, b.dir) !== 0) continue;
      } else { // unsignalled: bigger road first, then whoever arrives first, then the older vehicle
        if (a.committed) continue;
        const pa = a.e.k * 1000 - eta(a) * 10 - a.id * 1e-6, pb = b.e.k * 1000 - eta(b) * 10 - b.id * 1e-6;
        if (pb <= pa) continue;
      }
      if (conflict(b.plan.curve, P.curve)) return true;
    }
    return false;
  }

  /** Pedestrian: may we start crossing now? Walk signal at signalled junctions, otherwise a gap in the traffic. */
  private mayCross(a: Agent) {
    const P = a.plan!, cv = P.curve, dx = cv.p1[0] - cv.p0[0], dz = cv.p1[1] - cv.p0[1], L = Math.hypot(dx, dz) || 1, ux = dx / L, uz = dz / L;
    const need = L / 1.35 + 3;
    // signalled: walk with the traffic that runs parallel to the crossing
    let best: { e: Edge; dir: 1 | -1; par: number } | null = null;
    for (const e of this.nodeEdges.get(P.node) ?? []) {
      if (!(e.f & F_CAR)) continue;
      const atB = e.b === P.node, bit = atB ? 4 : 1; if (!(e.g & bit)) continue;
      const i = atB ? e.p.length - 4 : 2, j = atB ? e.p.length - 2 : 0; // direction toward the junction
      const vx = e.p[j] - e.p[i], vz = e.p[j + 1] - e.p[i + 1], vl = Math.hypot(vx, vz) || 1, par = Math.abs((vx * ux + vz * uz) / vl);
      if (!best || par > best.par) best = { e, dir: atB ? 1 : -1, par };
    }
    if (best && best.par > 0.5) {
      const [x, z] = endXZ(best.e, best.dir), grp = (best.dir > 0 ? best.e.g & 8 : best.e.g & 2) ? 1 : 0;
      if (greenLeft(x, z, grp) < need) return false;
    }
    // and in any case: no car about to run us over
    const mx = (cv.p0[0] + cv.p1[0]) / 2, mz = (cv.p0[1] + cv.p1[1]) / 2;
    for (const b of this.agents) {
      if (b.kind === Kind.Ped) continue;
      const rx = mx - b.x, rz = mz - b.z, d = Math.hypot(rx, rz);
      if (d < 6 || (d < 10 + b.v * 3 && b.v > 1 && (rx * b.tx + rz * b.tz) > 0)) return false;
    }
    for (const h of this.hitters) if (Math.hypot(mx - h.x, mz - h.z) < 12 && Math.hypot(h.vx, h.vz) > 2) return false;
    return true;
  }

  // ---------------- spawning ----------------
  private newAgent(kind: Kind, e: Edge, dir: 1 | -1, s: number): Agent {
    return {
      kind, e, dir, s, seg: dir > 0 ? 0 : e.cum.length - 2, lane: rand(), side: rand() < 0.5 ? 1 : -1, v: 0, vmax: 0, off: 0, nudge: 0, nudgeT: 0,
      plan: null, conn: null, toLine: 99, x: 0, z: 0, tx: 0, tz: 1, yaw: 0, color: (rand() * 1000) | 0, color2: (rand() * 1000) | 0,
      scale: 0.93 + rand() * 0.12, phase: rand() * 6.3, wait: 0, id: this.nextId++, sig: false, ghost: 0,
      reckless: false, police: false, chase: null, route: [], trail: [], pulled: 0, weaveT: 0, badT: 0, lights: false, committed: false, stuck: 0,
      idle: 0, idleAt: rand() < 0.12 ? rand() * e.L : Infinity, panic: 0, crossWait: 0, script: null, officer: false,
      act: WALK, chat: 0, grp: null, gi: 0,
    };
  }
  private place(a: Agent) {
    const p = this.pose(a, a.e, a.dir, a.s, a.off, [0, 0, 0, 0]);
    a.x = p[0]; a.z = p[1]; a.tx = p[2]; a.tz = p[3]; a.yaw = Math.atan2(a.tx, a.tz);
  }
  /** Spawn one agent (a pedestrian may bring company for a chat); returns how many were added, at most room. */
  private spawn(kind: Kind, fx: number, fz: number, rMin: number, rMax: number, room = 1) {
    const keys: string[] = [];
    for (const [key, list] of this.byChunk) {
      if (!list.length || !this.chunks.chunks.has(key)) continue;
      const [cx, cz] = key.split('_').map(Number), cs = this.chunks.chunkSize, h = this.chunks.halfSize;
      const d = Math.hypot(-h + (cx + 0.5) * cs - fx, -h + (cz + 0.5) * cs - fz);
      if (d < rMax + cs && d > rMin - cs) keys.push(key);
    }
    if (!keys.length) return 0;
    const tmp = [0, 0, 0, 0];
    for (let tries = 0; tries < 12; tries++) {
      const list = this.byChunk.get(keys[(rand() * keys.length) | 0])!, e = list[(rand() * list.length) | 0];
      const flag = kind === Kind.Ped ? F_PED : F_CAR;
      if (!(e.f & flag) || (kind !== Kind.Ped && e.w < (kind === Kind.Car ? 5 : 3.5))) continue;
      if (rand() > e.L / 120 + 0.15) continue; // longer edges get more agents
      const dir: 1 | -1 = e.f & F_ONEWAY && kind !== Kind.Ped ? 1 : rand() < 0.5 ? 1 : -1;
      const a = this.newAgent(kind, e, dir, 0);
      const [t0, t1x] = this.trims(e, a, dir), t1 = kind === Kind.Ped ? t1x : t1x - CAR_HALF - 12; if (t1 - t0 < 2) continue; // vehicles: not between stop line and junction
      a.s = t0 + rand() * (t1 - t0);
      a.off = this.laneOff(e, a, dir);
      this.pose(a, e, dir, a.s, a.off, tmp);
      const d = Math.hypot(tmp[0] - fx, tmp[1] - fz); if (d < rMin || d > rMax) continue;
      const clear = kind === Kind.Ped ? 1.2 : 9;
      if (this.agents.some((b) => Math.abs(b.x - tmp[0]) < clear && Math.abs(b.z - tmp[1]) < clear && (b.kind === Kind.Ped) === (kind === Kind.Ped))) continue;
      this.place(a);
      a.vmax = kind === Kind.Ped ? 1.05 + rand() * 0.5 : SPEED[Math.min(6, e.k)] * (kind === Kind.Scooter ? 0.85 : 1) * (0.85 + rand() * 0.25);
      a.v = kind === Kind.Ped ? a.vmax : a.vmax * 0.7;
      this.agents.push(a);
      if (kind === Kind.Ped) {
        const r = rand();
        if (r < 0.12) { a.act = JOG; a.vmax = a.v = 2.5 + rand() * 0.9; a.idleAt = Infinity; } // jogger
        else if (r < 0.34) { a.act = PHONE; a.vmax = a.v = 0.8 + rand() * 0.3; if (rand() < 0.35) a.idleAt = a.s + rand() * (t1 - a.s); } // eyes on the phone, sometimes stops to type
        else if (r < 0.5 && room > 1) return 1 + this.chatGroup(a, t0, t1, room - 1);
      }
      return 1;
    }
    return 0;
  }
  /** A few people standing together on a wide sidewalk, talking, before they walk on (or part ways). */
  private chatGroup(a: Agent, t0: number, t1: number, room: number) {
    const e = a.e;
    if (!(e.s >= 2.5 || (e.s === 0 && !(e.f & F_CAR) && e.w >= 3))) return 0;
    const n = Math.min(room, rand() < 0.6 ? 1 : 2), out = Math.sign(a.off) || 1, T = 12 + rand() * 18;
    const slots = [[0.95, 0], [0.48, out * 0.65]], members = [a], tmp = [0, 0, 0, 0];
    for (let j = 0; j < n; j++) {
      const s = a.s + slots[j][0]; if (s > t1 - 0.5 || s < t0) continue;
      this.pose(a, e, a.dir, s, a.off + slots[j][1], tmp);
      if (this.agents.some((b) => b.kind === Kind.Ped && b !== a && Math.hypot(b.x - tmp[0], b.z - tmp[1]) < 0.7)) continue;
      const b = this.newAgent(Kind.Ped, e, a.dir, s);
      b.side = a.side; b.nudge = slots[j][1]; b.off = a.off + b.nudge; b.vmax = 1.0 + rand() * 0.4; b.idleAt = Infinity;
      this.place(b); this.agents.push(b); members.push(b);
    }
    if (members.length < 2) return 0;
    const g: ChatGroup = { cx: 0, cz: 0, seed: rand() * 10, n: members.length };
    for (const m of members) { g.cx += m.x / g.n; g.cz += m.z / g.n; }
    members.forEach((m, i) => { m.grp = g; m.gi = i; m.chat = T + rand() * 2; m.nudgeT = m.chat; m.v = 0; m.idleAt = Infinity; m.yaw = Math.atan2(g.cx - m.x, g.cz - m.z); });
    return members.length - 1;
  }

  // ---------------- reckless drivers + police ----------------
  private pickReckless(fx: number, fz: number) {
    const c = this.agents.filter((a) => a.kind === Kind.Car && !a.conn && !a.police && Math.hypot(a.x - fx, a.z - fz) > 40 && Math.hypot(a.x - fx, a.z - fz) < 160);
    const a = c[(rand() * c.length) | 0]; if (!a) return;
    a.reckless = true; a.vmax = Math.max(a.vmax * 1.5, 17); a.badT = 0; a.trail = [{ e: a.e, dir: a.dir }];
    this.stats.reckless++;
  }
  private startChase(v: Agent) {
    if (this.agents.some((a) => a.police && a.chase)) return true;
    // spawn the patrol car ~70 m behind the violator on the road it came along
    let acc = v.s, at: { e: Edge; dir: 1 | -1; s: number } | null = null, idx = v.trail.length - 1;
    for (let i = v.trail.length - 2; i >= 0; i--) {
      const t = v.trail[i]; if (acc + t.e.L >= 70) { at = { e: t.e, dir: t.dir, s: Math.max(2, t.e.L - (70 - acc)) }; idx = i; break; }
      acc += t.e.L;
    }
    if (!at) { if (v.s < 15) return false; at = { e: v.e, dir: v.dir, s: Math.max(2, v.s - 40) }; idx = v.trail.length - 1; }
    const p = this.newAgent(Kind.Car, at.e, at.dir, at.s);
    p.police = true; p.chase = v; p.lights = true; p.weaveT = 0; p.vmax = 26; p.lane = v.lane; p.route = v.trail.slice(idx + 1).map((t) => ({ e: t.e, dir: t.dir }));
    p.off = this.laneOff(p.e, p, p.dir); this.place(p); p.v = 12;
    this.agents.push(p);
    this.stats.chases++;
    this.say('🚨 有車闖紅燈／超速！警車出動追捕中', v.x, v.z);
    return true;
  }
  private endChase(p: Agent) {
    const v = p.chase; p.chase = null; p.lights = false; p.vmax = 12; p.route = [];
    if (v) { v.reckless = false; v.vmax = SPEED[Math.min(6, v.e.k)]; v.pulled = 0; }
    this.recklessT = 70 + rand() * 70;
  }
  private officerWalk(p: Agent, v: Agent) {
    // both cars stand at the kerb: the officer gets out on the kerb side and walks to the violator's window, out of traffic
    const R = (a: Agent, d: number, back = 0) => [a.x - a.tz * d - a.tx * back, a.z + a.tx * d - a.tz * back];
    const from = R(p, 1.35), to = R(v, 1.35, 0.6);
    const o = this.newAgent(Kind.Ped, p.e, p.dir, p.s);
    o.officer = true; o.vmax = 1.3; o.v = 1.3; o.idleAt = Infinity; o.x = from[0]; o.z = from[1];
    o.script = { pts: [from, to, to, from], i: 0, hold: 0, holdAt: 2 };
    this.agents.push(o);
  }

  // ---------------- pedestrians hit by cars ----------------
  private box(w: number, h: number, d: number) { const k = `${w},${h},${d}`; let g = this.boxGeos.get(k); if (!g) this.boxGeos.set(k, (g = new THREE.BoxGeometry(w, h, d))); return g; }
  private mat(c: THREE.Color) { const k = c.getHexString(); let m = this.boxMats.get(k); if (!m) this.boxMats.set(k, (m = new THREE.MeshLambertMaterial({ color: c }))); return m; }
  private shatter(a: Agent, h: { vx: number; vz: number }) {
    const shirt = this.shirtOf(a), pants = a.officer ? OFFICER_PANTS : a.act === JOG ? JOG_PANTS[a.color2 % JOG_PANTS.length] : PANTS[a.color2 % PANTS.length], s = a.scale;
    const c = Math.cos(a.yaw), sn = Math.sin(a.yaw);
    // head, chest, belly, two arms, two thighs, two shins: blocks flying with the car's momentum
    const parts: [number, number, number, number, number, number, THREE.Color][] = [
      [0, 1.65, 0, 0.24, 0.3, 0.24, SKIN], [0, 1.32, 0, 0.42, 0.3, 0.24, shirt], [0, 1.02, 0, 0.4, 0.28, 0.22, shirt],
      [-0.28, 1.2, 0, 0.12, 0.54, 0.14, shirt], [0.28, 1.2, 0, 0.12, 0.54, 0.14, shirt],
      [-0.11, 0.66, 0, 0.17, 0.42, 0.2, pants], [0.11, 0.66, 0, 0.17, 0.42, 0.2, pants], [-0.11, 0.22, 0, 0.17, 0.42, 0.2, pants], [0.11, 0.22, 0, 0.17, 0.42, 0.2, pants],
    ];
    const w = this.physics.world, sp = Math.hypot(h.vx, h.vz);
    for (const [px, py, pz, bw, bh, bd, color] of parts) {
      const x = a.x + (px * c + pz * sn) * s, z = a.z + (-px * sn + pz * c) * s, y = py * s;
      const body = w.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(x, y, z).setRotation({ x: 0, y: Math.sin(a.yaw / 2), z: 0, w: Math.cos(a.yaw / 2) })
        .setLinvel(h.vx * (0.75 + rand() * 0.5) + (rand() - 0.5) * 3, 2 + rand() * 3 + sp * 0.18, h.vz * (0.75 + rand() * 0.5) + (rand() - 0.5) * 3)
        .setAngvel({ x: (rand() - 0.5) * 14, y: (rand() - 0.5) * 14, z: (rand() - 0.5) * 14 }).setCcdEnabled(true).setLinearDamping(0.15).setAngularDamping(0.3));
      w.createCollider(RAPIER.ColliderDesc.cuboid((bw * s) / 2, (bh * s) / 2, (bd * s) / 2).setDensity(350).setFriction(0.8).setRestitution(0.25), body);
      const mesh = new THREE.Mesh(this.box(bw * s, bh * s, bd * s), this.mat(color)); mesh.castShadow = true;
      this.group.add(mesh);
      this.debris.push({ body, mesh, t: 0 });
    }
    while (this.debris.length > 120) this.removeDebris(this.debris.shift()!);
    this.stats.shattered++;
    // everyone nearby runs away from the crash
    for (const b of this.agents) if (b.kind === Kind.Ped && !b.officer && Math.hypot(b.x - a.x, b.z - a.z) < 28) {
      b.panic = 8 + rand() * 4; b.idle = 0; b.chat = 0; b.grp = null;
      if ((a.x - b.x) * b.tx + (a.z - b.z) * b.tz > 0 && !b.conn) { this.turnAround(b); }
    }
  }
  private removeDebris(d: Debris) { this.physics.world.removeRigidBody(d.body); d.mesh.removeFromParent(); }
  private hits(dt: number) {
    const H: Hitter[] = [...this.hitters];
    for (const w of this.wrecks) { const v = w.body.linvel(), t = w.body.translation(), f = this.fwd(w); if (v.x * v.x + v.z * v.z > 6) H.push({ x: t.x, z: t.z, tx: f[0], tz: f[1], vx: v.x, vz: v.z, hl: w.hl, hw: w.hw }); }
    for (const b of this.agents) if (b.kind !== Kind.Ped && b.v > 2.5 && Math.hypot(b.x - this.focus.x, b.z - this.focus.z) < 120)
      H.push({ x: b.x, z: b.z, tx: b.tx, tz: b.tz, vx: b.tx * b.v, vz: b.tz * b.v, hl: b.kind === Kind.Car ? 2.15 : 0.95, hw: b.kind === Kind.Car ? 0.9 : 0.4 });
    const dead = new Set<Agent>();
    for (const a of this.agents) {
      if (a.kind !== Kind.Ped) continue;
      for (const h of H) {
        if (Math.hypot(h.vx, h.vz) < 2.5) continue;
        const rx = a.x - h.x, rz = a.z - h.z; if (Math.abs(rx) > 4 || Math.abs(rz) > 4) continue;
        const along = rx * h.tx + rz * h.tz, lat = rx * h.tz - rz * h.tx;
        if (Math.abs(along) < h.hl + 0.3 && Math.abs(lat) < h.hw + 0.25) { this.shatter(a, h); dead.add(a); break; }
      }
    }
    if (dead.size) this.agents = this.agents.filter((a) => !dead.has(a));
    for (const w of [...this.wrecks]) {
      w.t += dt;
      const t = w.body.translation(), r = w.body.rotation();
      if (w.t > 50 || t.y < -20 || Math.hypot(t.x - this.focus.x, t.z - this.focus.z) > 420) { this.removeWreck(w); continue; }
      w.mesh.position.set(t.x, t.y, t.z); w.mesh.quaternion.set(r.x, r.y, r.z, r.w);
    }
    for (const d of [...this.debris]) {
      d.t += dt;
      if (d.t > 25) { this.removeDebris(d); this.debris.splice(this.debris.indexOf(d), 1); continue; }
      const t = d.body.translation(), r = d.body.rotation();
      d.mesh.position.set(t.x, t.y, t.z); d.mesh.quaternion.set(r.x, r.y, r.z, r.w);
      if (d.t > 21) d.mesh.scale.setScalar(Math.max(0.01, (25 - d.t) / 4));
      if (t.y < -20) { this.removeDebris(d); this.debris.splice(this.debris.indexOf(d), 1); }
    }
  }

  // ---------------- crashes between vehicles ----------------
  /** Horizontal forward (local +z) of a wreck body. */
  private fwd(w: Wreck) { const q = w.body.rotation(), x = 2 * (q.x * q.z + q.w * q.y), z = 1 - 2 * (q.x * q.x + q.y * q.y), l = Math.hypot(x, z) || 1; return [x / l, z / l]; }
  private vehMat(c: THREE.Color) { const k = c.getHexString(); let m = this.vehMats.get(k); if (!m) this.vehMats.set(k, (m = new THREE.MeshLambertMaterial({ vertexColors: true, color: c }))); return m; }
  private removeWreck(w: Wreck) { this.physics.world.removeRigidBody(w.body); w.mesh.removeFromParent(); this.wrecks.splice(this.wrecks.indexOf(w), 1); }
  /** Take a vehicle out of traffic and hand it to the physics engine with its current velocity. */
  private wreck(a: Agent, hit: { vx: number; vz: number } | null) {
    const car = a.kind === Kind.Car, h = a.yaw / 2;
    const body = this.physics.world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(a.x, 0.04, a.z).setRotation({ x: 0, y: Math.sin(h), z: 0, w: Math.cos(h) })
      .setLinvel(a.tx * a.v, 0, a.tz * a.v).setCcdEnabled(true).setLinearDamping(0.25).setAngularDamping(0.7));
    this.physics.world.createCollider((car ? RAPIER.ColliderDesc.cuboid(0.88, 0.7, 2.15).setTranslation(0, 0.75, 0).setDensity(115) : RAPIER.ColliderDesc.cuboid(0.35, 0.6, 0.9).setTranslation(0, 0.65, 0).setDensity(200))
      .setFriction(0.75).setRestitution(0.12).setCollisionGroups(GROUP_TRAFFIC), body);
    const mesh = new THREE.Group();
    const add = (geo: THREE.BufferGeometry, m: THREE.Material) => { const x = new THREE.Mesh(geo, m); x.castShadow = true; mesh.add(x); };
    if (car) {
      add(this.pg.car, this.vehMat(a.police ? WHITE : CARS[a.color % CARS.length]));
      if (a.police) { add(this.g.stripe, this.vehMat(WHITE)); add(this.g.lbRed, this.vehMat(RED_ON)); add(this.g.lbBlue, this.vehMat(BLUE_ON)); }
    } else {
      add(this.pg.scooter, this.vehMat(SCOOTERS[a.color % SCOOTERS.length]));
      this.shatter(a, hit ?? { vx: a.tx * a.v, vz: a.tz * a.v }); // the rider is thrown off
    }
    mesh.position.set(a.x, 0.04, a.z); mesh.quaternion.set(0, Math.sin(h), 0, Math.cos(h));
    this.group.add(mesh);
    this.wrecks.push({ body, mesh, t: 0, hl: car ? 2.15 : 0.9, hw: car ? 0.9 : 0.38 });
    while (this.wrecks.length > 14) this.removeWreck(this.wrecks[0]);
    if (a.police && a.chase) this.endChase(a);
    for (const p of this.agents) if (p.police && p.chase === a) { this.say('💥 違規車輛撞車，警方到場處理', a.x, a.z); this.endChase(p); }
    for (const b of this.agents) if (b.kind === Kind.Ped && !b.officer && Math.hypot(b.x - a.x, b.z - a.z) < 25) { b.panic = 6 + rand() * 4; b.idle = 0; b.chat = 0; b.grp = null; }
  }
  /** Vehicles about to hit each other (or be hit by the player's car or a wreck) become physics bodies before the contact. */
  private crashes() {
    const box = (a: Agent): Box => ({ x: a.x, z: a.z, tx: a.tx, tz: a.tz, vx: a.tx * a.v, vz: a.tz * a.v, hl: a.kind === Kind.Car ? 2.15 : 0.9, hw: a.kind === Kind.Car ? 0.88 : 0.38 });
    const movers: (Box & { agent?: Agent })[] = this.hitters.map((h) => ({ ...h, hw: h.hw - 0.05 }));
    for (const w of this.wrecks) { const v = w.body.linvel(); if (v.x * v.x + v.z * v.z > 1.5) { const t = w.body.translation(), f = this.fwd(w); movers.push({ x: t.x, z: t.z, tx: f[0], tz: f[1], vx: v.x, vz: v.z, hl: w.hl, hw: w.hw }); } }
    for (const a of this.agents) if (a.kind !== Kind.Ped && a.reckless && a.v > 3 && a.ghost <= 0) movers.push({ ...box(a), agent: a });
    if (!movers.length) return;
    const hit = new Map<Agent, { vx: number; vz: number }>();
    for (const m of movers) {
      if (m.agent && hit.has(m.agent)) continue;
      for (const a of this.agents) {
        if (a.kind === Kind.Ped || a === m.agent || a.ghost > 0 || hit.has(a) || Math.abs(a.x - m.x) > 12 || Math.abs(a.z - m.z) > 12) continue;
        const b = box(a), rvx = m.vx - b.vx, rvz = m.vz - b.vz;
        if (rvx * rvx + rvz * rvz < (m.agent ? 16 : 1.5)) continue; // reckless driver vs traffic: only a real impact, not tailgating
        if (boxesOverlap(m, b, 0, 0, 0.1) || boxesOverlap(m, b, 0.08, 0.08, 0.05) || boxesOverlap(m, b, 0.16, 0.16, 0)) {
          hit.set(a, { vx: m.vx, vz: m.vz });
          if (m.agent) hit.set(m.agent, { vx: b.vx, vz: b.vz });
          break;
        }
      }
    }
    if (!hit.size) return;
    for (const [a, h] of hit) { this.wreck(a, h); this.stats.crashes++; }
    const [a0] = hit.keys(); this.say('💥 發生車禍！', a0.x, a0.z);
    this.agents = this.agents.filter((a) => !hit.has(a));
  }

  // ---------------- simulation ----------------
  update(dt: number, focus: THREE.Vector3) {
    signalClock.t += dt; this.age += dt; this.messageT -= dt;
    this.focus.x = focus.x; this.focus.z = focus.z;
    if ((this.scanT -= dt) <= 0) { this.scanT = 0.5; this.scan(); }
    const fx = focus.x, fz = focus.z, warm = this.age < 4; // fill the whole area at start, later only out of sight
    const R = { [Kind.Car]: [warm ? 15 : 110, 300], [Kind.Scooter]: [warm ? 15 : 110, 300], [Kind.Ped]: [warm ? 6 : 55, 170] } as Record<Kind, number[]>;
    const counts = this.counts;
    for (const kind of [Kind.Car, Kind.Scooter, Kind.Ped]) {
      for (let n = 0; n < (warm ? 12 : 2) && counts[kind] < this.target[kind]; n++) { const k = this.spawn(kind, fx, fz, R[kind][0], R[kind][1], this.target[kind] - counts[kind] + (kind === Kind.Ped ? 2 : 0)); if (!k) break; counts[kind] += k; }
    }
    if (!warm && (this.recklessT -= dt) <= 0 && !this.agents.some((a) => a.reckless || (a.police && a.chase))) { this.pickReckless(fx, fz); this.recklessT = 30; }
    // who is in / heading into which junction
    this.inJunction.clear(); this.approaching.clear();
    for (const a of this.agents) {
      if (a.conn) { const l = this.inJunction.get(a.conn.node); if (l) l.push(a); else this.inJunction.set(a.conn.node, [a]); }
      else if (a.kind !== Kind.Ped && a.plan && a.toLine < 25) { const l = this.approaching.get(a.plan.node); if (l) l.push(a); else this.approaching.set(a.plan.node, [a]); }
    }
    this.obsAll = this.obstacles;
    if (this.wrecks.length) { // traffic stops for (and steers around) crashed vehicles
      this.obsAll = this.obstacles.slice();
      for (const w of this.wrecks) {
        const t = w.body.translation(), f = this.fwd(w);
        for (const k of w.hl > 1.5 ? [-1.4, 0, 1.4] : [0]) this.obsAll.push({ x: t.x + f[0] * k, z: t.z + f[1] * k, r: w.hl > 1.5 ? 1.0 : 0.6 });
      }
    }
    const keep: Agent[] = [];
    for (const a of this.agents) {
      if (a.kind === Kind.Ped ? this.stepPed(a, dt) : this.stepVehicle(a, dt)) {
        const d = Math.hypot(a.x - fx, a.z - fz), far = a.kind === Kind.Ped ? 200 : a.reckless || (a.police && a.chase) ? 600 : 340;
        if (d > far || (a.wait > 25 && d > 70)) { if (a.police && a.chase) this.endChase(a); continue; }
        keep.push(a);
      } else if (a.police && a.chase) this.endChase(a);
    }
    for (const a of keep) if (a.police && a.chase && !keep.includes(a.chase)) this.endChase(a); // violator gone
    this.agents = keep;
    this.crashes();
    this.hits(dt);
    this.render();
    this.colliders(fx, fz);
  }

  /** Advance along the edge, through junction curves; returns false when the agent leaves the network. */
  private advance(a: Agent, step: number) {
    for (let guard = 0; guard < 3 && step > 0; guard++) {
      if (a.conn) {
        const c = a.conn; c.t += step; step = 0;
        if (c.t >= c.curve.len) {
          step = c.t - c.curve.len; a.e = c.e; a.dir = c.dir; a.s = c.s0; a.seg = c.dir > 0 ? 0 : c.e.cum.length - 2; a.conn = null; a.plan = null;
          if (a.kind === Kind.Ped) { a.side = c.side; a.idleAt = a.act !== JOG && rand() < (a.act === PHONE ? 0.3 : 0.1) ? a.s + rand() * a.e.L : Infinity; }
          if (a.reckless) { a.trail.push({ e: a.e, dir: a.dir }); if (a.trail.length > 30) a.trail.shift(); for (const p of this.agents) if (p.police && p.chase === a) p.route.push({ e: a.e, dir: a.dir }); }
        }
      } else {
        const [, t1] = this.trims(a.e, a, a.dir);
        a.s += step; step = 0;
        if (a.s >= t1) {
          step = a.s - t1; a.s = t1;
          const P = a.plan ?? this.makePlan(a); if (!P) return false;
          // rebuild the curve from where the agent really is (lane changes since planning)
          const p0 = this.poseAt(a.e, a.dir, t1, a.off), p1 = this.poseAt(P.e, P.dir, P.s0, P.off1);
          P.curve = curve(p0, [p0[2], p0[3]], p1, [p1[2], p1[3]], P.cross || P.turn === 2);
          if (a.reckless && this.signalAt(a.e, a.dir) === 2) { this.stats.redRuns++; this.startChase(a); }
          a.conn = { ...P, t: 0 }; a.off = P.off1; a.nudge = 0;
        }
      }
    }
    return true;
  }
  private poseFromState(a: Agent, dt: number) {
    if (a.conn) {
      const c = a.conn.curve, t = Math.min(1, a.conn.t / c.len), u = 1 - t;
      a.x = u * u * c.p0[0] + 2 * u * t * c.c[0] + t * t * c.p1[0]; a.z = u * u * c.p0[1] + 2 * u * t * c.c[1] + t * t * c.p1[1];
      let dx = 2 * u * (c.c[0] - c.p0[0]) + 2 * t * (c.p1[0] - c.c[0]), dz = 2 * u * (c.c[1] - c.p0[1]) + 2 * t * (c.p1[1] - c.c[1]);
      const l = Math.hypot(dx, dz); if (l > 1e-4) { dx /= l; dz /= l; a.tx = dx; a.tz = dz; }
    } else {
      const want = this.laneOff(a.e, a, a.dir) + a.nudge; a.off += (want - a.off) * Math.min(1, dt * (a.kind === Kind.Ped ? 3 : 1.2)); // lane changes ease in
      const p = this.pose(a, a.e, a.dir, a.s, a.off, [0, 0, 0, 0]); a.x = p[0]; a.z = p[1]; a.tx = p[2]; a.tz = p[3];
    }
    let dy = Math.atan2(a.tx, a.tz) - a.yaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
    a.yaw += dy * Math.min(1, dt * (a.kind === Kind.Ped ? 8 : 6));
  }

  private stepVehicle(a: Agent, dt: number) {
    const half = a.kind === Kind.Car ? CAR_HALF : SC_HALF, chasing = a.police && !!a.chase;
    const [, t1] = this.trims(a.e, a, a.dir);
    a.toLine = a.conn ? 0 : t1 - 1 - half - a.s;
    if (!a.conn && !a.plan && t1 - a.s < 35) a.plan = this.makePlan(a);
    // ---- obstacles ahead: vehicles in the same direction, pedestrians, the player ----
    let gap = Infinity, leader: Agent | null = null, onRed = false, yieldJ = false;
    const look = 6 + a.v * 2.5;
    if (a.ghost > 0 && (a.ghost -= dt) <= 0) // finish passing through before colliding again
      for (const b of this.agents) if (b !== a && b.kind !== Kind.Ped && Math.abs(b.x - a.x) < 4.5 && Math.abs(b.z - a.z) < 4.5 && Math.hypot(b.x - a.x, b.z - a.z) < (a.kind + b.kind === 0 ? 4.6 : 3)) { a.ghost = 0.3; break; }
    for (const b of this.agents) {
      if (b === a || (a.ghost > 0 && b.kind !== Kind.Ped) || (a.reckless && b.kind === Kind.Ped)) continue;
      const dx = b.x - a.x, dz = b.z - a.z; if (Math.abs(dx) > look + 3 || Math.abs(dz) > look + 3) continue;
      const along = dx * a.tx + dz * a.tz; if (along <= 0 || along > look) continue;
      const lat = Math.abs(dx * a.tz - dz * a.tx), bw = b.kind === Kind.Car ? 0.9 : b.kind === Kind.Scooter ? 0.4 : 0.35;
      if (lat > Math.max(bw, b.kind === Kind.Ped ? 0 : CAR_HALF) + (a.kind === Kind.Car ? 0.95 : 0.45)) continue;
      const dot = b.tx * a.tx + b.tz * a.tz;
      if (b.kind !== Kind.Ped && (dot < -0.3 || (dot < 0.5 && !a.conn && !b.conn))) continue; // oncoming / crossing traffic is handled at the stop line
      let bh = b.kind === Kind.Car ? CAR_HALF : b.kind === Kind.Scooter ? SC_HALF : 0.3;
      if (b.kind !== Kind.Ped && dot < 0.9) { const sn = Math.sqrt(1 - dot * dot); if (lat > bw * Math.abs(dot) + bh * sn + (a.kind === Kind.Car ? 0.95 : 0.45)) continue; bh = bh * Math.abs(dot) + bw * sn; }
      if (along - half - bh < gap) { gap = along - half - bh; leader = b; }
    }
    for (let i = 0; i < this.obsAll.length; i++) {
      if (a.ghost > 0 && i >= this.obstacles.length) break; // jam breaker: also squeeze past crashed vehicles
      const o = this.obsAll[i], dx = o.x - a.x, dz = o.z - a.z, along = dx * a.tx + dz * a.tz;
      if (along <= 0 || along > look || Math.abs(dx * a.tz - dz * a.tx) > o.r + 1.0) continue;
      if (along - half - o.r < gap) { gap = along - half - o.r; leader = null; }
    }
    // ---- stop line: red light, junction not clear, or someone with priority ----
    if (!a.conn) {
      let sig = this.signalAt(a.e, a.dir);
      if (sig < 0 && a.plan && a.plan.e.L < 2 * half + 10) { const s2 = this.signalAt(a.plan.e, a.plan.dir); if (s2 === 2) sig = 2; } // light right behind a short link
      if ((a.toLine > -0.5 || (a.v < 2 && sig === 2)) && sig > 0 && !a.reckless && !chasing && (sig === 2 || a.toLine > Math.max(3, (a.v * a.v) / 10))) { gap = Math.min(gap, a.toLine); onRed = true; }
      else if (a.plan && a.toLine < 14 && !a.reckless && !chasing && this.mustYield(a, sig)) { gap = Math.min(gap, Math.max(0.3, a.toLine)); yieldJ = true; } // (checked up to the moment of entering)
    }
    let vmax = a.vmax;
    if (!a.reckless && !chasing) {
      const P = a.conn ?? a.plan;
      if (P && P.turn !== 0) vmax = Math.min(vmax, a.conn ? 6.5 : 6.5 + Math.max(0, a.toLine) * 0.45); // slow for turns
      if (!a.conn && a.plan && this.signalAt(a.e, a.dir) < 0 && (this.nodeEdges.get(a.plan.node)?.length ?? 0) > 2) vmax = Math.min(vmax, 6 + Math.max(0, a.toLine) * 0.4); // and for side streets
      // keep to the lane the turn needs
      if (!a.conn && a.plan && a.toLine > 12 && this.multiLane(a)) {
        const want = a.plan.turn === 1 ? 0.99 : a.plan.turn === -1 ? 0.01 : a.lane;
        if (want !== a.lane && this.laneFree(a, want)) a.lane = want;
      }
    }
    // ---- make way for a police car chasing someone ----
    if (!a.police) for (const p of this.agents) {
      if (!p.police || !p.chase || p.chase === a) continue;
      const dx = a.x - p.x, dz = a.z - p.z, along = dx * p.tx + dz * p.tz;
      if (along > 0 && along < 40 && Math.abs(dx * p.tz - dz * p.tx) < 2.5 && a.tx * p.tx + a.tz * p.tz > 0.6) { vmax = Math.min(vmax, 4); if (!a.conn) a.nudge = a.kind === Kind.Car ? 1.6 : 0.8; }
    }
    if (a.pulled > 0) {
      a.pulled -= dt; vmax = 0;
      if (a.pulled <= 0) { for (const p of this.agents) if (p.police && p.chase === a) this.endChase(p); }
    }
    if (chasing) {
      const v = a.chase!, dx = v.x - a.x, dz = v.z - a.z, d = Math.hypot(dx, dz);
      a.weaveT += dt;
      if (v.pulled <= 0 && (a.weaveT > 100 || d > 260)) { this.say('違規車輛逃逸，警車放棄追捕', a.x, a.z); this.endChase(a); return this.advance(a, a.v * dt) && (this.poseFromState(a, dt), true); }
      const ahead = dx * a.tx + dz * a.tz > 0;
      if (v.pulled > 0) vmax = d > 9 && ahead ? Math.min(14, 2 + (d - 9) * 0.5) : 0; // park behind it
      else if ((d < 50 && ahead) || d < 14) { // siren right behind: the driver gives up and pulls over
        v.pulled = 32; v.reckless = false; a.pulled = 0; this.stats.caught++;
        this.say('👮 警察攔下違規車輛，開罰單中', v.x, v.z);
        a.badT = 3.5; // officer gets out once both have stopped
      }
      if (v.pulled > 0 && a.badT > 0 && a.v < 0.3 && (a.badT -= dt) <= 0) this.officerWalk(a, v);
    }
    // ---- speed (car following with a time headway; reckless drivers tailgate) ----
    const headway = a.reckless || chasing ? 0.6 : 1.4, margin = a.reckless || chasing ? 0.8 : 1.5;
    const room = Math.max(0, gap - margin), want = Math.min(vmax, room / headway, Math.sqrt(2 * 6 * room)); // and never faster than it can stop in the gap
    a.v = want > a.v ? Math.min(want, a.v + (a.reckless || chasing ? 4 : 2.6) * dt) : Math.max(want, a.v - (a.pulled > 0 ? 3 : 8) * dt);
    if (gap < 0.6) a.v = 0;
    a.committed = !a.conn && !onRed && !yieldJ && a.toLine < (a.v * a.v) / 14 + 0.5;
    a.sig = onRed || yieldJ || (!!leader && leader.sig && gap < 12);
    a.wait = a.v < 0.2 && !a.sig && a.pulled <= 0 && !(chasing && a.chase!.pulled > 0) ? a.wait + dt : 0;
    if (!a.conn && a.wait > 4 && a.nudge === 0) { // something parked in the lane: change lane, otherwise swerve left past it once the other lane is clear
      if (this.multiLane(a)) { if (a.wait - dt <= 4) a.lane = (a.lane + 0.5) % 1; }
      else if (this.oncomingClear(a)) a.nudge = a.kind === Kind.Car ? -2.4 : -1.6;
    }
    if (a.wait > 20) { a.ghost = 3; a.wait = 0; } // last resort against a jam nobody can resolve
    // ...including circular waits where everyone is yielding to someone else (red lights are at most ~31 s)
    a.stuck = a.v < 0.2 && !onRed && a.pulled <= 0 && !(chasing && a.chase!.pulled > 0) ? a.stuck + dt : 0;
    if (a.stuck > 45) { a.ghost = 3; a.stuck = 0; }
    if (a.reckless) { // weave between lanes
      a.badT += dt;
      if ((a.weaveT -= dt) <= 0) { a.weaveT = 1.8 + rand() * 2; const l = rand(); if (this.multiLane(a) && this.laneFree(a, l)) a.lane = l; } // cuts in, but into a gap
      if (a.badT > 20) a.badT = this.startChase(a) ? -999 : 12;
    }
    if (chasing && a.chase!.pulled <= 0) { // stuck behind traffic: overtake on the other side of the road with the siren on
      a.idle = a.v < 1.5 && gap < 12 ? a.idle + dt : 0;
      if (a.idle > 1.2) { a.idle = 0; a.ghost = 3; if (!a.conn) a.nudge = this.multiLane(a) ? (a.lane < 0.5 ? 3.2 : -3.2) : -(a.off + 1.6); }
    }
    if (!this.advance(a, a.v * dt)) return false;
    this.poseFromState(a, dt);
    return true;
  }

  private stepPed(a: Agent, dt: number) {
    if (a.script) return this.stepScript(a, dt);
    if (a.chat > 0 && a.grp) { // standing in a group, turned toward the others
      a.v = 0; a.wait = 0;
      if ((a.chat -= dt) <= 0) { a.grp = null; a.nudge = 0; a.nudgeT = 0; if (a.gi > 0 && rand() < 0.4) this.turnAround(a); } // done: walk on, or part ways
      const yaw = a.yaw; this.poseFromState(a, dt); a.yaw = yaw;
      if (a.grp) { let dy = Math.atan2(a.grp.cx - a.x, a.grp.cz - a.z) - a.yaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy)); a.yaw += dy * Math.min(1, dt * 4); }
      return true;
    }
    let v = a.panic > 0 ? 3.3 : a.vmax;
    if (a.panic > 0) a.panic -= dt;
    if (a.nudgeT > 0 && (a.nudgeT -= dt) <= 0) a.nudge = 0;
    if (a.idle > 0) { a.idle -= dt; v = 0; }
    else if (!a.conn && a.s >= a.idleAt) { a.idle = 3 + rand() * 6; a.idleAt = Infinity; v = 0; } // stop for a moment (phone, shop window)
    const [, t1] = this.trims(a.e, a, a.dir);
    if (!a.conn && !a.plan && t1 - a.s < 6) a.plan = this.makePlan(a);
    // waiting at the kerb to cross
    if (!a.conn && a.plan?.cross && t1 - a.s < 0.3) {
      if (!this.mayCross(a) && a.panic <= 0) {
        v = 0; a.crossWait += dt;
        if (a.crossWait > 45) { a.plan = this.makePlan(a, true); a.crossWait = 0; } // give up, walk around the block instead
        const cv = a.plan?.curve; if (cv) { a.tx = cv.p1[0] - cv.p0[0]; a.tz = cv.p1[1] - cv.p0[1]; const l = Math.hypot(a.tx, a.tz) || 1; a.tx /= l; a.tz /= l; } // face the road
      } else a.crossWait = 0;
    }
    // walking past others: follow slower people, step aside for oncoming ones and for the player
    for (const b of this.agents) {
      if (b === a || b.kind !== Kind.Ped) continue;
      const dx = b.x - a.x, dz = b.z - a.z; if (Math.abs(dx) > 2.5 || Math.abs(dz) > 2.5) continue;
      const along = dx * a.tx + dz * a.tz, lat = dx * a.tz - dz * a.tx; // lat > 0: b is on our left
      if (along <= 0 || along > 1.8 || Math.abs(lat) > 0.6) continue;
      const ahead = b.tx * a.tx + b.tz * a.tz > 0.5, standing = b.v < 0.1 && !(b.plan?.cross && b.crossWait > 0);
      if (!a.conn && (!ahead || standing || (a.act === JOG && b.v < a.vmax - 0.5))) { // oncoming, standing about, or a jogger overtaking: step around
        const d = b.grp ? 1.3 : standing ? 0.8 : 0.55; a.nudge = lat > 0 ? d : -d; a.nudgeT = 1.5;
        if (along < 0.7) v = Math.min(v, ahead ? b.v + 0.3 : v);
      } else if (ahead) v = Math.min(v, b.v + (along < 0.9 ? -0.3 : 0));
    }
    for (const o of this.obsAll) {
      const dx = o.x - a.x, dz = o.z - a.z, along = dx * a.tx + dz * a.tz, lat = dx * a.tz - dz * a.tx;
      if (along <= 0 || along > 2.2 || Math.abs(lat) > o.r + 0.6) continue;
      if (!a.conn) { a.nudge = lat > 0 ? o.r + 0.7 : -(o.r + 0.7); a.nudgeT = 2; }
      if (along < 0.9) v = 0;
    }
    a.v = v = Math.max(0, v);
    a.wait = v === 0 && a.idle <= 0 && !a.plan?.cross ? a.wait + dt : 0;
    if (a.wait > 3 && !a.conn) { this.turnAround(a); a.wait = 0; } // truly blocked: walk back
    a.phase += dt * (a.panic > 0 ? a.v * 3.6 : a.act === JOG ? (a.v < 0.1 ? 7 : a.v * 3) : a.v * 5.2); // joggers keep running on the spot at the kerb
    if (!this.advance(a, a.v * dt)) return false;
    if (!(v === 0 && a.plan?.cross)) this.poseFromState(a, dt);
    else { let dy = Math.atan2(a.tx, a.tz) - a.yaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy)); a.yaw += dy * Math.min(1, dt * 5); }
    return true;
  }
  /** Walk back the other way on the same sidewalk (offsets are relative to the direction of travel). */
  private turnAround(a: Agent) {
    a.dir = -a.dir as 1 | -1; a.s = a.e.L - a.s; a.side = -a.side as 1 | -1; a.plan = null;
    a.off = -a.off; a.nudge = -a.nudge; a.seg = a.dir > 0 ? 0 : a.e.cum.length - 2;
  }
  private stepScript(a: Agent, dt: number) {
    const S = a.script!;
    if (S.hold > 0) { S.hold -= dt; a.v = 0; return true; }
    const t = S.pts[S.i + 1]; if (!t) return false;
    const dx = t[0] - a.x, dz = t[1] - a.z, d = Math.hypot(dx, dz);
    if (d < 0.15) { S.i++; if (S.i === S.holdAt) S.hold = 8; return S.i < S.pts.length - 1; }
    a.v = a.vmax; const st = Math.min(d, a.v * dt);
    a.tx = dx / d; a.tz = dz / d; a.x += a.tx * st; a.z += a.tz * st; a.phase += dt * a.v * 5.2;
    let dy = Math.atan2(a.tx, a.tz) - a.yaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy)); a.yaw += dy * Math.min(1, dt * 8);
    return true;
  }

  private render() {
    const o = this.o, M = this.meshes, flash = Math.floor(signalClock.t * 5) % 2 === 0;
    const n = { car: 0, scooter: 0, ped: 0, police: 0, phone: 0 };
    const set = (m: THREE.InstancedMesh, i: number, c?: THREE.Color) => { o.updateMatrix(); m.setMatrixAt(i, o.matrix); if (c) m.setColorAt(i, c); };
    for (const a of this.agents) {
      o.rotation.set(0, a.yaw, 0, 'YXZ'); o.scale.setScalar(1); o.position.set(a.x, 0, a.z);
      if (a.kind === Kind.Car) {
        set(M.car, n.car++, a.police ? WHITE : CARS[a.color % CARS.length]);
        if (a.police && n.police < 2) {
          const i = n.police++; set(M.stripe, i);
          set(M.lbRed, i, a.lights && flash ? RED_ON : LIGHT_OFF); set(M.lbBlue, i, a.lights && !flash ? BLUE_ON : LIGHT_OFF);
        }
      } else if (a.kind === Kind.Scooter) {
        const i = n.scooter++;
        set(M.scooter, i, SCOOTERS[a.color % SCOOTERS.length]);
        set(M.rShirt, i, SHIRTS[a.color2 % SHIRTS.length]); set(M.rHelmet, i, HELMETS[a.color % HELMETS.length]); set(M.rFixed, i);
      } else this.renderPed(a, n);
    }
    M.car.count = n.car; M.scooter.count = M.rShirt.count = M.rHelmet.count = M.rFixed.count = n.scooter;
    M.pedShirt.count = M.pedHead.count = n.ped; M.leg.count = M.arm.count = n.ped * 2; M.phone.count = M.phoneScr.count = n.phone;
    M.stripe.count = M.lbRed.count = M.lbBlue.count = n.police;
    for (const m of Object.values(M)) { m.instanceMatrix.needsUpdate = true; if (m.instanceColor) m.instanceColor.needsUpdate = true; }
  }

  /**
   * One pedestrian: legs swing from the hips; the upper body (torso, head, arms) leans forward from the hips when running.
   * Walkers swing their arms, joggers pump them bent forward, phone users hold the phone at chest height with the head
   * down, and people in a chat group face each other: the one talking gestures, the others nod or fold their arms.
   */
  private renderPed(a: Agent, n: { ped: number; phone: number }) {
    const o = this.o, M = this.meshes, sc = a.scale, t = this.age, i = n.ped++;
    const set = (m: THREE.InstancedMesh, j: number, c?: THREE.Color) => { o.updateMatrix(); m.setMatrixAt(j, o.matrix); if (c) m.setColorAt(j, c); };
    const panic = a.panic > 0, jog = !panic && a.act === JOG, still = a.v < 0.1;
    const chat = !panic && a.chat > 0 && a.grp ? a.grp : null;
    const phone = !panic && !chat && !a.officer && (a.act === PHONE || (a.idle > 0 && a.id % 2 === 0)); // some who stop take out their phone
    const talking = chat ? Math.floor(t / 2.8 + chat.seed) % chat.n === a.gi : false;
    const f = jog ? (still ? 0.35 : 1) : Math.min(1, a.v);
    const sw = Math.sin(a.phase) * (panic ? 0.9 : jog ? 0.95 : phone ? 0.42 : 0.55) * f;
    const bob = Math.abs(Math.cos(a.phase)) * (jog ? 0.075 : 0.04) * sc * f;
    const lean = panic ? 0.12 : jog ? (still ? 0.03 : 0.13) : phone ? 0.05 : 0;
    const c = Math.cos(a.yaw), s = Math.sin(a.yaw), hip = 0.87 * sc + bob, cl = Math.cos(lean), sl = Math.sin(lean);
    const shirt = this.shirtOf(a), pants = a.officer ? OFFICER_PANTS : jog ? JOG_PANTS[a.color2 % JOG_PANTS.length] : PANTS[a.color2 % PANTS.length];
    /** world position of a point on the (leaning) upper body: lx to the side, ly height above the feet */
    const up = (lx: number, ly: number) => { const h = (ly - 0.87) * sc, x = lx * sc, fz = h * sl; o.position.set(a.x + x * c + fz * s, hip + h * cl, a.z - x * s + fz * c); };
    o.scale.setScalar(sc);
    // torso: built standing on the feet, so rotate it about the hip
    o.position.set(a.x - 0.87 * sc * sl * s, hip - 0.87 * sc * cl, a.z - 0.87 * sc * sl * c); o.rotation.set(lean, a.yaw, 0, 'YXZ');
    set(M.pedShirt, i, shirt);
    // head: looks down at the phone, nods along in a chat, glances around now and then while walking
    const ph = a.id * 1.7;
    let hp = 0, hy = 0;
    if (phone) hp = 0.42;
    else if (chat) { hp = talking ? 0.05 * Math.sin(t * 5 + ph) : 0.1 * Math.max(0, Math.sin(t * 2.1 + ph)); hy = 0.22 * Math.sin(t * 0.6 + ph); }
    else if (!jog && !panic) hy = 0.35 * Math.max(0, Math.sin(t * 0.35 + ph) - 0.7) * (a.id % 2 ? 1 : -1) / 0.3;
    up(0, 1.48); o.rotation.set(lean + hp, a.yaw + hy, 0, 'YXZ'); set(M.pedHead, i);
    for (const k of [-1, 1]) {
      const j = i * 2 + (k > 0 ? 1 : 0), lx = k * 0.11 * sc;
      o.position.set(a.x + lx * c, hip, a.z - lx * s); o.rotation.set(k * sw, a.yaw, 0, 'YXZ');
      set(M.leg, j, pants);
      // arm pitch (negative = hand forward) and roll (inward toward the chest)
      let p = -k * sw * 0.8, r = 0;
      if (panic) p -= 0.18;
      else if (jog) { p = -0.55 - k * sw * 0.75; r = -k * 0.12; }
      else if (phone && k > 0) { p = -0.85 + 0.03 * Math.sin(t * 9 + ph); r = -0.42; }
      else if (phone) p = -k * sw * 0.5;
      else if (chat) {
        if (talking && k > 0) { p = -0.55 + 0.28 * Math.sin(t * 4.3 + ph); r = -0.25 + 0.15 * Math.sin(t * 3.1 + ph); }
        else if (!talking && a.id % 3 === 0) { p = -0.62; r = -k * 0.55; } // arms folded
        else p = -0.05 + 0.03 * Math.sin(t * 1.3 + ph + k);
      }
      up(k * 0.28, 1.44); o.rotation.set(p, a.yaw, r, 'YXZ');
      set(M.arm, j, shirt);
      if (phone && k > 0) { // the phone sits in that hand, screen tilted up toward the face
        this.hand.set(0, -0.6, 0.05).applyMatrix4(o.matrix);
        o.position.copy(this.hand); o.rotation.set(0.95, a.yaw, 0, 'YXZ');
        set(M.phone, n.phone); set(M.phoneScr, n.phone); n.phone++;
      }
    }
  }
  private shirtOf(a: Agent) { return a.officer ? OFFICER : a.act === JOG ? JOG_SHIRTS[a.color % JOG_SHIRTS.length] : SHIRTS[a.color % SHIRTS.length]; }

  private colliders(fx: number, fz: number) {
    const near = this.agents.filter((a) => Math.abs(a.x - fx) < 45 && Math.abs(a.z - fz) < 45)
      .sort((a, b) => Math.hypot(a.x - fx, a.z - fz) - Math.hypot(b.x - fx, b.z - fz));
    const nearSet = new Set(near), used = new Set<Agent>();
    for (const p of this.pools) if (p.agent && !nearSet.has(p.agent)) { p.agent = null; p.col.setEnabled(false); p.body.setTranslation({ x: 0, y: -50, z: 0 }, false); }
    for (const p of this.pools) if (p.agent) used.add(p.agent);
    for (const a of near) {
      if (used.has(a)) continue;
      const p = this.pools.find((q) => !q.agent && q.kind === a.kind); if (!p) continue;
      p.agent = a; used.add(a); p.col.setEnabled(true);
      p.body.setTranslation({ x: a.x, y: 0, z: a.z }, true);
      p.body.setRotation({ x: 0, y: Math.sin(a.yaw / 2), z: 0, w: Math.cos(a.yaw / 2) }, true);
    }
    for (const p of this.pools) {
      if (!p.agent) continue;
      const a = p.agent, h = a.yaw / 2;
      p.body.setNextKinematicTranslation({ x: a.x, y: 0, z: a.z });
      p.body.setNextKinematicRotation({ x: 0, y: Math.sin(h), z: 0, w: Math.cos(h) });
    }
  }
}
