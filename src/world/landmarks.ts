import * as THREE from 'three';
import { GeoBuilder, col, type V3 } from './builder';
import type { BuildingData } from './types';
import { toRing, ringArea, centroid, walls, roof, scaleRing, pip, type Bucket, type BuildCtx } from './buildings';

/**
 * Hand-modelled low-poly landmarks. scripts/build-map.mjs marks buildings with `lm` either on a single
 * replaced outline (one custom model per OSM outline) or on every official footprint inside an outline
 * (shapes and heights stay official, the landmark only changes the styling).
 */
type Ring = number[][];
type Edge = { A: number[]; B: number[]; L: number; u: number[]; o: number[] };

const edges = (r: Ring): Edge[] => r.map((A, i) => {
  const B = r[(i + 1) % r.length], L = Math.hypot(B[0] - A[0], B[1] - A[1]) || 1e-6;
  const u = [(B[0] - A[0]) / L, (B[1] - A[1]) / L];
  return { A, B, L, u, o: [u[1], -u[0]] }; // rings are CCW (x east, z south), so (uz, -ux) points outward
});
/** Polygon offset with mitred corners (positive = outward). */
function offsetRing(r: Ring, d: number): Ring {
  const E = edges(r);
  return r.map((p, i) => {
    const a = E[(i - 1 + r.length) % r.length].o, b = E[i].o;
    let mx = a[0] + b[0], mz = a[1] + b[1]; const l = Math.hypot(mx, mz) || 1; mx /= l; mz /= l;
    const k = d / Math.max(0.35, mx * b[0] + mz * b[1]);
    return [p[0] + mx * k, p[1] + mz * k];
  });
}
/** Minimum-area oriented box over the edge directions. u = long axis. */
function obb(r: Ring) {
  let best = { area: Infinity, c: [0, 0], u: [1, 0], v: [0, 1], hu: 0, hv: 0 };
  for (const e of edges(r)) {
    if (e.L < 2) continue;
    const u = e.u, v = [-u[1], u[0]];
    let a = Infinity, b = -Infinity, c = Infinity, d = -Infinity;
    for (const p of r) { const s = p[0] * u[0] + p[1] * u[1], t = p[0] * v[0] + p[1] * v[1]; a = Math.min(a, s); b = Math.max(b, s); c = Math.min(c, t); d = Math.max(d, t); }
    const area = (b - a) * (d - c);
    if (area < best.area) {
      const sm = (a + b) / 2, tm = (c + d) / 2;
      const c0 = [u[0] * sm + v[0] * tm, u[1] * sm + v[1] * tm];
      best = (b - a) >= (d - c) ? { area, c: c0, u, v, hu: (b - a) / 2, hv: (d - c) / 2 } : { area, c: c0, u: v, v: [-v[0], -v[1]], hu: (d - c) / 2, hv: (b - a) / 2 };
    }
  }
  const at = (s: number, t: number) => [best.c[0] + best.u[0] * s + best.v[0] * t, best.c[1] + best.u[1] * s + best.v[1] * t];
  const rect = (s0: number, s1: number, t0: number, t1: number): Ring => { const q = [at(s0, t0), at(s1, t0), at(s1, t1), at(s0, t1)]; return ringArea(q) < 0 ? q.reverse() : q; };
  return { ...best, at, rect };
}

const solid = (ctx: BuildCtx, ring: Ring, y0: number, y1: number, bucket: Bucket, color: THREE.Color, roofC: THREE.Color, uv: 'facade' | 'none' = bucket === 'plain' ? 'none' : 'facade', vBase = y0) => {
  walls(ctx, ring, y0, y1, () => ({ bucket, color, uv, vBase }));
  roof(ctx, ring, y1, roofC);
};
/** Wall-only band (no collision), e.g. coloured stripes or parapets, slightly proud of the facade. */
const band = (ctx: BuildCtx, ring: Ring, y0: number, y1: number, color: THREE.Color, out = 0.12, bucket: Bucket = 'plain') =>
  walls(ctx, out ? offsetRing(ring, out) : ring, y0, y1, () => ({ bucket, color, uv: bucket === 'plain' ? 'none' : 'facade', vBase: y0 }), false);
/** A flat panel lying on a wall edge: pts are (t along the edge, y) and should be convex. */
function panel(g: GeoBuilder, e: Edge, pts: number[][], off: number, color: THREE.Color) {
  const W = (p: number[]): V3 => [e.A[0] + e.u[0] * p[0] + e.o[0] * off, p[1], e.A[1] + e.u[1] * p[0] + e.o[1] * off];
  const n: V3 = [e.o[0], 0, e.o[1]], c = W(pts.reduce((s, p) => [s[0] + p[0] / pts.length, s[1] + p[1] / pts.length], [0, 0]));
  for (let i = 0; i < pts.length; i++) g.tri(c, W(pts[i]), W(pts[(i + 1) % pts.length]), color, undefined, undefined, undefined, n);
}
/** Coloured sign on an edge (both the text atlas slot and the board). */
function sign(ctx: BuildCtx, e: Edge, text: string, colors: [string, string], t0: number, t1: number, y0: number, y1: number, seed: number, vertical = false) {
  const uv = vertical ? ctx.atlas.vertical(text, seed, colors) : ctx.atlas.horizontal(text, seed, colors); if (!uv) return;
  const P = (t: number, y: number): V3 => [e.A[0] + e.u[0] * t + e.o[0] * 0.2, y, e.A[1] + e.u[1] * t + e.o[1] * 0.2];
  ctx.b.sign.quad(P(t0, y0), P(t1, y0), P(t1, y1), P(t0, y1), WHITE, [e.o[0], 0, e.o[1]], [[uv[2], uv[1]], [uv[0], uv[1]], [uv[0], uv[3]], [uv[2], uv[3]]]);
}
/** Signs on the street-facing edge (and the opposite long edge for big boxes). */
function nameSigns(ctx: BuildCtx, d: BuildingData, ring: Ring, text: string, colors: [string, string], yTop: number, maxW = 30) {
  const E = edges(ring), maxL = Math.max(...E.map((e) => e.L));
  let fe = E[Math.min(d.fe, E.length - 1)];
  if (fe.L < maxL * 0.5) fe = E.reduce((a, b) => (b.L > a.L ? b : a)); // street edge is a short facet (curved corner): use the main facade
  const facing = (e: Edge, s: number) => (e.o[0] * fe.o[0] + e.o[1] * fe.o[1]) * s > 0.6;
  const longest = (s: number) => E.filter((e) => e.L > 8 && facing(e, s)).sort((a, b) => b.L - a.L)[0];
  [longest(1), longest(-1)].forEach((e, k) => {
    if (!e) return;
    const w = Math.min(e.L * 0.6, maxW, text.length * 5.5 + 6), t0 = (e.L - w) / 2, hgt = Math.min(w / 2.2, 12);
    sign(ctx, e, text, colors, t0, t0 + w, yTop - 1 - hgt, yTop - 1, d.id + k * 17);
  });
}
/** Vertical fins (mullions) on every long edge. */
function fins(ctx: BuildCtx, ring: Ring, y0: number, y1: number, step: number, depth: number, color: THREE.Color, max = 160) {
  let n = 0;
  for (const e of edges(ring)) {
    if (e.L < step * 1.5) continue;
    const k = Math.round(e.L / step);
    for (let i = 1; i < k && n < max; i++, n++) {
      const t = (i / k) * e.L;
      ctx.b.plain.box(e.A[0] + e.u[0] * t + e.o[0] * depth / 2, (y0 + y1) / 2, e.A[1] + e.u[1] * t + e.o[1] * depth / 2, 0.18, (y1 - y0) / 2, depth / 2, Math.atan2(-e.u[1], e.u[0]), color);
    }
  }
}
/** Prism with collision (walls + top) for posts and masts. */
function post(ctx: BuildCtx, x: number, z: number, r: number, y0: number, y1: number, color: THREE.Color) {
  ctx.b.plain.cylinder(x, y0, z, r, y1 - y0, color, 6);
  const sq: Ring = [[x - r, z - r], [x + r, z - r], [x + r, z + r], [x - r, z + r]];
  const v = ctx.col.v;
  for (let i = 0; i < 4; i++) { const a = sq[i], b = sq[(i + 1) % 4], n = v.length / 3; v.push(a[0], y0, a[1], b[0], y0, b[1], b[0], y1, b[1], a[0], y1, a[1]); ctx.col.i.push(n, n + 1, n + 2, n, n + 2, n + 3); }
}
const twoSided = (g: GeoBuilder, a: V3, b: V3, c: V3, color: THREE.Color, under: THREE.Color) => {
  g.tri(a, b, c, color, undefined, undefined, undefined, [0, 1, 0]);
  g.tri(a, b, c, under, undefined, undefined, undefined, [0, -1, 0]);
};

const WHITE = col('#ffffff');
const C = (h: string) => col(h);
const GF = 3.6;

// ---------------------------------------------------------------------------------------------
// individual models
// ---------------------------------------------------------------------------------------------

/** Vertical strip on an edge whose half-width varies with height: (t centre, ys[i], ws[i]) -> stacked quads. */
function ladder(g: GeoBuilder, e: Edge, tc: number, ys: number[], ws: number[], off: number, color: THREE.Color) {
  for (let i = 0; i < ys.length - 1; i++) {
    const t = (w: number) => [Math.max(0, tc - w), Math.min(e.L, tc + w)];
    const [a0, b0] = t(ws[i]), [a1, b1] = t(ws[i + 1]);
    if (b0 - a0 < 0.05 && b1 - a1 < 0.05) continue;
    panel(g, e, [[a0, ys[i]], [b0, ys[i]], [b1, ys[i + 1]], [a1, ys[i + 1]]], off, color);
  }
}

/** 臺中國家歌劇院 (Toyo Ito): glass box held by white curved "catenoid" shells that flare into the roof and the ground. */
function opera(d: BuildingData, ring: Ring, ctx: BuildCtx) {
  const h = d.h, white = C('#f6f6f2'), shade = C('#e3e3de');
  walls(ctx, ring, 0, h, () => ({ bucket: 'glass', color: C('#9cc0c8'), uv: 'facade', vBase: 0 }));
  roof(ctx, ring, h, C('#e6e4dd'));
  ctx.b.plain.polygon(offsetRing(ring, -6), h + 0.06, C('#86a564')); // roof garden
  // flared white roof edge
  const lip = offsetRing(ring, 1.6);
  walls(ctx, lip, h - 0.4, h + 0.8, () => ({ bucket: 'plain', color: white, uv: 'none' }), false);
  ctx.b.plain.polygon(lip, h + 0.8, white); ctx.b.plain.polygon(lip, h - 0.4, shade, false);
  const g = ctx.b.plain, N = 14, ys = Array.from({ length: N + 1 }, (_, i) => (i / N) * h);
  for (const e of edges(ring)) {
    if (e.L < 12) continue;
    const n = Math.max(1, Math.round(e.L / 26)), bay = e.L / n;
    // two tiers of openings: shells are wide at the ground, at mid-height and under the roof, narrow in between
    const ym = h * 0.48;
    const wAt = (y: number) => { const u = y < ym ? (ym - y) / ym : (y - ym) / (h - ym); const v = y < ym ? 1 - u : u; return Math.max(1.4, bay * 0.5 * Math.pow(Math.abs(2 * (y < ym ? y / ym : (y - ym) / (h - ym)) - 1), 3)) * (0.9 + 0.1 * v); };
    for (let k = 0; k <= n; k++) ladder(g, e, k * bay, ys, ys.map(wAt), 0.12, white);
    panel(g, e, [[0, 0], [e.L, 0], [e.L, 0.9], [0, 0.9]], 0.13, white);
    panel(g, e, [[0, ym - 1.2], [e.L, ym - 1.2], [e.L, ym + 1.2], [0, ym + 1.2]], 0.13, white);
    panel(g, e, [[0, h - 2.2], [e.L, h - 2.2], [e.L, h], [0, h]], 0.13, white);
  }
  nameSigns(ctx, d, ring, '臺中國家歌劇院', ['#f6f6f2', '#333333'], 6, 24);
}

/** 臺中市政府 臺灣大道市政大樓: long white-grid slab, two wings and a central glass gateway under a bridge. */
function cityhall(d: BuildingData, ring: Ring, ctx: BuildCtx) {
  const h = d.h, o = obb(ring), white = C('#eef0ef'), roofC = C('#cfd2d2');
  const g0 = o.hu * 0.13, bridgeY = h * 0.58;
  const wingA = o.rect(-o.hu, -g0, -o.hv, o.hv), wingB = o.rect(g0, o.hu, -o.hv, o.hv);
  for (const w of [wingA, wingB]) {
    solid(ctx, w, 0, GF, 'glass', C('#b9c9d2'), roofC, 'facade', 0);
    walls(ctx, w, GF, h, () => ({ bucket: 'ribbon', color: white, uv: 'facade', vBase: GF }));
    roof(ctx, w, h, roofC);
    fins(ctx, w, GF, h, 3.2, 0.7, white, 90);
  }
  const bridge = o.rect(-g0, g0, -o.hv, o.hv);
  walls(ctx, bridge, bridgeY, h, () => ({ bucket: 'glass', color: C('#d6e2ea'), uv: 'facade', vBase: bridgeY }));
  roof(ctx, bridge, h, roofC);
  ctx.b.plain.polygon(bridge, bridgeY, C('#e8e8e4'), false);
  // glass atrium in the gateway
  const atr = o.rect(-g0, g0, -o.hv * 0.45, o.hv * 0.45);
  solid(ctx, atr, 0, bridgeY, 'glass', C('#c8d8e2'), roofC, 'facade', 0);
  // the thin roof canopy that caps the whole slab
  const cap = o.rect(-o.hu - 2, o.hu + 2, -o.hv - 2, o.hv + 2);
  band(ctx, cap, h + 2.2, h + 3, white, 0);
  ctx.b.plain.polygon(cap, h + 3, roofC); ctx.b.plain.polygon(cap, h + 2.2, white, false);
  for (const s of [-1, -0.5, 0.5, 1]) for (const t of [-1, 1]) { const p = o.at(s * (o.hu - 1), t * (o.hv - 1)); ctx.b.plain.box(p[0], h + 1.1, p[1], 0.5, 1.1, 0.5, 0, white); }
  const E = edges(bridge).filter((e) => Math.abs(e.u[0] * o.u[0] + e.u[1] * o.u[1]) > 0.9);
  for (const [k, e] of E.entries()) sign(ctx, e, '臺中市政府', ['#eef0ef', '#7a1f1f'], e.L * 0.15, e.L * 0.85, bridgeY + 1, bridgeY + 1 + e.L * 0.7 / 4.2, d.id + k);
}

/** Glass/stone towers with a lobby, banding and a crown. */
type TowerSpec = { bucket: Bucket; wall: string; base?: string; stripe?: string; every?: number; fin?: string; crown?: 'frame' | 'spire' | 'glass' | 'slope'; roofC?: string; signText?: string; signC?: [string, string]; finStep?: number };
function tower(d: BuildingData, ring: Ring, ctx: BuildCtx, s: TowerSpec) {
  const h = d.h, wall = C(s.wall), roofC = C(s.roofC ?? '#a9aba8'), A = Math.abs(ringArea(ring));
  walls(ctx, ring, 0, GF, (i) => ({ bucket: 'glass', color: i === d.fe ? C('#c9d6de') : (s.base ? C(s.base) : wall), uv: 'facade', vBase: 0 }));
  const sb = s.crown === 'glass' ? h - 7 : h;
  walls(ctx, ring, GF, sb, () => ({ bucket: s.bucket, color: wall, uv: 'facade', vBase: GF }));
  if (s.base) band(ctx, ring, GF, GF + 3.3, C(s.base), 0.05, s.bucket);
  if (s.stripe) for (let y = GF + 3.3 * (s.every ?? 4); y < sb - 2; y += 3.3 * (s.every ?? 4)) band(ctx, ring, y - 0.35, y + 0.35, C(s.stripe), 0.15);
  if (s.fin) fins(ctx, ring, GF, sb, s.finStep ?? 3, 0.45, C(s.fin), 120);
  let top = sb;
  if (s.crown === 'glass') {
    const r2 = offsetRing(ring, -0.6);
    walls(ctx, r2, sb, h, () => ({ bucket: 'glass', color: C('#bcd2de'), uv: 'facade', vBase: sb }));
    roof(ctx, ring, sb, roofC, false); top = h; roof(ctx, r2, h, roofC);
  } else roof(ctx, ring, h, roofC);
  if (s.crown === 'frame' && A > 150) {
    const fr = offsetRing(ring, -0.4), fc = s.base ? C(s.base) : wall.clone().multiplyScalar(0.9);
    walls(ctx, fr, top, top + 7, () => ({ bucket: 'plain', color: fc, uv: 'none' }), false);
    walls(ctx, offsetRing(ring, -1.1).reverse(), top, top + 7, () => ({ bucket: 'plain', color: fc.clone().multiplyScalar(0.85), uv: 'none' }), false);
    ctx.b.plain.polygon(offsetRing(ring, -0.4), top + 7, fc);
  }
  if (s.crown === 'spire') {
    const c = centroid(ring);
    ctx.b.plain.cylinder(c[0], top, c[1], 3, 8, roofC, 8);
    ctx.b.plain.cylinder(c[0], top + 8, c[1], 0.5, Math.min(30, h * 0.2), C('#d9dcdf'), 6);
  }
  if (s.crown === 'slope') {
    const o = obb(ring), lo = o.rect(-o.hu, o.hu, -o.hv, o.hv);
    const y = (p: number[]) => top + 8 * (((p[0] - o.c[0]) * o.u[0] + (p[1] - o.c[1]) * o.u[1]) / o.hu * 0.5 + 0.5);
    const p3 = lo.map((p) => [p[0], y(p), p[1]] as V3);
    ctx.b.glass.tri(p3[0], p3[1], p3[2], C('#c6d8e2'), [0, 0], [1, 0], [1, 1], [0, 1, 0]); ctx.b.glass.tri(p3[0], p3[2], p3[3], C('#c6d8e2'), [0, 0], [1, 1], [0, 1], [0, 1, 0]);
    for (let i = 0; i < 4; i++) { const a = lo[i], b = lo[(i + 1) % 4]; ctx.b.plain.quad([a[0], top, a[1]], [b[0], top, b[1]], p3[(i + 1) % 4], p3[i], wall, [b[1] - a[1], 0, -(b[0] - a[0])]); }
  }
  if (s.signText && h > 20) nameSigns(ctx, d, ring, s.signText, s.signC ?? ['#ffffff', '#333333'], top, 18);
}

/** Department stores / big boxes: mostly blank cladding, glass strips, logo colours. */
type StoreSpec = { wall: string; bucket?: Bucket; glass?: string; bands?: [number, number, string][]; text: string; signC: [string, string]; vsign?: boolean; screen?: boolean; roofC?: string };
function store(d: BuildingData, ring: Ring, ctx: BuildCtx, s: StoreSpec) {
  const h = d.h, wall = C(s.wall), bucket = s.bucket ?? 'plain';
  walls(ctx, ring, 0, GF, (i) => ({ bucket: 'shop', color: WHITE, uv: 'shop' as const, vBase: 0, ...(i === d.fe ? {} : { bucket: 'glass' as Bucket, color: C('#b8c6cf'), uv: 'facade' as const }) }));
  walls(ctx, ring, GF, h, () => ({ bucket, color: wall, uv: bucket === 'plain' ? 'none' : 'facade', vBase: GF }));
  roof(ctx, ring, h, C(s.roofC ?? '#9fa19e'));
  band(ctx, ring, GF, GF + 0.6, wall.clone().multiplyScalar(0.8), 0.6); // canopy over the entrances
  for (const [y0, y1, c] of s.bands ?? []) band(ctx, ring, y0 < 0 ? h + y0 : y0, y1 <= 0 ? h + y1 : y1, C(c), 0.1);
  if (s.glass) {
    const gc = C(s.glass);
    for (const e of edges(ring)) {
      if (e.L < 20) continue;
      const n = Math.floor(e.L / 24);
      for (let k = 0; k <= n; k++) { const t = n ? 4 + (k / n) * (e.L - 8) : e.L / 2; panel(ctx.b.plain, e, [[t - 2, GF + 1], [t + 2, GF + 1], [t + 2, h - 4], [t - 2, h - 4]], 0.08, gc); }
    }
  }
  const E = edges(ring), fe = E[Math.min(d.fe, E.length - 1)];
  if (s.screen && fe.L > 20) panel(ctx.b.plain, fe, [[fe.L * 0.2, h * 0.35], [fe.L * 0.55, h * 0.35], [fe.L * 0.55, h * 0.78], [fe.L * 0.2, h * 0.78]], 0.15, C('#2a6fb5'));
  nameSigns(ctx, d, ring, s.text, s.signC, h, 34);
  if (s.vsign) {
    const e = E.filter((x) => x.L > 10).sort((a, b) => b.L - a.L)[0];
    if (e) sign(ctx, e, s.text, s.signC, 1, 6, h * 0.25, h - 4, d.id + 5, true);
  }
}

/** 萬和宮 and similar temples: stone base, red walls and columns, curved double-eaved hip roof with ridge ornaments. */
function temple(d: BuildingData, ring: Ring, ctx: BuildCtx) {
  const o = obb(ring), small = d.h < 6, wh = small ? Math.max(2.6, d.h - 1.2) : Math.min(Math.max(4, d.h - 3), 7);
  solid(ctx, offsetRing(ring, 0.3), 0, 0.6, 'plain', C('#b8b2a6'), C('#b8b2a6'));
  walls(ctx, ring, 0.6, wh, () => ({ bucket: 'plain', color: C('#b23a2e'), uv: 'none' }));
  if (!small) for (const e of edges(ring)) { if (e.L < 4) continue; const n = Math.round(e.L / 3); for (let k = 0; k <= n; k++) { const t = (k / n) * e.L; post(ctx, e.A[0] + e.u[0] * t + e.o[0] * 0.5, e.A[1] + e.u[1] * t + e.o[1] * 0.5, 0.25, 0.6, wh, C('#9e2a22')); } }
  roof(ctx, ring, wh, C('#8a4a2a'));
  const tile = C('#8f3d2a'), tileU = C('#5e2a1f'), ridge = C('#e3b04b'), g = ctx.b.plain;
  const hipRoof = (y: number, ex: number, rise: number, inset: number) => {
    const hu = o.hu + ex, hv = o.hv + ex, r = Math.max(0.5, hu - hv * inset);
    const P = (s: number, t: number, yy: number): V3 => { const p = o.at(s, t); return [p[0], yy, p[1]]; };
    const lift = 1.1; // upturned eave corners
    const c = [P(-hu, -hv, y + lift), P(hu, -hv, y + lift), P(hu, hv, y + lift), P(-hu, hv, y + lift)];
    const m = [P(0, -hv, y), P(0, hv, y)];
    const r0 = P(-r, 0, y + rise), r1 = P(r, 0, y + rise);
    for (const [a, b, cc] of [[c[0], m[0], r0], [m[0], c[1], r1], [m[0], r1, r0], [c[2], m[1], r1], [m[1], c[3], r0], [m[1], r0, r1], [c[1], c[2], r1], [c[3], c[0], r0]] as V3[][]) twoSided(g, a, b, cc, tile, tileU);
    const rc = o.at(0, 0), yaw = Math.atan2(-o.u[1], o.u[0]);
    g.box(rc[0], y + rise + 0.3, rc[1], r + 0.6, 0.3, 0.3, yaw, ridge);
    for (const sgn of [-1, 1]) { const p = o.at(sgn * (r + 0.9), 0); g.box(p[0], y + rise + 0.9, p[1], 0.9, 0.22, 0.22, yaw + sgn * 0.6, ridge); } // swallow tails
    if (!small && r > 2) { g.box(rc[0], y + rise + 1.1, rc[1], 0.9, 0.5, 0.35, yaw, C('#2f8f6a')); g.box(rc[0], y + rise + 1.9, rc[1], 0.35, 0.35, 0.35, yaw, C('#e04a2e')); } // ridge ornament (剪黏)
  };
  const rise = small ? Math.min(1.8, o.hv * 0.5) : Math.min(4.2, o.hv * 0.75);
  hipRoof(wh, small ? 0.8 : 1.4, rise, 1);
  if (o.hu > 5 && d.h >= 8) hipRoof(wh + rise * 0.55, -o.hv * 0.3, Math.min(3, o.hv * 0.6), 0.8); // upper tier (重簷)
  if (d.n) nameSigns(ctx, d, ring, d.n, ['#1d3f8f', '#f3d36b'], wh, 8);
}

/** 圓滿戶外劇場: white tensile membrane peaks on masts over the stage, open-air lawn seating. */
function tent(d: BuildingData, ring: Ring, ctx: BuildCtx) {
  const o = obb(ring), c = centroid(ring), white = C('#f6f6f2'), under = C('#dcdcd6');
  // stage house on the far side from the street
  const E = edges(ring), fe = E[Math.min(d.fe, E.length - 1)];
  const back = [c[0] - fe.o[0] * o.hv * 0.55, c[1] - fe.o[1] * o.hv * 0.55];
  const sx = [-fe.o[1], fe.o[0]];
  const stage: Ring = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => [back[0] + sx[0] * a * 16 + fe.o[0] * b * 7, back[1] + sx[1] * a * 16 + fe.o[1] * b * 7]);
  solid(ctx, ringArea(stage) < 0 ? stage.reverse() : stage, 0, 1.2, 'plain', C('#cfc9bd'), C('#8b7d6b'));
  const N = 5;
  for (let k = 0; k < N; k++) {
    const a = (k / (N - 1) - 0.5) * 2.2;
    const px = back[0] + sx[0] * Math.sin(a) * 26 + fe.o[0] * (Math.cos(a) * 22 - 10), pz = back[1] + sx[1] * Math.sin(a) * 26 + fe.o[1] * (Math.cos(a) * 22 - 10);
    if (!pip([px, pz], ring)) continue;
    const top = d.h + (k % 2) * 2, R = 11;
    post(ctx, px, pz, 0.35, 0, top + 1.5, C('#d0d3d6'));
    const ring6: V3[] = []; for (let i = 0; i < 6; i++) { const t = (i / 6) * Math.PI * 2 + a; ring6.push([px + Math.cos(t) * R, top - 6 + (i % 2) * 1.6, pz + Math.sin(t) * R]); }
    for (let i = 0; i < 6; i++) twoSided(ctx.b.plain, ring6[i], ring6[(i + 1) % 6], [px, top, pz], white, under);
  }
}

/** 捷運綠線 elevated station: glazed concourse box and a silver vault roof. */
function mrt(d: BuildingData, ring: Ring, ctx: BuildCtx) {
  const mh = d.mh || 0, h = d.h, o = obb(ring);
  walls(ctx, ring, mh, h - 1, () => ({ bucket: 'glass', color: C('#d3dee4'), uv: 'facade', vBase: mh }));
  ctx.b.plain.polygon(ring, mh, C('#eeece6'), false);
  roof(ctx, ring, h - 1, C('#c5c8ca'));
  band(ctx, ring, mh, mh + 1.2, C('#7fbf3f'), 0.1); // green line livery
  const seg = 8, hu = o.hu + 3, hv = o.hv + 1.5, rise = Math.min(5, o.hv * 0.45), roofC = C('#e3e6e8'), under = C('#bfc3c6');
  for (let i = 0; i < seg; i++) {
    const a0 = Math.PI * (i / seg), a1 = Math.PI * ((i + 1) / seg);
    const t0 = -Math.cos(a0) * hv, t1 = -Math.cos(a1) * hv, y0 = h - 1.5 + Math.sin(a0) * rise, y1 = h - 1.5 + Math.sin(a1) * rise;
    const P = (s: number, t: number, y: number): V3 => { const p = o.at(s, t); return [p[0], y, p[1]]; };
    const q = [P(-hu, t0, y0), P(hu, t0, y0), P(hu, t1, y1), P(-hu, t1, y1)];
    twoSided(ctx.b.plain, q[0], q[1], q[2], roofC, under); twoSided(ctx.b.plain, q[0], q[2], q[3], roofC, under);
  }
}

/** 科博館熱帶雨林溫室: glass greenhouse rising to a ridge. */
function greenhouse(d: BuildingData, ring: Ring, ctx: BuildCtx) {
  const h = d.h, wh = h * 0.3, c = centroid(ring), gl = C('#b9d6d9');
  walls(ctx, ring, 0, wh, () => ({ bucket: 'glass', color: gl, uv: 'facade', vBase: 0 }));
  const top: V3 = [c[0], h, c[1]];
  for (const e of edges(ring)) ctx.b.glass.tri([e.A[0], wh, e.A[1]], [e.B[0], wh, e.B[1]], top, gl, [0, 0], [e.L / 12, 0], [e.L / 24, (h - wh) / 6], [e.o[0], 1, e.o[1]]);
  roof(ctx, scaleRing(ring, 0.01), wh, gl); // collision cap only
  const r = scaleRing(ring, 0.5); for (const p of r) ctx.b.plain.box(p[0], (wh + h) / 2, p[1], 0.15, (h - wh) / 2, 0.15, 0, C('#e8ecec'));
}

/** Styled official footprint (keeps shape and height). */
function styled(d: BuildingData, ring: Ring, ctx: BuildCtx, bucket: Bucket, wall: string, roofC: string, signC?: [string, string]) {
  const h = d.h;
  if (h < GF + 1) { solid(ctx, ring, 0, h, 'plain', C(wall), C(roofC)); return; }
  walls(ctx, ring, 0, GF, (i) => ({ bucket: i === d.fe ? 'glass' : bucket, color: i === d.fe ? C('#c9d6de') : C(wall), uv: 'facade', vBase: 0 }));
  walls(ctx, ring, GF, h, () => ({ bucket, color: C(wall), uv: 'facade', vBase: GF }));
  roof(ctx, ring, h, C(roofC));
  band(ctx, ring, h, h + 1, C(wall).multiplyScalar(0.9), 0);
  if (d.n && signC && Math.abs(ringArea(ring)) > 600) nameSigns(ctx, d, ring, d.n.replace(/^國立|^臺中市立?|^台中/, ''), signC, h, 30);
}

// ---------------------------------------------------------------------------------------------
type Builder = (d: BuildingData, ring: Ring, ctx: BuildCtx) => void;
const BUILDERS: Record<string, Builder> = {
  opera, cityhall, temple, tent, mrt, greenhouse,
  council: (d, r, c) => tower(d, r, c, { bucket: 'ribbon', wall: '#eceae4', fin: '#f7f6f2', finStep: 2.6, crown: 'glass', signText: '臺中市議會', signC: ['#eceae4', '#1f3a68'] }),
  lin: (d, r, c) => tower(d, r, c, { bucket: 'glass', wall: '#7f97a8', fin: '#eef0f0', finStep: 4.5, crown: 'frame', base: '#5f6a72', signText: '林酒店', signC: ['#2b2f33', '#d9b36c'] }),
  baohui: (d, r, c) => tower(d, r, c, { bucket: 'glass', wall: '#93a7b5', fin: '#d7dde0', finStep: 3.2, crown: 'frame', base: '#5c656c', roofC: '#8e979c' }),
  intercon: (d, r, c) => tower(d, r, c, { bucket: 'glass', wall: '#a7bccb', fin: '#d9dee2', finStep: 3.5, crown: 'slope', signText: '洲際酒店', signC: ['#20262c', '#d7c39a'] }),
  splendor: (d, r, c) => d.h > 50 ? tower(d, r, c, { bucket: 'glass', wall: '#8fa6b6', stripe: '#d8dcdf', every: 3, crown: 'spire', base: '#b7b2a8' }) : styled(d, r, c, 'stone', '#d8d2c6', '#a7a49e'),
  evergreen: (d, r, c) => d.h > 30 ? tower(d, r, c, { bucket: 'stone', wall: '#c9b9a2', base: '#8b6e55', crown: 'frame', signText: '長榮桂冠酒店', signC: ['#1f5b3a', '#ffffff'] }) : styled(d, r, c, 'stone', '#c9b9a2', '#a39b90'),
  sogo: (d, r, c) => d.h > 60 ? tower(d, r, c, { bucket: 'stone', wall: '#eeeee8', stripe: '#d6d6d0', every: 6, crown: 'frame' }) : store(d, r, c, { wall: '#f1f0ea', text: '廣三SOGO', signC: ['#f1f0ea', '#e60012'], vsign: true }),
  shinkong: (d, r, c) => store(d, r, c, { wall: '#ece4d4', glass: '#6f8796', text: '新光三越', signC: ['#ece4d4', '#c8102e'], vsign: true, bands: [[-2.5, 0, '#d8cdb8']] }),
  topcity: (d, r, c) => store(d, r, c, { wall: '#cfd4d8', bucket: 'glass', text: '大遠百', signC: ['#ffffff', '#d6001c'], vsign: true, bands: [[-3, 0, '#e9ecee']] }),
  tiger: (d, r, c) => store(d, r, c, { wall: '#3a3f45', text: '老虎城', signC: ['#f08a00', '#ffffff'], screen: true, bands: [[-1.5, 0, '#f08a00']] }),
  ikea: (d, r, c) => store(d, r, c, { wall: '#0a5aa6', text: 'IKEA', signC: ['#ffda1a', '#0a5aa6'], bands: [[-3.2, -0.6, '#ffda1a']], roofC: '#8f9496' }),
  carrefour: (d, r, c) => d.h < GF + 1 ? styled(d, r, c, 'plain', '#efefec', '#a2a4a3') : store(d, r, c, { wall: '#efefec', text: '家樂福', signC: ['#ffffff', '#1e4fa1'], bands: [[-3, -2, '#1e4fa1'], [-2, -1.2, '#e2001a']] }),
  cmp: (d, r, c) => { // vertical garden facade: planter ledges on every floor
    styled(d, r, c, 'apt', '#7a807b', '#7d9a5e'); // dark grey planter grid with greenery spilling over every ledge
    for (let y = GF + 3.3; y < d.h - 1; y += 3.3) band(c, r, y - 1.1, y, C('#4f7f3a'), 0.4);
    nameSigns(c, d, r, '勤美誠品', ['#f4f1e8', '#2f5f2a'], GF + 7, 16);
  },
  ntmofa: (d, r, c) => styled(d, r, c, 'stone', '#c99d86', '#b5a99c', ['#c99d86', '#ffffff']),
  dadun: (d, r, c) => styled(d, r, c, 'stone', '#b9826a', '#a69a8c', ['#b9826a', '#ffffff']),
  nmns: (d, r, c) => styled(d, r, c, 'stone', '#9c6f58', '#8f8a80', ['#9c6f58', '#f4e9c8']),
};
const FAR: Record<string, [string, string]> = {
  opera: ['#c9dde0', '#86a564'], cityhall: ['#eef0ef', '#cfd2d2'], council: ['#eceae4', '#bcd2de'], lin: ['#7f97a8', '#a9aba8'], baohui: ['#93a7b5', '#8e979c'], intercon: ['#a7bccb', '#c6d8e2'],
  splendor: ['#8fa6b6', '#a9aba8'], evergreen: ['#c9b9a2', '#a39b90'], sogo: ['#eeeee8', '#9fa19e'], shinkong: ['#ece4d4', '#9fa19e'], topcity: ['#cfd4d8', '#9fa19e'], tiger: ['#3a3f45', '#9fa19e'],
  ikea: ['#0a5aa6', '#8f9496'], carrefour: ['#efefec', '#a2a4a3'], cmp: ['#66775f', '#7d9a5e'], ntmofa: ['#c99d86', '#b5a99c'], dadun: ['#b9826a', '#a69a8c'], nmns: ['#9c6f58', '#8f8a80'],
  temple: ['#b23a2e', '#8f3d2a'], greenhouse: ['#b9d6d9', '#b9d6d9'], mrt: ['#d3dee4', '#e3e6e8'],
};

/** Near LOD landmark model; returns false when `d` is not a (known) landmark. */
export function buildLandmark(d: BuildingData, ctx: BuildCtx): boolean {
  const f = d.lm && BUILDERS[d.lm]; if (!f) return false;
  const ring = toRing(d.p); if (ring.length < 3) return true;
  f(d, ringArea(ring) < 0 ? ring.reverse() : ring, ctx);
  return true;
}
/** Far LOD: plain extrusion in the landmark's colours. */
export function buildLandmarkFar(d: BuildingData, g: GeoBuilder): boolean {
  const cs = d.lm && FAR[d.lm]; if (!cs) return false;
  if (d.lm === 'tent') return true;
  const ring = toRing(d.p); if (ring.length < 3) return true;
  const wall = col(cs[0]).multiplyScalar(0.94), y0 = d.mh || 0;
  for (let i = 0; i < ring.length; i++) {
    const A = ring[i], B = ring[(i + 1) % ring.length];
    g.quad([A[0], y0, A[1]], [B[0], y0, B[1]], [B[0], d.h, B[1]], [A[0], d.h, A[1]], wall, [B[1] - A[1], 0, -(B[0] - A[0])]);
  }
  g.polygon(ring, d.h, col(cs[1]));
  return true;
}
