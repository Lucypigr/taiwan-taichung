import * as THREE from 'three';
import { GeoBuilder, col } from './builder';
import type { ChunkData } from './types';
import { getMats } from './materials';
import { buildDetailed, buildFar, type Bucket, type BuildCtx } from './buildings';
import { instanced, scooterColor, carColor, TREE_KINDS, type PropKind } from './props';
import { SignAtlas } from './textures';
import { buildLandmark, buildLandmarkFar } from './landmarks';
import { signalState } from './signals';

// lit signal lamp: small bright box in front of the head's red / amber / green slot
let _litGeo: THREE.BufferGeometry | null = null, _litMat: THREE.Material | null = null;
const litGeo = () => (_litGeo ??= new THREE.BoxGeometry(0.26, 0.26, 0.04));
const litMat = () => (_litMat ??= new THREE.MeshBasicMaterial({ toneMapped: false }));
const LIT = [new THREE.Color('#3dff7a'), new THREE.Color('#ffc21a'), new THREE.Color('#ff2a1a')];
const _lo = new THREE.Object3D();

const C = {
  // palette sampled from 2026 street-level imagery of 七期 (Mapillary)
  ground: col('#9d9a8c'), sidewalk: col('#b5aea3'), asphalt: col('#505257'), foot: col('#c4bcae'), median: col('#5a8442'), curb: col('#c9c6be'),
  yellow: col('#e2bd3a'), white: col('#efefef'), red: col('#c4372f'), viaduct: col('#c9c6be'), viaductUnder: col('#f2f0ea'), barrier: col('#d9ddd6'),
  hedge: col('#3f7a33'),
  area: { park: col('#77985a'), pitch: col('#66914f'), track: col('#b0573f'), dirt: col('#a48a66'), parking: col('#6f7073'), plaza: col('#cdc5b4'), school: col('#b6ae98') } as Record<string, THREE.Color>,
};
const RANK: Record<string, number> = { primary: 5, trunk: 5, secondary: 4, tertiary: 3, unclassified: 2, residential: 2, living_street: 1, service: 1 };
const DRIVE = new Set(Object.keys(RANK).concat(['primary_link', 'secondary_link', 'tertiary_link', 'trunk_link']));

export interface PointCollider { x: number; z: number; r: number; h: number }

type P3 = [number, number, number];
/** Road viaduct pieces (ChunkData.vd: [x1, z1, h1, x2, z2, h2, width]): deck slab, parapets and edge lines. */
function deckPieces(vd: number[], out: (q: [P3, P3, P3, P3], part: 'top' | 'side' | 'under' | 'wall' | 'line') => void) {
  for (let i = 0; i < vd.length; i += 7) {
    const [ax, az, ha, bx, bz, hb, w] = vd.slice(i, i + 7);
    const L = Math.hypot(bx - ax, bz - az) || 1, ux = (bx - ax) / L, uz = (bz - az) / L, nx = -uz, nz = ux, e = 0.3, hw = w / 2;
    const A = [ax - ux * e, az - uz * e], B = [bx + ux * e, bz + uz * e];
    const P = (p: number[], off: number, y: number): P3 => [p[0] + nx * off, y, p[1] + nz * off];
    const ta = Math.min(1.1, ha), tb = Math.min(1.1, hb); // slab thickness (down to the ground at a ramp foot)
    out([P(A, -hw, ha), P(B, -hw, hb), P(B, hw, hb), P(A, hw, ha)], 'top');
    out([P(A, -hw, ha - ta), P(A, hw, ha - ta), P(B, hw, hb - tb), P(B, -hw, hb - tb)], 'under');
    for (const off of [-hw, hw]) out([P(A, off, ha - ta), P(B, off, hb - tb), P(B, off, hb), P(A, off, ha)], 'side');
    for (const off of [-(hw - 0.15), hw - 0.15]) out([P(A, off, ha), P(B, off, hb), P(B, off, hb + 0.9), P(A, off, ha + 0.9)], 'wall');
    for (const off of [-(hw - 0.7), hw - 0.7]) out([P(A, off - 0.08, ha + 0.03), P(B, off - 0.08, hb + 0.03), P(B, off + 0.08, hb + 0.03), P(A, off + 0.08, ha + 0.03)], 'line');
  }
}

export class Chunk {
  base = new THREE.Group();
  detail: THREE.Group | null = null;
  lights: { mesh: THREE.InstancedMesh; state: Int8Array } | null = null;
  far: THREE.Group | null = null;
  colTri: { v: Float32Array; i: Uint32Array } | null = null;
  colPoints: PointCollider[] = [];
  private disposables: { dispose(): void }[] = [];
  readonly cx: number; readonly cz: number;
  constructor(public key: string, public data: ChunkData, public x0: number, public z0: number, public size: number) {
    [this.cx, this.cz] = key.split('_').map(Number);
    this.base.name = `chunk-${key}`;
    this.buildBase();
  }

  private mesh(g: GeoBuilder, mat: THREE.Material, group: THREE.Group, shadow = false) {
    if (g.empty) return;
    const m = new THREE.Mesh(g.build(), mat);
    m.receiveShadow = true; m.castShadow = shadow; m.matrixAutoUpdate = false;
    group.add(m); this.disposables.push(m.geometry);
    return m;
  }

  /** Ground, areas, roads, markings: always visible while the chunk is loaded. */
  private buildBase() {
    const d = this.data, M = getMats();
    const g = new GeoBuilder(), w = new GeoBuilder(), v = new GeoBuilder(), vu = new GeoBuilder();
    const s = this.size, x0 = this.x0, z0 = this.z0;
    g.quad([x0, 0, z0], [x0 + s, 0, z0], [x0 + s, 0, z0 + s], [x0, 0, z0 + s], C.ground, [0, 1, 0]);
    for (const a of d.areas ?? []) {
      const ring: number[][] = []; for (let i = 0; i < a.p.length; i += 2) ring.push([a.p[i], a.p[i + 1]]);
      if (a.t === 'water') w.polygon(ring, 0.05, C.white); else g.polygon(ring, 0.02 + (a.t === 'park' ? 0.01 : 0), C.area[a.t] ?? C.ground);
    }
    const roads = d.roads ?? [];
    for (const r of roads) {
      if (r.t === 'river') { w.ribbon(r.p, r.w / 2, 0.05, C.white); g.ribbon(r.p, r.w / 2 + 2, 0.035, C.area.park); continue; }
      if (r.mg) { // dual carriageway: planted median on the left, sidewalk on the right only
        g.band(r.p, -(r.w / 2 + r.mg / 2 + 0.05), -r.w / 2, 0.065, C.median);
        g.band(r.p, -r.w / 2 - 0.3, -r.w / 2, 0.07, C.curb);
        if (r.s) g.band(r.p, -r.w / 2, r.w / 2 + r.s, 0.06, C.sidewalk);
      } else if (r.s) g.ribbon(r.p, r.w / 2 + r.s, 0.06, C.sidewalk);
    }
    const jn = d.jn ?? [];
    for (let i = 0; i < jn.length; i += 4) g.disc(jn[i], jn[i + 1], jn[i + 3], 0.06, C.sidewalk);
    for (const r of roads) {
      if (r.t === 'river') continue;
      if (DRIVE.has(r.t)) g.ribbon(r.p, r.w / 2, 0.09 + (RANK[r.t.replace('_link', '')] ?? 1) * 0.004, C.asphalt);
      else g.ribbon(r.p, r.w / 2, 0.075, C.foot);
    }
    for (let i = 0; i < jn.length; i += 4) g.disc(jn[i], jn[i + 1], jn[i + 2], 0.115, C.asphalt);
    const mk = d.mk ?? [];
    for (let i = 0; i < mk.length; i += 5) {
      const [t, ax, az, bx, bz] = mk.slice(i, i + 5);
      const len = Math.hypot(bx - ax, bz - az); if (len < 0.2) continue;
      g.rect((ax + bx) / 2, (az + bz) / 2, len, t === 3 ? 0.12 : 0.15, Math.atan2(bx - ax, bz - az), 0.13, t === 0 ? C.yellow : t === 3 ? C.red : C.white);
    }
    const cw = d.cw ?? []; // zebra crossings: stripes parallel to the road, laid across it
    for (let i = 0; i < cw.length; i += 5) {
      const [x, z, ang, width, depth] = cw.slice(i, i + 5);
      const nx = Math.cos(ang), nz = -Math.sin(ang);
      for (let o = -width / 2 + 0.6; o < width / 2 - 0.3; o += 1.0) g.rect(x + nx * o, z + nz * o, depth, 0.5, ang, 0.14, C.white);
    }
    // elevated MRT viaduct deck
    // elevated MRT Green Line viaduct: box-girder deck (10.0–12.2 m) with side noise barriers
    for (const r of d.rail ?? []) {
      v.ribbon(r.p, r.w / 2, 12.2, C.viaduct); vu.ribbon(r.p, r.w / 2 - 0.6, 10.0, C.viaductUnder);
      for (const sd of [-1, 1]) { v.wallAlong(r.p, sd * r.w / 2, 11.2, 13.6, C.barrier); vu.wallAlong(r.p, sd * (r.w / 2 - 0.6), 10.0, 11.2, C.viaductUnder); }
      v.band(r.p, -r.w / 2, -r.w / 2 + 0.01, 11.2, C.viaduct);
    }
    // elevated expressways, flyovers and ramps: concrete deck on piers
    if (d.vd) deckPieces(d.vd, (q, part) => {
      const c = part === 'top' ? C.asphalt : part === 'line' ? C.white : part === 'under' ? C.viaductUnder : part === 'wall' ? C.barrier : C.viaduct;
      const up: P3 | undefined = part === 'top' || part === 'line' ? [0, 1, 0] : part === 'under' ? [0, -1, 0] : undefined;
      (part === 'under' ? vu : v).quad(q[0], q[1], q[2], q[3], c, up);
    });
    for (let i = 0; i < (d.vp?.length ?? 0); i += 5) {
      const [x, z, h, a, w] = d.vp!.slice(i, i + 5), top = h - 1.1;
      v.box(x, top / 2, z, 0.85, top / 2, 0.85, a, C.viaduct); // column
      v.box(x, top - 0.4, z, Math.min(w * 0.38, 7), 0.4, 0.9, a, C.viaduct); // cap beam across the deck
      this.colPoints.push({ x, z, r: 1.0, h: top });
    }
    const groundMesh = this.mesh(g, M.ground, this.base);
    if (groundMesh) groundMesh.castShadow = false;
    this.mesh(w, M.water, this.base);
    if (!v.empty) {
      const deck = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide }); this.disposables.push(deck);
      this.mesh(v, deck, this.base, true); this.mesh(vu, deck, this.base);
    }
    const pil = instanced('pillar', d.pil, 3, M.prop, (o, r) => { o.position.set(r[0], 0, r[1]); o.rotation.y = r[2]; });
    if (pil) this.addInst(this.base, pil);
    for (let i = 0; i < (d.pil?.length ?? 0); i += 3) this.colPoints.push({ x: d.pil![i], z: d.pil![i + 1], r: 1.1, h: 10 });
  }

  private addInst(group: THREE.Group, m: THREE.InstancedMesh) { group.add(m); this.disposables.push({ dispose: () => m.dispose() }); }

  /** Near LOD: detailed buildings, signs, street furniture, and collision data. */
  buildDetail() {
    if (this.detail) return;
    const d = this.data, M = getMats();
    const grp = new THREE.Group(); grp.name = `detail-${this.key}`;
    const b = { plain: new GeoBuilder(), apt: new GeoBuilder(), th: new GeoBuilder(), glass: new GeoBuilder(), ribbon: new GeoBuilder(), stone: new GeoBuilder(), shop: new GeoBuilder(), sign: new GeoBuilder() } as Record<Bucket, GeoBuilder>;
    const ctx: BuildCtx = { b, atlas: new SignAtlas(), ac: [], tanks: [], col: { v: [], i: [] } };
    if (d.vd) deckPieces(d.vd, (q, part) => { // drivable deck and parapets
      if (part !== 'top' && part !== 'wall') return;
      const n = ctx.col.v.length / 3; for (const p of q) ctx.col.v.push(p[0], p[1], p[2]); ctx.col.i.push(n, n + 1, n + 2, n, n + 2, n + 3);
    });
    const blds = d.bld ?? [];
    const done = new Set<typeof blds[number]>();
    for (const bd of blds) if (bd.lm && buildLandmark(bd, ctx)) done.add(bd); // landmarks first so they always get sign atlas slots
    for (const bd of blds) if (!done.has(bd)) buildDetailed(bd, ctx);
    this.mesh(b.plain, M.plain, grp, true);
    for (const k of ['apt', 'th', 'glass', 'ribbon', 'stone'] as const) this.mesh(b[k], M.facade[k], grp, true);
    this.mesh(b.shop, M.shop, grp);
    if (!b.sign.empty) {
      const tex = ctx.atlas.texture();
      const mat = new THREE.MeshLambertMaterial({ map: tex, vertexColors: true, emissive: 0x222222 });
      this.mesh(b.sign, mat, grp); this.disposables.push(tex, mat);
    }
    const P = M.prop;
    const add = (m: THREE.InstancedMesh | null) => m && this.addInst(grp, m);
    add(instanced('ac', ctx.ac, 4, P, (o, r) => { o.position.set(r[0], r[1], r[2]); o.rotation.y = r[3]; }));
    add(instanced('tank', ctx.tanks, 4, P, (o, r) => { o.position.set(r[0], r[1], r[2]); o.scale.setScalar(r[3]); }));
    add(instanced('lamp', d.lamps, 3, P, (o, r) => { o.position.set(r[0], 0, r[1]); o.rotation.y = r[2]; }));
    // trees: one InstancedMesh per model kind (real species where surveyed, see build-map)
    const trees = d.trees ?? [], byModel = new Map<PropKind, { data: number[]; tint: number[] }>();
    for (let i = 0; i < trees.length; i += 3) {
      const n = i / 3, k = TREE_KINDS[d.tk?.[n] ?? (n % 6 === 5 ? 1 : 0)] ?? TREE_KINDS[0];
      const g = byModel.get(k.kind) ?? byModel.set(k.kind, { data: [], tint: [] }).get(k.kind)!;
      g.data.push(trees[i], trees[i + 1], trees[i + 2]); g.tint.push(k.tint);
    }
    const tint = (i: number) => new THREE.Color(1, 1, 1).multiplyScalar(0.85 + ((i * 37) % 23) / 75);
    for (const [kind, g] of byModel) add(instanced(kind, g.data, 3, P, (o, r, i) => {
      o.position.set(r[0], 0, r[1]); o.scale.set(r[2], r[2] * (0.9 + (i % 5) * 0.05), r[2]); o.rotation.y = i * 1.7;
      return tint(i).multiplyScalar(g.tint[i]);
    }));
    add(instanced('bush', d.bu, 3, P, (o, r, i) => { o.position.set(r[0], 0, r[1]); o.scale.set(r[2], r[2] * (0.8 + (i % 4) * 0.12), r[2]); o.rotation.y = i * 2.3; return tint(i * 3); }));
    add(instanced('car', d.pc, 4, P, (o, r) => { o.position.set(r[0], 0, r[1]); o.rotation.y = r[2]; return carColor(r[3]); }));
    // hedges (綠籬) along kerbs and medians, merged into one mesh
    const hg = d.hg ?? [];
    if (hg.length) {
      const hb = new GeoBuilder();
      for (let i = 0; i < hg.length; i += 5) {
        const [ax, az, bx, bz, w] = hg.slice(i, i + 5); const L = Math.hypot(bx - ax, bz - az); if (L < 0.5) continue;
        hb.box((ax + bx) / 2, 0.5, (az + bz) / 2, L / 2, 0.45, w / 2, Math.atan2(-(bz - az), bx - ax), C.hedge.clone().multiplyScalar(0.88 + ((i * 13) % 17) / 70));
      }
      this.mesh(hb, P, grp, true);
    }
    add(instanced('scooter', d.sc, 4, P, (o, r) => { o.position.set(r[0], 0, r[1]); o.rotation.y = r[2]; return scooterColor(r[3]); }));
    add(instanced('busstop', d.bs, 3, P, (o, r) => { o.position.set(r[0], 0, r[1]); }));
    add(instanced('tlPole', d.tl, 7, P, (o, r) => { o.position.set(r[0], 0, r[1]); o.rotation.y = r[2]; }));
    add(instanced('tlArm', d.tl, 7, P, (o, r) => { o.position.set(r[0], 0, r[1]); o.rotation.y = r[2]; o.scale.set(r[3], 1, 1); }));
    add(instanced('tlHead', d.tl, 7, P, (o, r) => {
      const a = r[2]; o.position.set(r[0] + Math.cos(a) * r[3] * 0.8, 5.55, r[1] - Math.sin(a) * r[3] * 0.8); o.rotation.y = a;
    }));
    // the lit lamp of each signal head, switched by updateLights() from the shared signal clock
    const tl = d.tl ?? [];
    if (tl.length) {
      const n = tl.length / 7, m = new THREE.InstancedMesh(litGeo(), litMat(), n);
      m.frustumCulled = false; m.castShadow = false;
      this.lights = { mesh: m, state: new Int8Array(n).fill(-1) };
      this.addInst(grp, m);
      this.updateLights();
    }
    this.detail = grp;
    this.colTri = { v: new Float32Array(ctx.col.v), i: new Uint32Array(ctx.col.i) };
    const pts = (arr: number[] | undefined, stride: number, r: number, h: number) => { for (let i = 0; i < (arr?.length ?? 0); i += stride) this.colPoints.push({ x: arr![i], z: arr![i + 1], r, h }); };
    pts(d.lamps, 3, 0.15, 9); pts(d.tl, 7, 0.15, 6); pts(d.trees, 3, 0.25, 4);
    const pc = d.pc ?? []; // parked cars: two cylinders along the body
    for (let i = 0; i < pc.length; i += 4) for (const k of [-1.2, 1.2]) this.colPoints.push({ x: pc[i] + Math.sin(pc[i + 2]) * k, z: pc[i + 1] + Math.cos(pc[i + 2]) * k, r: 0.9, h: 1.5 });
  }

  buildFar() {
    if (this.far) return;
    const g = new GeoBuilder();
    for (const bd of this.data.bld ?? []) if (!buildLandmarkFar(bd, g)) buildFar(bd, g);
    this.far = new THREE.Group(); this.far.name = `far-${this.key}`;
    this.mesh(g, getMats().plain, this.far);
    const tk = this.data.tk, base = new THREE.Color('#4b8539'); // treeFar blob base colour
    const farC = TREE_KINDS.map((k) => { const c = new THREE.Color(k.far); return new THREE.Color(c.r / base.r, c.g / base.g, c.b / base.b); });
    const ft = instanced('treeFar', this.data.trees, 3, getMats().prop, (o, r, i) => { o.position.set(r[0], 0, r[1]); o.scale.setScalar(r[2]); return tk ? farC[tk[i]] ?? farC[0] : undefined; });
    if (ft) { ft.castShadow = false; this.addInst(this.far, ft); }
  }

  /** Show the current red / amber / green lamp of every signal head (only touches heads whose state changed). */
  updateLights() {
    const L = this.lights, tl = this.data.tl; if (!L || !tl) return;
    let dirty = false;
    for (let i = 0; i < L.state.length; i++) {
      const r = tl.slice(i * 7, i * 7 + 7), st = signalState(r[4], r[5], r[6]);
      if (st === L.state[i]) continue;
      L.state[i] = st; dirty = true;
      const a = r[2], hx = r[0] + Math.cos(a) * r[3] * 0.8, hz = r[1] - Math.sin(a) * r[3] * 0.8, lx = [0.38, 0, -0.38][st];
      _lo.position.set(hx + lx * Math.cos(a) - 0.175 * Math.sin(a), 5.55, hz - lx * Math.sin(a) - 0.175 * Math.cos(a)); _lo.rotation.set(0, a, 0); _lo.updateMatrix();
      L.mesh.setMatrixAt(i, _lo.matrix); L.mesh.setColorAt(i, LIT[st]);
    }
    if (dirty) { L.mesh.instanceMatrix.needsUpdate = true; if (L.mesh.instanceColor) L.mesh.instanceColor.needsUpdate = true; }
  }

  dispose() {
    for (const d of this.disposables) d.dispose();
    this.disposables = [];
    this.base.removeFromParent(); this.detail?.removeFromParent(); this.far?.removeFromParent();
  }
}
