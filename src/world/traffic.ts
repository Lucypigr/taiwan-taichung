import * as THREE from 'three';
import { GeoBuilder, col } from './builder';
import { propGeos } from './props';
import type { ChunkManager } from './chunkManager';
import type { NetEdge } from './types';
import { RAPIER, type Physics } from '../physics';

/**
 * Ambient traffic and pedestrians on the real road graph (ChunkData.nt, built by scripts/build-map.mjs).
 * Agents only exist around the player: cars and scooters keep to the right-hand lanes, follow the vehicle ahead,
 * stop for the player, pedestrians and red lights (at OSM-signalled junctions), and turn with smooth curves;
 * pedestrians walk the sidewalks. Rendered with a few InstancedMeshes; the nearest agents get kinematic colliders.
 */

const F_CAR = 1, F_PED = 2, F_ONEWAY = 4, F_MEDIAN = 8, F_PARKING = 16;
const enum Kind { Car = 0, Scooter = 1, Ped = 2 }

interface Edge {
  i: number; a: number; b: number; p: number[]; cum: number[]; L: number;
  w: number; s: number; k: number; f: number; g: number; ra: number; rb: number;
}
interface Conn { p0: number[]; c: number[]; p1: number[]; len: number; t: number; next: Edge; dir: 1 | -1; s: number }
interface Agent {
  kind: Kind; e: Edge; dir: 1 | -1; s: number; seg: number; lane: number; side: 1 | -1;
  v: number; vmax: number; off: number; conn: Conn | null;
  x: number; z: number; tx: number; tz: number; yaw: number;
  color: number; color2: number; scale: number; phase: number; wait: number; id: number;
  nudge: number; // extra offset to the left while passing something parked in the lane
  sig: boolean; // waiting for a red light (directly or queued behind someone who is)
  ghost: number; // seconds left ignoring other vehicles (breaks junction gridlock)
}

const SPEED = [7, 7, 8, 11, 12, 14, 16]; // m/s by road rank (residential … trunk)
const CYCLE = 60, GREEN = 27, AMBER = 3; // signal timing (s): group 0 green first, then group 1
const CAR_HALF = 2.2, SC_HALF = 0.95;

const SHIRTS = ['#f2f2f2', '#2b2d31', '#1f3a5f', '#8d939a', '#b8312f', '#d9c9a8', '#8fb3d9', '#e7a3b5', '#4f7a52', '#f0d264', '#ffffff', '#3d4a6b'].map((c) => new THREE.Color(c));
const PANTS = ['#2f3d55', '#1d1f22', '#bfa982', '#5b5f66', '#3a4f70', '#e8e4da'].map((c) => new THREE.Color(c));
const HELMETS = ['#f4f4f4', '#d6332f', '#2659a8', '#f2c230', '#1e1e1e', '#e88fb0', '#7fb3d5'].map((c) => new THREE.Color(c));
const CARS = ['#f2f2f2', '#f2f2f2', '#f2f2f2', '#c9ccd0', '#9aa0a6', '#3a3d42', '#1f2124', '#e9e6df', '#7d2a2a', '#26466d', '#f2c230'].map((c) => new THREE.Color(c)); // #f2c230 = taxi
const SCOOTERS = ['#e8e8e8', '#c43b3b', '#3a6fb7', '#2b2b2b', '#e6c229', '#9fb7a6', '#d7d2c8'].map((c) => new THREE.Color(c));

function geos() {
  const white = col('#ffffff'), skin = col('#e2b892'), hair = col('#1d1a18'), pants = col('#2b3140'), shoe = col('#262626');
  // pedestrian: torso + arms (tinted shirt), head (fixed), one leg pivoted at the hip (tinted pants, 2 instances per person)
  const pedShirt = new GeoBuilder();
  pedShirt.box(0, 1.17, 0, 0.21, 0.3, 0.12, 0, white);
  pedShirt.box(-0.28, 1.2, 0, 0.06, 0.27, 0.07, 0, white); pedShirt.box(0.28, 1.2, 0, 0.06, 0.27, 0.07, 0, white);
  const pedHead = new GeoBuilder();
  pedHead.box(0, 1.62, 0, 0.12, 0.14, 0.12, 0, skin); pedHead.box(0, 1.77, -0.01, 0.13, 0.05, 0.13, 0, hair);
  pedHead.box(-0.28, 0.9, 0, 0.05, 0.05, 0.05, 0, skin); pedHead.box(0.28, 0.9, 0, 0.05, 0.05, 0.05, 0, skin); // hands
  const leg = new GeoBuilder();
  leg.box(0, -0.42, 0, 0.085, 0.42, 0.1, 0, white); leg.box(0, -0.84, 0.04, 0.085, 0.04, 0.14, 0, shoe.clone().multiplyScalar(1 / 0.6));
  // scooter rider, sitting (+z forward): shirt (tinted), helmet (tinted), face/hands/legs (fixed)
  const rShirt = new GeoBuilder();
  rShirt.box(0, 1.32, -0.22, 0.2, 0.28, 0.12, 0, white);
  rShirt.box(-0.2, 1.3, 0.16, 0.055, 0.055, 0.32, 0, white); rShirt.box(0.2, 1.3, 0.16, 0.055, 0.055, 0.32, 0, white);
  const rHelmet = new GeoBuilder();
  rHelmet.box(0, 1.85, -0.2, 0.15, 0.12, 0.16, 0, white);
  const rFixed = new GeoBuilder();
  rFixed.box(0, 1.72, -0.16, 0.11, 0.1, 0.11, 0, skin);
  rFixed.box(-0.12, 1.02, -0.02, 0.08, 0.08, 0.24, 0, pants); rFixed.box(0.12, 1.02, -0.02, 0.08, 0.08, 0.24, 0, pants);
  rFixed.box(-0.12, 0.78, 0.2, 0.07, 0.22, 0.07, 0, pants); rFixed.box(0.12, 0.78, 0.2, 0.07, 0.22, 0.07, 0, pants);
  rFixed.box(-0.2, 1.3, 0.5, 0.05, 0.05, 0.05, 0, skin); rFixed.box(0.2, 1.3, 0.5, 0.05, 0.05, 0.05, 0, skin);
  return { pedShirt: pedShirt.build(), pedHead: pedHead.build(), leg: leg.build(), rShirt: rShirt.build(), rHelmet: rHelmet.build(), rFixed: rFixed.build() };
}

function makeEdge(n: NetEdge): Edge {
  const cum = [0]; let L = 0;
  for (let i = 2; i < n.p.length; i += 2) cum.push(L += Math.hypot(n.p[i] - n.p[i - 2], n.p[i + 1] - n.p[i - 1]));
  return { i: n.i, a: n.a, b: n.b, p: n.p, cum, L: Math.max(L, 0.01), w: n.w, s: n.s, k: n.k, f: n.f, g: n.g ?? 0, ra: n.ra ?? 0, rb: n.rb ?? 0 };
}

const hash = (n: number) => ((n * 2654435761) >>> 0) / 4294967296;

export class Traffic {
  agents: Agent[] = [];
  private edges = new Map<number, Edge>();
  private nodeEdges = new Map<number, Edge[]>();
  private byChunk = new Map<string, Edge[]>();
  private seen = new Set<string>();
  private group = new THREE.Group();
  private meshes: Record<'car' | 'scooter' | 'rShirt' | 'rHelmet' | 'rFixed' | 'pedShirt' | 'pedHead' | 'leg', THREE.InstancedMesh>;
  private time = 0; private scanT = 0; private nextId = 1; private age = 0;
  private o = new THREE.Object3D();
  private target: Record<Kind, number>;
  private pools: { body: RAPIER.RigidBody; col: RAPIER.Collider; agent: Agent | null; kind: Kind }[] = [];
  obstacles: { x: number; z: number; r: number }[] = []; // player, player vehicles (set by main every frame)

  constructor(scene: THREE.Scene, private chunks: Pick<ChunkManager, 'chunks' | 'chunkSize' | 'halfSize'>, physics: Physics, opts: { cars: number; scooters: number; peds: number }) {
    this.target = { [Kind.Car]: opts.cars, [Kind.Scooter]: opts.scooters, [Kind.Ped]: opts.peds } as Record<Kind, number>;
    const g = geos(), pg = propGeos(), mat = new THREE.MeshLambertMaterial({ vertexColors: true }); // same setup as the prop material
    const mk = (geo: THREE.BufferGeometry, n: number, shadow = true) => {
      const m = new THREE.InstancedMesh(geo, mat, Math.max(1, n));
      m.count = 0; m.frustumCulled = false; m.castShadow = shadow; m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      m.setColorAt(0, new THREE.Color(1, 1, 1)); this.group.add(m); return m;
    };
    this.meshes = {
      car: mk(pg.car, opts.cars), scooter: mk(pg.scooter, opts.scooters), rShirt: mk(g.rShirt, opts.scooters), rHelmet: mk(g.rHelmet, opts.scooters), rFixed: mk(g.rFixed, opts.scooters),
      pedShirt: mk(g.pedShirt, opts.peds), pedHead: mk(g.pedHead, opts.peds), leg: mk(g.leg, opts.peds * 2),
    };
    this.group.name = 'traffic';
    scene.add(this.group);
    // kinematic colliders for the agents closest to the player (cars push back on the player's car, people block the player)
    const w = physics.world, GROUPS = 0x0002ffff; // own membership bit so the camera ray can ignore them
    const add = (kind: Kind, n: number, desc: () => RAPIER.ColliderDesc) => {
      for (let i = 0; i < n; i++) {
        const body = w.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(0, -50 - i, 0));
        const c = w.createCollider(desc().setCollisionGroups(GROUPS), body); c.setEnabled(false);
        this.pools.push({ body, col: c, agent: null, kind });
      }
    };
    add(Kind.Car, 10, () => RAPIER.ColliderDesc.cuboid(0.88, 0.7, 2.15).setTranslation(0, 0.75, 0));
    add(Kind.Scooter, 8, () => RAPIER.ColliderDesc.cuboid(0.35, 0.65, 0.9).setTranslation(0, 0.7, 0));
    add(Kind.Ped, 12, () => RAPIER.ColliderDesc.capsule(0.5, 0.28).setTranslation(0, 0.85, 0));
  }

  get counts() { const c = [0, 0, 0]; for (const a of this.agents) c[a.kind]++; return c; }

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

  private laneOff(e: Edge, a: Agent, dir: 1 | -1) {
    if (a.kind === Kind.Ped) {
      let side = a.side;
      if (e.f & F_MEDIAN && side === (dir > 0 ? -1 : 1)) side = -side as 1 | -1; // no sidewalk next to a planted median
      return e.s > 0 ? side * (e.w / 2 + Math.max(0.55, e.s * 0.55)) : side * Math.min(0.7, e.w * 0.25);
    }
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

  private chooseNext(a: Agent): { e: Edge; dir: 1 | -1 } | null {
    const node = a.dir > 0 ? a.e.b : a.e.a, list = this.nodeEdges.get(node) ?? [];
    let total = 0; const c: { e: Edge; dir: 1 | -1; w: number }[] = [];
    for (const e of list) {
      if (e === a.e || e.a === e.b || !this.canUse(e, a, node)) continue;
      const dir: 1 | -1 = e.a === node ? 1 : -1;
      // initial direction of the candidate vs. current heading
      const i = dir > 0 ? 0 : e.p.length - 2, j = dir > 0 ? 2 : e.p.length - 4;
      const dx = e.p[j] - e.p[i], dz = e.p[j + 1] - e.p[i + 1], l = Math.hypot(dx, dz) || 1;
      const cos = (dx * a.tx + dz * a.tz) / l;
      let w = cos > 0.7 ? 4 : cos > -0.4 ? 1.3 : 0.12;
      if (a.kind !== Kind.Ped) w *= 1 + e.k * 0.6;
      c.push({ e, dir, w }); total += w;
    }
    if (!c.length) {
      if (a.kind === Kind.Ped || !(a.e.f & F_ONEWAY)) return { e: a.e, dir: (-a.dir) as 1 | -1 }; // dead end: turn around
      return null;
    }
    let r = Math.random() * total;
    for (const x of c) { r -= x.w; if (r <= 0) return x; }
    return c[c.length - 1];
  }

  private signalRed(a: Agent, gap: number) {
    const e = a.e, g = e.g; if (!g || e.L < 35) return false; // short links inside divided junctions: one stop only
    const has = a.dir > 0 ? g & 4 : g & 1; if (!has) return false;
    const grp = (a.dir > 0 ? g & 8 : g & 2) ? 1 : 0, node = a.dir > 0 ? e.b : e.a;
    const t = (this.time + hash(node) * CYCLE) % CYCLE, start = grp ? CYCLE / 2 : 0, rel = (t - start + CYCLE) % CYCLE;
    if (rel < GREEN) return false;
    if (rel < GREEN + AMBER) return gap > 7; // amber: stop only if there is room
    return true;
  }

  // ---------------- spawning ----------------
  private spawn(kind: Kind, fx: number, fz: number, rMin: number, rMax: number) {
    const keys: string[] = [];
    for (const [key, list] of this.byChunk) {
      if (!list.length || !this.chunks.chunks.has(key)) continue;
      const [cx, cz] = key.split('_').map(Number), cs = this.chunks.chunkSize, h = this.chunks.halfSize;
      const d = Math.hypot(-h + (cx + 0.5) * cs - fx, -h + (cz + 0.5) * cs - fz);
      if (d < rMax + cs && d > rMin - cs) keys.push(key);
    }
    if (!keys.length) return false;
    const tmp = [0, 0, 0, 0];
    for (let tries = 0; tries < 12; tries++) {
      const list = this.byChunk.get(keys[(Math.random() * keys.length) | 0])!, e = list[(Math.random() * list.length) | 0];
      const flag = kind === Kind.Ped ? F_PED : F_CAR;
      if (!(e.f & flag) || (kind !== Kind.Ped && e.w < (kind === Kind.Car ? 5 : 3.5))) continue;
      if (Math.random() > e.L / 120 + 0.15) continue; // longer edges get more agents
      const dir: 1 | -1 = e.f & F_ONEWAY && kind !== Kind.Ped ? 1 : Math.random() < 0.5 ? 1 : -1;
      const a: Agent = {
        kind, e, dir, s: 0, seg: 0, lane: Math.random(), side: Math.random() < 0.5 ? 1 : -1, v: 0, vmax: 0, off: 0, conn: null,
        x: 0, z: 0, tx: 0, tz: 1, yaw: 0, color: (Math.random() * 1000) | 0, color2: (Math.random() * 1000) | 0,
        scale: 0.93 + Math.random() * 0.12, phase: Math.random() * 6.3, wait: 0, id: this.nextId++, nudge: 0, sig: false, ghost: 0,
      };
      const [t0, t1] = this.trims(e, a, dir); if (t1 - t0 < 2) continue;
      a.s = t0 + Math.random() * (t1 - t0);
      a.off = this.laneOff(e, a, dir);
      this.pose(a, e, dir, a.s, a.off, tmp);
      const d = Math.hypot(tmp[0] - fx, tmp[1] - fz); if (d < rMin || d > rMax) continue;
      const clear = kind === Kind.Ped ? 1.2 : 9;
      if (this.agents.some((b) => Math.abs(b.x - tmp[0]) < clear && Math.abs(b.z - tmp[1]) < clear && (b.kind === Kind.Ped) === (kind === Kind.Ped))) continue;
      a.x = tmp[0]; a.z = tmp[1]; a.tx = tmp[2]; a.tz = tmp[3]; a.yaw = Math.atan2(a.tx, a.tz);
      a.vmax = kind === Kind.Ped ? 1.1 + Math.random() * 0.5 : SPEED[Math.min(6, e.k)] * (kind === Kind.Scooter ? 0.85 : 1) * (0.85 + Math.random() * 0.25);
      a.v = kind === Kind.Ped ? a.vmax : a.vmax * 0.7;
      this.agents.push(a);
      return true;
    }
    return false;
  }

  // ---------------- simulation ----------------
  update(dt: number, focus: THREE.Vector3) {
    this.time += dt; this.age += dt;
    if ((this.scanT -= dt) <= 0) { this.scanT = 0.5; this.scan(); }
    const fx = focus.x, fz = focus.z, warm = this.age < 4; // fill the whole area at start, later only out of sight
    const R = { [Kind.Car]: [warm ? 15 : 110, 300], [Kind.Scooter]: [warm ? 15 : 110, 300], [Kind.Ped]: [warm ? 6 : 55, 170] } as Record<Kind, number[]>;
    const counts = this.counts;
    for (const kind of [Kind.Car, Kind.Scooter, Kind.Ped]) {
      for (let n = 0; n < (warm ? 12 : 2) && counts[kind] < this.target[kind]; n++) { if (!this.spawn(kind, fx, fz, R[kind][0], R[kind][1])) break; counts[kind]++; }
    }
    const tmp = [0, 0, 0, 0];
    const keep: Agent[] = [];
    for (const a of this.agents) {
      // ---- desired speed: free road, vehicle/pedestrian/player ahead, red light ----
      let gap = Infinity, blockedBySignal = false, leader: Agent | null = null, byObstacle = false;
      const half = a.kind === Kind.Car ? CAR_HALF : a.kind === Kind.Scooter ? SC_HALF : 0.3;
      if (a.kind !== Kind.Ped) {
        const look = 6 + a.v * 2.5;
        if (a.ghost > 0) a.ghost -= dt;
        for (const b of this.agents) {
          if (b === a || (a.ghost > 0 && b.kind !== Kind.Ped)) continue;
          const dx = b.x - a.x, dz = b.z - a.z; if (Math.abs(dx) > look + 3 || Math.abs(dz) > look + 3) continue;
          const along = dx * a.tx + dz * a.tz; if (along <= 0 || along > look) continue;
          const lat = Math.abs(dx * a.tz - dz * a.tx), bw = b.kind === Kind.Car ? 0.9 : 0.4;
          if (lat > bw + (a.kind === Kind.Car ? 0.95 : 0.45)) continue;
          if (b.kind !== Kind.Ped && b.tx * a.tx + b.tz * a.tz < 0.5) continue; // crossing traffic: ignored (signals handle it)
          const bh = b.kind === Kind.Car ? CAR_HALF : b.kind === Kind.Scooter ? SC_HALF : 0.3;
          if (along - half - bh < gap) { gap = along - half - bh; leader = b; }
        }
        for (const o of this.obstacles) {
          const dx = o.x - a.x, dz = o.z - a.z, along = dx * a.tx + dz * a.tz;
          if (along <= 0 || along > look) continue;
          if (Math.abs(dx * a.tz - dz * a.tx) > o.r + 1.0) continue;
          if (along - half - o.r < gap) { gap = along - half - o.r; leader = null; byObstacle = true; }
        }
        if (!a.conn) {
          const [, t1] = this.trims(a.e, a, a.dir), stop = t1 - 1 - half - a.s;
          if (stop > -0.5 && this.signalRed(a, stop)) { gap = Math.min(gap, stop); blockedBySignal = true; }
        }
        const want = Math.min(a.vmax, Math.max(0, (gap - 1.5) / 1.4));
        a.v = want > a.v ? Math.min(want, a.v + 2.6 * dt) : Math.max(want, a.v - 8 * dt);
        if (gap < 1) a.v = 0;
        // stuck behind something that is not a red light: change lane, and give up after a while if out of sight
        a.sig = blockedBySignal || (!!leader && leader.sig && gap < 12);
        a.wait = a.v < 0.2 && !a.sig ? a.wait + dt : 0;
        // gridlock inside a junction (turning vehicles waiting on each other): squeeze through
        if (a.conn && a.wait > 3 && !byObstacle) { a.ghost = 2.5; a.wait = 0; }
        if (!a.conn && a.wait > 4 && a.wait - dt <= 4) { // pass it: change lane on multi-lane roads, otherwise swerve left
          const multi = a.kind === Kind.Car && (a.e.f & F_ONEWAY ? a.e.w > 6 : a.e.w / 2 - (a.e.f & F_PARKING ? 2 : 0.3) > 4.6);
          if (multi) a.lane = (a.lane + 0.5) % 1; else a.nudge = a.kind === Kind.Car ? -2.4 : -1.6;
        }
      } else {
        a.v = a.vmax;
        for (const o of this.obstacles) { const dx = o.x - a.x, dz = o.z - a.z, along = dx * a.tx + dz * a.tz; if (along > 0 && along < 1.6 && Math.abs(dx * a.tz - dz * a.tx) < o.r + 0.4) a.v = 0; }
        a.wait = a.v === 0 ? a.wait + dt : 0;
        if (a.wait > 2 && !a.conn) { // blocked (e.g. a parked player car): walk back the other way on the same sidewalk
          a.dir = -a.dir as 1 | -1; a.s = a.e.L - a.s; a.side = -a.side as 1 | -1; a.wait = 0; a.v = a.vmax;
        }
        a.phase += dt * a.v * 5.2;
      }
      // ---- advance along the edge / junction connector ----
      let alive = true, step = a.v * dt;
      for (let guard = 0; guard < 3 && step > 0; guard++) {
        if (a.conn) {
          const c = a.conn; c.t += step; step = 0;
          if (c.t >= c.len) { step = c.t - c.len; a.e = c.next; a.dir = c.dir; a.s = c.s; a.seg = c.dir > 0 ? 0 : c.next.cum.length - 2; a.conn = null; }
        } else {
          const [, t1] = this.trims(a.e, a, a.dir);
          a.s += step; step = 0;
          if (a.s >= t1) {
            step = a.s - t1; a.s = t1;
            const nx = this.chooseNext(a); if (!nx) { alive = false; break; }
            const p0 = this.pose(a, a.e, a.dir, t1, a.off, [0, 0, 0, 0]);
            const save = a.seg; a.seg = nx.dir > 0 ? 0 : nx.e.cum.length - 2;
            const [n0] = this.trims(nx.e, a, nx.dir), off1 = this.laneOff(nx.e, a, nx.dir);
            const p1 = this.pose(a, nx.e, nx.dir, n0, off1, [0, 0, 0, 0]); a.seg = save;
            // control point: where the two lanes meet (falls back to the midpoint for straight-through or U-turns)
            const den = p0[2] * p1[3] - p0[3] * p1[2], mx = (p0[0] + p1[0]) / 2, mz = (p0[1] + p1[1]) / 2;
            let cx = mx, cz = mz;
            if (Math.abs(den) > 0.25) {
              const t = ((p1[0] - p0[0]) * p1[3] - (p1[1] - p0[1]) * p1[2]) / den;
              const qx = p0[0] + p0[2] * t, qz = p0[1] + p0[3] * t;
              if (t > 0 && Math.hypot(qx - mx, qz - mz) < 30) { cx = qx; cz = qz; }
            }
            const len = Math.hypot(cx - p0[0], cz - p0[1]) + Math.hypot(p1[0] - cx, p1[1] - cz);
            a.conn = { p0: [p0[0], p0[1]], c: [cx, cz], p1: [p1[0], p1[1]], len: Math.max(0.01, len * 0.92), t: 0, next: nx.e, dir: nx.dir, s: n0 };
            a.off = off1; a.nudge = 0;
          }
        }
      }
      if (!alive) continue;
      // ---- pose ----
      if (a.conn) {
        const c = a.conn, t = Math.min(1, c.t / c.len), u = 1 - t;
        const nx = u * u * c.p0[0] + 2 * u * t * c.c[0] + t * t * c.p1[0], nz = u * u * c.p0[1] + 2 * u * t * c.c[1] + t * t * c.p1[1];
        let dx = 2 * u * (c.c[0] - c.p0[0]) + 2 * t * (c.p1[0] - c.c[0]), dz = 2 * u * (c.c[1] - c.p0[1]) + 2 * t * (c.p1[1] - c.c[1]);
        const l = Math.hypot(dx, dz); if (l > 1e-4) { dx /= l; dz /= l; a.tx = dx; a.tz = dz; }
        a.x = nx; a.z = nz;
      } else {
        const want = this.laneOff(a.e, a, a.dir) + a.nudge; a.off += (want - a.off) * Math.min(1, dt * 1.2); // lane changes ease in
        this.pose(a, a.e, a.dir, a.s, a.off, tmp); a.x = tmp[0]; a.z = tmp[1]; a.tx = tmp[2]; a.tz = tmp[3];
      }
      let dy = Math.atan2(a.tx, a.tz) - a.yaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
      a.yaw += dy * Math.min(1, dt * (a.kind === Kind.Ped ? 8 : 6));
      // ---- despawn far away (or long-stuck out of sight) ----
      const d = Math.hypot(a.x - fx, a.z - fz), far = a.kind === Kind.Ped ? 200 : 340;
      if (d > far || (a.wait > 25 && d > 70)) continue;
      keep.push(a);
    }
    this.agents = keep;
    this.render();
    this.colliders(fx, fz);
  }

  private render() {
    const o = this.o, M = this.meshes;
    const n = { car: 0, scooter: 0, ped: 0 };
    const set = (m: THREE.InstancedMesh, i: number, c?: THREE.Color) => { o.updateMatrix(); m.setMatrixAt(i, o.matrix); if (c) m.setColorAt(i, c); };
    for (const a of this.agents) {
      o.rotation.set(0, a.yaw, 0, 'YXZ'); o.scale.setScalar(1); o.position.set(a.x, 0, a.z);
      if (a.kind === Kind.Car) set(M.car, n.car++, CARS[a.color % CARS.length]);
      else if (a.kind === Kind.Scooter) {
        const i = n.scooter++;
        set(M.scooter, i, SCOOTERS[a.color % SCOOTERS.length]);
        set(M.rShirt, i, SHIRTS[a.color2 % SHIRTS.length]); set(M.rHelmet, i, HELMETS[a.color % HELMETS.length]); set(M.rFixed, i);
      } else {
        const i = n.ped++, sw = Math.sin(a.phase) * 0.55 * Math.min(1, a.v);
        const bob = Math.abs(Math.cos(a.phase)) * 0.04 * a.scale * Math.min(1, a.v);
        o.scale.setScalar(a.scale); o.position.y = bob;
        set(M.pedShirt, i, SHIRTS[a.color % SHIRTS.length]); set(M.pedHead, i);
        const hy = 0.87 * a.scale + bob, c = Math.cos(a.yaw), s = Math.sin(a.yaw);
        for (const k of [-1, 1]) {
          const lx = k * 0.11 * a.scale;
          o.position.set(a.x + lx * c, hy, a.z - lx * s); o.rotation.set(k * sw, a.yaw, 0, 'YXZ');
          set(M.leg, i * 2 + (k > 0 ? 1 : 0), PANTS[a.color2 % PANTS.length]);
        }
      }
    }
    M.car.count = n.car; M.scooter.count = M.rShirt.count = M.rHelmet.count = M.rFixed.count = n.scooter;
    M.pedShirt.count = M.pedHead.count = n.ped; M.leg.count = n.ped * 2;
    for (const m of Object.values(M)) { m.instanceMatrix.needsUpdate = true; if (m.instanceColor) m.instanceColor.needsUpdate = true; }
  }

  private colliders(fx: number, fz: number) {
    const near = this.agents.filter((a) => Math.abs(a.x - fx) < 45 && Math.abs(a.z - fz) < 45)
      .sort((a, b) => Math.hypot(a.x - fx, a.z - fz) - Math.hypot(b.x - fx, b.z - fz));
    const used = new Set<Agent>();
    for (const p of this.pools) if (p.agent && !near.includes(p.agent)) { p.agent = null; p.col.setEnabled(false); p.body.setTranslation({ x: 0, y: -50, z: 0 }, false); }
    for (const p of this.pools) if (p.agent) used.add(p.agent);
    for (const a of near) {
      if (used.has(a)) continue;
      const p = this.pools.find((q) => !q.agent && q.kind === a.kind); if (!p) continue;
      p.agent = a; used.add(a); p.col.setEnabled(true);
      p.body.setTranslation({ x: a.x, y: 0, z: a.z }, true);
      p.body.setRotation(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), a.yaw), true);
    }
    for (const p of this.pools) {
      if (!p.agent) continue;
      const a = p.agent, h = a.yaw / 2;
      p.body.setNextKinematicTranslation({ x: a.x, y: 0, z: a.z });
      p.body.setNextKinematicRotation({ x: 0, y: Math.sin(h), z: 0, w: Math.cos(h) });
    }
  }
}
