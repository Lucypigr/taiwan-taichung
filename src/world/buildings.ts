import * as THREE from 'three';
import { GeoBuilder, rng, col, type V2, type V3 } from './builder';
import type { BuildingData } from './types';
import { FACADE_U, FACADE_V, SHOP_U, SHOP_V, GENERIC_SIGNS, SignAtlas } from './textures';

export type Bucket = 'plain' | 'apt' | 'th' | 'glass' | 'ribbon' | 'stone' | 'shop' | 'sign';
export interface BuildCtx {
  b: Record<Bucket, GeoBuilder>;
  atlas: SignAtlas;
  ac: number[]; // x,y,z,yaw
  tanks: number[]; // x,y,z,scale
  col: { v: number[]; i: number[] }; // collision trimesh
}

const pal = (a: string[]) => a.map((c) => col(c));
const PAL = {
  th: pal(['#f3efe6', '#e8d9c4', '#d9e2e8', '#efe1d1', '#cfd8cf', '#f5f5f5', '#e3c9b5', '#c9cfd6', '#f0dccc', '#dcd3c0']),
  apt: pal(['#efe9df', '#e2ddd5', '#d8d2c8', '#c9c3b8', '#e8e2da', '#d6dde3', '#ece4d6', '#c7b9a6']),
  // stone-clad residential towers, colours sampled from 七期 street photos
  stone: pal(['#e9dfcb', '#e9dfcb', '#d9c6a5', '#d4d2cc', '#9a6a50', '#6e4a3a', '#a87262', '#c99a86', '#e4d8c0', '#cdb89a']),
  glass: pal(['#ffffff', '#e0ecf5', '#d5e0e8', '#f0f0f0', '#e6efe9']),
  ribbon: pal(['#f3e6cc', '#e9e2d0', '#f2d8c0', '#e6e6e6']),
  roof: pal(['#9c9c96', '#a8a49a', '#8f9296', '#b1aca2']),
  shed: pal(['#5a87b5', '#d9d9d9', '#4f9a8c', '#b9b9b9']),
};
const LOBBY = col('#c9d6de'), WHITE = col('#ffffff'), PILLAR = col('#d8d4cc'), CEIL = col('#bdb8ae'), TEMPLE_WALL = col('#b8433a'), TEMPLE_ROOF = col('#d9762b');

export const toRing = (p: number[]) => { const r: number[][] = []; for (let i = 0; i < p.length; i += 2) r.push([p[i], p[i + 1]]); return r; };
export const ringArea = (r: number[][]) => { let a = 0; for (let i = 0; i < r.length; i++) { const p = r[i], q = r[(i + 1) % r.length]; a += p[0] * q[1] - q[0] * p[1]; } return a / 2; };
export const centroid = (r: number[][]) => { let x = 0, z = 0; for (const p of r) { x += p[0]; z += p[1]; } return [x / r.length, z / r.length]; };
export function pip(p: number[], r: number[][]) {
  let c = false;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) { const a = r[i], b = r[j]; if ((a[1] > p[1]) !== (b[1] > p[1]) && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) c = !c; }
  return c;
}

type Classified = { style: 'apt' | 'th' | 'glass' | 'ribbon' | 'stone' | 'plain'; tower: boolean; town: boolean; mall: boolean; temple: boolean; shed: boolean; tint: THREE.Color; roof: THREE.Color; metalRoof: boolean };
const _hsl = { h: 0, s: 0, l: 0 };
/** Roof colour measured from the orthophoto, de-hazed a little (the mosaic has a warm cast). */
function roofFromPhoto(rgb: number) {
  const c = new THREE.Color().setRGB(((rgb >> 16) & 255) / 255, ((rgb >> 8) & 255) / 255, (rgb & 255) / 255, THREE.SRGBColorSpace);
  c.getHSL(_hsl); return c.setHSL(_hsl.h, _hsl.s * 0.8, Math.min(0.85, _hsl.l * 1.08));
}
/** Saturated blue / teal / green sheet-metal roofs = rooftop additions (頂樓加蓋) or steel sheds. */
function isMetalSheet(rgb: number) {
  const c = new THREE.Color().setRGB(((rgb >> 16) & 255) / 255, ((rgb >> 8) & 255) / 255, (rgb & 255) / 255, THREE.SRGBColorSpace);
  c.getHSL(_hsl); return _hsl.s > 0.22 && _hsl.h > 0.42 && _hsl.h < 0.7 && _hsl.l > 0.2;
}
export function classify(d: BuildingData, A: number): Classified {
  const R = rng(Math.abs(d.id) * 7 + 13);
  const k = d.k, h = d.h;
  const temple = k === 'temple' || k === 'shrine';
  const shed = ['outbuilding', 'shed', 'kiosk', 'garage', 'garages'].includes(k) || h < 4.5;
  const mall = ['commercial', 'retail', 'supermarket'].includes(k) && A > 2500 && h < 45;
  const tower = !mall && (h >= 40 || (['office', 'hotel', 'commercial', 'government'].includes(k) && h >= 24));
  const civic = ['school', 'public', 'government', 'university', 'college', 'train_station', 'hospital'].includes(k);
  const town = !tower && !civic && !mall && h <= 19 && A < 450;
  let style: Classified['style'] = 'apt';
  if (temple || shed) style = 'plain';
  else if (tower) style = R() < (['office', 'hotel', 'commercial', 'government'].includes(k) ? 0.75 : 0.12) ? 'glass' : 'stone';
  else if (!civic && !mall && h >= 22) style = R() < 0.75 ? 'stone' : 'apt'; // mid-rise 華廈
  else if (civic || mall) style = 'ribbon';
  else if (town) style = h <= 18 && (d.g || R() < 0.7) ? 'th' : 'apt';
  const p = style === 'plain' ? (temple ? [TEMPLE_WALL] : PAL.shed) : PAL[style];
  const roofC = d.rc !== undefined ? roofFromPhoto(d.rc) : null;
  return { style, tower, town, mall, temple, shed, tint: shed && roofC ? roofC.clone().multiplyScalar(0.95) : p[Math.floor(R() * p.length)], roof: roofC ?? PAL.roof[Math.floor(R() * PAL.roof.length)], metalRoof: d.rc !== undefined && isMetalSheet(d.rc) };
}

/** Wall loop around a ring between y0..y1. `pick` chooses material bucket per edge. */
export function walls(ctx: BuildCtx, ring: number[][], y0: number, y1: number, pick: (i: number) => { bucket: Bucket; color: THREE.Color; uv: 'facade' | 'shop' | 'none'; vBase?: number }, collide = true) {
  let dist = 0;
  for (let i = 0; i < ring.length; i++) {
    const A = ring[i], B = ring[(i + 1) % ring.length];
    const dx = B[0] - A[0], dz = B[1] - A[1], L = Math.hypot(dx, dz);
    const out: V3 = [dz, 0, -dx];
    const s = pick(i);
    let uvs: [[number, number], [number, number], [number, number], [number, number]] | undefined;
    if (s.uv === 'facade') {
      const vb = s.vBase ?? y0; const u0 = Math.round(dist / 3) * 3 / FACADE_U, u1 = u0 + L / FACADE_U;
      uvs = [[u0, (y0 - vb) / FACADE_V], [u1, (y0 - vb) / FACADE_V], [u1, (y1 - vb) / FACADE_V], [u0, (y1 - vb) / FACADE_V]];
    } else if (s.uv === 'shop') {
      const u0 = (Math.abs(A[0] * 3.1 + A[1]) % 8) / SHOP_U, u1 = u0 + L / SHOP_U;
      uvs = [[u0, y0 / SHOP_V], [u1, y0 / SHOP_V], [u1, y1 / SHOP_V], [u0, y1 / SHOP_V]];
    }
    ctx.b[s.bucket].quad([A[0], y0, A[1]], [B[0], y0, B[1]], [B[0], y1, B[1]], [A[0], y1, A[1]], s.color, out, uvs);
    if (collide) {
      const v = ctx.col.v, n = v.length / 3;
      v.push(A[0], y0, A[1], B[0], y0, B[1], B[0], y1, B[1], A[0], y1, A[1]);
      ctx.col.i.push(n, n + 1, n + 2, n, n + 2, n + 3);
    }
    dist += L;
  }
}
export function roof(ctx: BuildCtx, ring: number[][], y: number, color: THREE.Color, collide = true) {
  ctx.b.plain.polygon(ring, y, color, true);
  if (collide) {
    const contour = ring.map((p) => new THREE.Vector2(p[0], p[1]));
    let tris: number[][] = [];
    try { tris = THREE.ShapeUtils.triangulateShape(contour, []); } catch { /* ignore degenerate */ }
    const n = ctx.col.v.length / 3;
    for (const p of ring) ctx.col.v.push(p[0], y, p[1]);
    for (const t of tris) ctx.col.i.push(n + t[0], n + t[1], n + t[2]);
  }
}
export const scaleRing = (ring: number[][], s: number) => { const c = centroid(ring); return ring.map((p) => [c[0] + (p[0] - c[0]) * s, c[1] + (p[1] - c[1]) * s]); };

/** Detailed (near LOD) building. */
export function buildDetailed(d: BuildingData, ctx: BuildCtx) {
  const ring = toRing(d.p); if (ring.length < 3) return;
  const A = Math.abs(ringArea(ring)); const R = rng(Math.abs(d.id) * 31 + 5);
  const c = classify(d, A);
  const h = d.h, mh = d.mh || 0, GF = 3.6;
  const fe = Math.min(d.fe, ring.length - 1);
  const fA = ring[fe], fB = ring[(fe + 1) % ring.length];
  const fLen = Math.hypot(fB[0] - fA[0], fB[1] - fA[1]);
  const fu = [(fB[0] - fA[0]) / (fLen || 1), (fB[1] - fA[1]) / (fLen || 1)], fout = [fu[1], -fu[0]];
  const fac = (style: Bucket, color = c.tint, vBase = GF) => () => ({ bucket: style, color, uv: 'facade' as const, vBase });

  // ---- elevated structures (MRT station etc.) ----
  if (mh > 0) {
    walls(ctx, ring, mh, h, fac(c.style === 'plain' ? 'ribbon' : (c.style as Bucket), c.tint, mh));
    ctx.b.plain.polygon(ring, mh, CEIL, false);
    roof(ctx, ring, h, c.roof);
    return;
  }
  // ---- temples: red walls + hip roof with swallow-tail-ish eaves ----
  if (c.temple) {
    const wh = Math.min(h, 5);
    walls(ctx, ring, 0, wh, () => ({ bucket: 'plain', color: TEMPLE_WALL, uv: 'none' }));
    roof(ctx, ring, wh, c.roof);
    const eave = scaleRing(ring, 1.15), ct = centroid(ring);
    const top: V3 = [ct[0], wh + 3, ct[1]];
    for (let i = 0; i < eave.length; i++) {
      const a = eave[i], b = eave[(i + 1) % eave.length];
      ctx.b.plain.tri([a[0], wh - 0.3, a[1]], [b[0], wh - 0.3, b[1]], top, TEMPLE_ROOF, undefined, undefined, undefined, [b[1] - a[1], 1, -(b[0] - a[0])]);
    }
    return;
  }
  if (c.shed || h < GF + 1) {
    walls(ctx, ring, 0, h, () => ({ bucket: 'plain', color: c.tint, uv: 'none' }));
    roof(ctx, ring, h, c.tint);
    return;
  }
  const upper: Bucket = c.style === 'plain' ? 'apt' : c.style;
  const shopFront = (c.town || (upper === 'apt' && !c.tower)) && fLen > 3;
  const arcade = shopFront && fLen > 4 && A > 40 && (d.g || R() < 0.8);

  // ---- ground floor ----
  let gRing = ring;
  if (arcade) {
    const dep = Math.min(2.2, Math.sqrt(A) * 0.25);
    gRing = ring.map((p, i) => (i === fe || i === (fe + 1) % ring.length ? [p[0] - fout[0] * dep, p[1] - fout[1] * dep] : p));
    // ceiling of the arcade (騎樓)
    const a2 = gRing[fe], b2 = gRing[(fe + 1) % ring.length];
    ctx.b.plain.quad([fA[0], GF, fA[1]], [fB[0], GF, fB[1]], [b2[0], GF, b2[1]], [a2[0], GF, a2[1]], CEIL, [0, -1, 0]);
    // pillars along the street line
    const np = Math.max(2, Math.round(fLen / 4) + 1);
    for (let k = 0; k < np; k++) {
      const t = 0.25 + (k / (np - 1)) * (fLen - 0.5);
      ctx.b.plain.box(fA[0] + fu[0] * t - fout[0] * 0.25, GF / 2, fA[1] + fu[1] * t - fout[1] * 0.25, 0.25, GF / 2, 0.25, Math.atan2(-fu[1], fu[0]), PILLAR);
    }
  }
  const lobby = c.tower || upper === 'stone';
  walls(ctx, gRing, 0, GF, (i) => (i === fe && shopFront ? { bucket: 'shop', color: WHITE, uv: 'shop' }
    : lobby ? { bucket: i === fe ? 'glass' : upper, color: i === fe ? LOBBY : c.tint, uv: 'facade', vBase: i === fe ? 0 : GF }
    : { bucket: upper, color: c.tint, uv: 'facade', vBase: GF }));

  // ---- upper floors (with podium/tower split for high-rises) ----
  let topRing = ring, topY = h;
  if (c.tower && A > 500 && h > 30 && !d.v) { // official footprints are already split into podium/tower parts
    const podH = GF + 3.3 * 3;
    walls(ctx, ring, GF, podH, fac(upper === 'glass' ? 'ribbon' : upper, c.tint));
    roof(ctx, ring, podH, c.roof);
    topRing = scaleRing(ring, 0.78);
    walls(ctx, topRing, podH, h, fac(upper, c.tint));
    // roof crown
    const crown = scaleRing(topRing, 0.5);
    walls(ctx, crown, h, h + 3, () => ({ bucket: 'plain', color: c.roof, uv: 'none' }), false);
    ctx.b.plain.polygon(crown, h + 3, c.roof);
  } else if (upper === 'stone' && h > 24) {
    // stone tower: darker base course, slight setback for the top floors, cornice + crown frame
    const base = c.tint.clone().multiplyScalar(0.8);
    walls(ctx, ring, GF, GF + 3.3, fac('stone', base));
    const sb = h - 6.6;
    walls(ctx, ring, GF + 3.3, sb, fac('stone', c.tint));
    roof(ctx, ring, sb, c.roof, false);
    topRing = scaleRing(ring, 0.92);
    walls(ctx, topRing, sb, h, fac('stone', c.tint.clone().multiplyScalar(1.04)));
    const cornice = scaleRing(ring, 1.015);
    walls(ctx, cornice, sb - 0.5, sb, () => ({ bucket: 'plain', color: base, uv: 'none' }), false);
    if (A > 120) { // roof crown frame (造型屋頂)
      const crown = scaleRing(topRing, 0.7), cc = base.clone().multiplyScalar(0.95);
      walls(ctx, crown, h, h + 4.5, () => ({ bucket: 'plain', color: cc, uv: 'none' }), false);
      ctx.b.plain.polygon(crown, h + 4.5, cc);
    }
  } else {
    walls(ctx, ring, GF, h, fac(upper, c.tint));
  }
  roof(ctx, topRing, topY, c.roof);

  // ---- rooftop: water tanks (水塔) + rooftop additions (頂樓加蓋) ----
  const ct = centroid(topRing);
  if (!c.tower || R() < 0.5) {
    const nt = 1 + Math.floor(R() * 2);
    for (let k = 0; k < nt; k++) {
      const p = [ct[0] + (R() - 0.5) * 4, ct[1] + (R() - 0.5) * 4];
      if (pip(p, topRing)) ctx.tanks.push(p[0], topY, p[1], 0.8 + R() * 0.5);
    }
  }
  if ((d.rc !== undefined ? c.metalRoof && h < 24 : c.town && R() < 0.2) && A > 40) {
    // oriented box aligned to the front edge, scaled into the footprint
    let umin = 1e9, umax = -1e9, vmin = 1e9, vmax = -1e9;
    for (const p of ring) { const u = (p[0] - ct[0]) * fu[0] + (p[1] - ct[1]) * fu[1], v = (p[0] - ct[0]) * fout[0] + (p[1] - ct[1]) * fout[1]; umin = Math.min(umin, u); umax = Math.max(umax, u); vmin = Math.min(vmin, v); vmax = Math.max(vmax, v); }
    const k = c.metalRoof ? 0.42 : 0.3; // a photo-detected sheet-metal addition covers most of the roof
    const hu = (umax - umin) * k, hv = (vmax - vmin) * (c.metalRoof ? 0.38 : 0.22), cu = (umax + umin) / 2, cv = (vmax + vmin) / 2 - (vmax - vmin) * (c.metalRoof ? 0.05 : 0.15);
    const cx = ct[0] + fu[0] * cu + fout[0] * cv, cz = ct[1] + fu[1] * cu + fout[1] * cv;
    if (pip([cx, cz], ring) && hu > 1 && hv > 1) ctx.b.plain.box(cx, topY + 1.3, cz, hu, 1.3, hv, Math.atan2(-fu[1], fu[0]), c.metalRoof ? c.roof : PAL.shed[Math.floor(R() * 4)]);
  }

  // ---- AC outdoor units on walls (冷氣室外機) ----
  if (upper !== 'glass') {
    let n = 0;
    for (let i = 0; i < ring.length && n < 40; i++) {
      const a = ring[i], b = ring[(i + 1) % ring.length]; const L = Math.hypot(b[0] - a[0], b[1] - a[1]); if (L < 3) continue;
      const u = [(b[0] - a[0]) / L, (b[1] - a[1]) / L], o = [u[1], -u[0]];
      const floors = Math.floor((h - GF) / 3.3);
      for (let f = 0; f < floors && n < 40; f++) for (let s = 1.5; s < L - 1; s += 3) {
        if (R() > (upper === 'stone' ? 0.06 : 0.22)) continue;
        ctx.ac.push(a[0] + u[0] * s + o[0] * 0.3, GF + f * 3.3 + 0.5, a[1] + u[1] * s + o[1] * 0.3, Math.atan2(o[0], o[1])); n++;
      }
    }
  }

  // ---- signboards (中文招牌) ----
  const names = d.s?.length ? d.s : (shopFront && R() < 0.85) ? [GENERIC_SIGNS[Math.floor(R() * GENERIC_SIGNS.length)]] : [];
  const sg = ctx.b.sign;
  const wallPt = (t: number, off: number) => [fA[0] + fu[0] * t + fout[0] * off, fA[1] + fu[1] * t + fout[1] * off];
  if (names.length && fLen > 3) {
    // horizontal board above the shopfront
    const uv = ctx.atlas.horizontal(names[0], d.id);
    if (uv) {
      const w = Math.min(fLen - 0.6, 7), t0 = (fLen - w) / 2; const y0 = GF + 0.25, y1 = y0 + Math.min(1.4, w / 2);
      const p0 = wallPt(t0, 0.12), p1 = wallPt(t0 + w, 0.12);
      sg.quad([p0[0], y0, p0[1]], [p1[0], y0, p1[1]], [p1[0], y1, p1[1]], [p0[0], y1, p0[1]], WHITE, [fout[0], 0, fout[1]], [[uv[2], uv[1]], [uv[0], uv[1]], [uv[0], uv[3]], [uv[2], uv[3]]]);
    }
    // vertical signs sticking out from the facade
    for (let k = 0; k < Math.min(names.length + (R() < 0.5 ? 1 : 0), 2); k++) {
      if (h < GF + 6) break;
      const txt = names[k] ?? GENERIC_SIGNS[Math.floor(R() * GENERIC_SIGNS.length)];
      const vuv = ctx.atlas.vertical(txt, d.id + k * 101); if (!vuv) break;
      const t = k === 0 ? 0.5 : fLen - 0.5; const y0 = GF + 1.8, y1 = y0 + Math.min(5, h - GF - 2.5);
      const a = wallPt(t, 0.2), b = wallPt(t, 1.3);
      const q: [V2, V2, V2, V2] = [[vuv[0], vuv[1]], [vuv[2], vuv[1]], [vuv[2], vuv[3]], [vuv[0], vuv[3]]];
      sg.quad([a[0], y0, a[1]], [b[0], y0, b[1]], [b[0], y1, b[1]], [a[0], y1, a[1]], WHITE, [fu[0], 0, fu[1]], q);
      sg.quad([b[0], y0, b[1]], [a[0], y0, a[1]], [a[0], y1, a[1]], [b[0], y1, b[1]], WHITE, [-fu[0], 0, -fu[1]], q);
    }
  }
  // large name sign for malls / named towers
  if (d.n && (c.mall || c.tower || A > 1500) && fLen > 8) {
    const uv = ctx.atlas.horizontal(d.n, d.id + 3);
    if (uv) {
      const w = Math.min(fLen * 0.7, 26), t0 = (fLen - w) / 2, y1 = topY - 1.5, y0 = y1 - w / 2.2;
      if (y0 > GF + 2) {
        const p0 = wallPt(t0, 0.15), p1 = wallPt(t0 + w, 0.15);
        sg.quad([p0[0], y0, p0[1]], [p1[0], y0, p1[1]], [p1[0], y1, p1[1]], [p0[0], y1, p0[1]], WHITE, [fout[0], 0, fout[1]], [[uv[2], uv[1]], [uv[0], uv[1]], [uv[0], uv[3]], [uv[2], uv[3]]]);
      }
    }
  }
}

/** Far LOD: plain extrusion, single material, no details. */
export function buildFar(d: BuildingData, g: GeoBuilder) {
  const ring = toRing(d.p); if (ring.length < 3) return;
  const c = classify(d, Math.abs(ringArea(ring)));
  const tint = c.style === 'glass' ? col('#8faabb') : c.tint.clone().multiplyScalar(0.92);
  const y0 = d.mh || 0;
  for (let i = 0; i < ring.length; i++) {
    const A = ring[i], B = ring[(i + 1) % ring.length];
    g.quad([A[0], y0, A[1]], [B[0], y0, B[1]], [B[0], d.h, B[1]], [A[0], d.h, A[1]], tint, [B[1] - A[1], 0, -(B[0] - A[0])]);
  }
  g.polygon(ring, d.h, c.roof);
}
