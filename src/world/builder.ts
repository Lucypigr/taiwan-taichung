import * as THREE from 'three';

/** Lightweight non-indexed geometry accumulator with flat normals, vertex colors and UVs. */
export class GeoBuilder {
  pos: number[] = [];
  nor: number[] = [];
  col: number[] = [];
  uv: number[] = [];

  get empty() { return this.pos.length === 0; }

  /** Triangle; flips winding so the face normal points along `want` when given. */
  tri(a: V3, b: V3, c: V3, color: THREE.Color, ua?: V2, ub?: V2, uc?: V2, want?: V3) {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    if (want && nx * want[0] + ny * want[1] + nz * want[2] < 0) {
      [b, c] = [c, b]; [ub, uc] = [uc, ub]; nx = -nx; ny = -ny; nz = -nz;
    }
    const l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l;
    for (const [p, t] of [[a, ua], [b, ub], [c, uc]] as [V3, V2 | undefined][]) {
      this.pos.push(p[0], p[1], p[2]);
      this.nor.push(nx, ny, nz);
      this.col.push(color.r, color.g, color.b);
      this.uv.push(t ? t[0] : 0, t ? t[1] : 0);
    }
  }

  /** Quad a-b-c-d (in order around the face). */
  quad(a: V3, b: V3, c: V3, d: V3, color: THREE.Color, want?: V3, uvs?: [V2, V2, V2, V2]) {
    this.tri(a, b, c, color, uvs?.[0], uvs?.[1], uvs?.[2], want);
    this.tri(a, c, d, color, uvs?.[0], uvs?.[2], uvs?.[3], want);
  }

  /** Axis-free box from center, half sizes and yaw. */
  box(cx: number, cy: number, cz: number, hx: number, hy: number, hz: number, yaw: number, color: THREE.Color) {
    const c = Math.cos(yaw), s = Math.sin(yaw);
    const P = (x: number, y: number, z: number): V3 => [cx + x * c + z * s, cy + y, cz - x * s + z * c];
    const v = [P(-hx, -hy, -hz), P(hx, -hy, -hz), P(hx, -hy, hz), P(-hx, -hy, hz), P(-hx, hy, -hz), P(hx, hy, -hz), P(hx, hy, hz), P(-hx, hy, hz)];
    const faces: [number, number, number, number][] = [[4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7], [0, 3, 2, 1]];
    const ctr: V3 = [cx, cy, cz];
    for (const f of faces) {
      const m = f.map((i) => v[i]);
      const fc: V3 = [(m[0][0] + m[2][0]) / 2 - ctr[0], (m[0][1] + m[2][1]) / 2 - ctr[1], (m[0][2] + m[2][2]) / 2 - ctr[2]];
      this.quad(m[0], m[1], m[2], m[3], color, fc);
    }
  }

  /** Flat polygon (x,z ring) at height y, facing up (or down). */
  polygon(ring: number[][], y: number, color: THREE.Color, up = true, uvScale = 0) {
    const contour = ring.map((p) => new THREE.Vector2(p[0], p[1]));
    let tris: number[][];
    try { tris = THREE.ShapeUtils.triangulateShape(contour, []); } catch { return; }
    const want: V3 = [0, up ? 1 : -1, 0];
    for (const t of tris) {
      const [a, b, c] = t.map((i) => ring[i]);
      const uv = (p: number[]): V2 => [p[0] * uvScale, p[1] * uvScale];
      this.tri([a[0], y, a[1]], [b[0], y, b[1]], [c[0], y, c[1]], color, uv(a), uv(b), uv(c), want);
    }
  }

  /** Flat ribbon along a polyline (flattened x,z array) — roads, sidewalks, rivers. */
  ribbon(p: number[], half: number, y: number, color: THREE.Color) { this.band(p, -half, half, y, color); }

  /** Polyline offset edges (miter-joined). Positive offsets are to the right of travel (x east, z south). */
  static offsets(p: number[], off: number, y: number): V3[] {
    const n = p.length / 2, out: V3[] = [];
    for (let i = 0; i < n; i++) {
      const x = p[i * 2], z = p[i * 2 + 1];
      let nx = 0, nz = 0;
      for (const [a, b] of [[i - 1, i], [i, i + 1]]) {
        if (a < 0 || b >= n) continue;
        const dx = p[b * 2] - p[a * 2], dz = p[b * 2 + 1] - p[a * 2 + 1]; const l = Math.hypot(dx, dz) || 1;
        nx += -dz / l; nz += dx / l;
      }
      const l = Math.hypot(nx, nz) || 1; nx /= l; nz /= l;
      let k = 1;
      if (i > 0 && i < n - 1) {
        const dx = p[i * 2 + 2] - p[i * 2], dz = p[i * 2 + 3] - p[i * 2 + 1]; const dl = Math.hypot(dx, dz) || 1;
        k = Math.min(2.5, 1 / Math.max(0.4, (-dz / dl) * nx + (dx / dl) * nz));
      }
      out.push([x + nx * off * k, y, z + nz * off * k]);
    }
    return out;
  }

  /** Flat strip between two signed offsets a < b from the polyline. */
  band(p: number[], a: number, b: number, y: number, color: THREE.Color) {
    const n = p.length / 2; if (n < 2) return;
    const L = GeoBuilder.offsets(p, b, y), R = GeoBuilder.offsets(p, a, y);
    for (let i = 0; i < n - 1; i++) this.quad(L[i], L[i + 1], R[i + 1], R[i], color, UP);
  }

  /** Vertical wall along a polyline offset (both faces). */
  wallAlong(p: number[], off: number, y0: number, y1: number, color: THREE.Color) {
    const B = GeoBuilder.offsets(p, off, y0);
    for (let i = 0; i < B.length - 1; i++) {
      const a = B[i], b = B[i + 1];
      this.quad(a, b, [b[0], y1, b[2]], [a[0], y1, a[2]], color);
    }
  }

  disc(x: number, z: number, r: number, y: number, color: THREE.Color, seg = 14) {
    for (let i = 0; i < seg; i++) {
      const a0 = (i / seg) * Math.PI * 2, a1 = ((i + 1) / seg) * Math.PI * 2;
      this.tri([x, y, z], [x + Math.cos(a0) * r, y, z + Math.sin(a0) * r], [x + Math.cos(a1) * r, y, z + Math.sin(a1) * r], color, undefined, undefined, undefined, UP);
    }
  }

  /** Oriented flat rectangle on the ground (markings, crosswalk stripes). */
  rect(cx: number, cz: number, len: number, wid: number, ang: number, y: number, color: THREE.Color) {
    const dx = Math.sin(ang), dz = Math.cos(ang), nx = dz, nz = -dx;
    const a: V3 = [cx - dx * len / 2 - nx * wid / 2, y, cz - dz * len / 2 - nz * wid / 2];
    const b: V3 = [cx + dx * len / 2 - nx * wid / 2, y, cz + dz * len / 2 - nz * wid / 2];
    const c: V3 = [cx + dx * len / 2 + nx * wid / 2, y, cz + dz * len / 2 + nz * wid / 2];
    const d: V3 = [cx - dx * len / 2 + nx * wid / 2, y, cz - dz * len / 2 + nz * wid / 2];
    this.quad(a, b, c, d, color, UP);
  }

  /** Low-poly cylinder (prism). */
  cylinder(x: number, y0: number, z: number, r: number, h: number, color: THREE.Color, seg = 6) {
    for (let i = 0; i < seg; i++) {
      const a0 = (i / seg) * Math.PI * 2, a1 = ((i + 1) / seg) * Math.PI * 2;
      const p0: V3 = [x + Math.cos(a0) * r, y0, z + Math.sin(a0) * r], p1: V3 = [x + Math.cos(a1) * r, y0, z + Math.sin(a1) * r];
      const am = (a0 + a1) / 2;
      this.quad(p0, p1, [p1[0], y0 + h, p1[2]], [p0[0], y0 + h, p0[2]], color, [Math.cos(am), 0, Math.sin(am)]);
      this.tri([x, y0 + h, z], [p0[0], y0 + h, p0[2]], [p1[0], y0 + h, p1[2]], color, undefined, undefined, undefined, UP);
    }
  }

  build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.computeBoundingSphere();
    return g;
  }
}

export type V3 = [number, number, number];
export type V2 = [number, number];
export const UP: V3 = [0, 1, 0];

/** Deterministic PRNG (mulberry32). */
export function rng(seed: number) {
  let a = seed >>> 0 || 1;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const col = (hex: number | string) => new THREE.Color(hex);
