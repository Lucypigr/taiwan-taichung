import * as THREE from 'three';
import { Chunk } from './chunk';
import type { ChunkData, Manifest } from './types';
import type { Physics } from '../physics';

/** Distances measured from the focus point to the chunk rectangle (m). */
export const LOD = { load: 620, unload: 760, detail: 210, detailHyst: 30, physics: 90, physicsHyst: 40 };

/**
 * Streams chunks around a focus point: fetch -> base mesh -> far/detail LOD swap -> colliders.
 * Heavy builds are time-sliced (max one detail build per frame) to avoid hitches.
 */
export class ChunkManager {
  chunks = new Map<string, Chunk>();
  private known: Set<string>;
  private pending = new Set<string>();
  private failed = new Set<string>();
  private root = new THREE.Group();
  constructor(scene: THREE.Scene, private m: Manifest, private dataUrl: string, private physics: Physics) {
    this.known = new Set(m.chunks);
    this.root.name = 'city';
    scene.add(this.root);
  }

  private rectDist(key: string, x: number, z: number) {
    const [cx, cz] = key.split('_').map(Number);
    const x0 = -this.m.halfSize + cx * this.m.chunkSize, z0 = -this.m.halfSize + cz * this.m.chunkSize;
    const dx = Math.max(x0 - x, 0, x - (x0 + this.m.chunkSize)), dz = Math.max(z0 - z, 0, z - (z0 + this.m.chunkSize));
    return Math.hypot(dx, dz);
  }

  private async load(key: string) {
    this.pending.add(key);
    try {
      const res = await fetch(`${this.dataUrl}/chunks/${key}.json`);
      if (!res.ok) throw new Error(`${res.status}`);
      const data = (await res.json()) as ChunkData;
      const [cx, cz] = key.split('_').map(Number);
      const c = new Chunk(key, data, -this.m.halfSize + cx * this.m.chunkSize, -this.m.halfSize + cz * this.m.chunkSize, this.m.chunkSize);
      this.chunks.set(key, c);
      this.root.add(c.base);
    } catch (e) {
      console.warn('chunk load failed', key, e); this.failed.add(key);
    } finally { this.pending.delete(key); }
  }

  /** Call every frame with the player/vehicle position. */
  update(focus: THREE.Vector3) {
    // candidates: chunks within the unload radius (grid window, not the whole map) plus everything still loaded
    const { chunkSize: cs, halfSize: H } = this.m, g = Math.round((2 * H) / cs), rad = LOD.unload + cs;
    const lo = (v: number) => Math.max(0, Math.floor((v - rad + H) / cs)), hi = (v: number) => Math.min(g - 1, Math.floor((v + rad + H) / cs));
    const keys = new Set(this.chunks.keys());
    for (let cx = lo(focus.x); cx <= hi(focus.x); cx++) for (let cz = lo(focus.z); cz <= hi(focus.z); cz++) { const k = `${cx}_${cz}`; if (this.known.has(k)) keys.add(k); }
    const order = [...keys].map((k) => [k, this.rectDist(k, focus.x, focus.z)] as const).sort((a, b) => a[1] - b[1]);
    let builds = 0;
    for (const [key, d] of order) {
      const c = this.chunks.get(key);
      if (!c) {
        if (d < LOD.load && !this.pending.has(key) && !this.failed.has(key) && this.pending.size < 6) this.load(key);
        continue;
      }
      if (d > LOD.unload) { this.physics.removeChunk(key); c.dispose(); this.chunks.delete(key); continue; }
      const wantDetail = c.detail?.parent ? d < LOD.detail + LOD.detailHyst : d < LOD.detail;
      if (c.detail?.parent) c.updateLights();
      if (wantDetail) {
        if (!c.detail && builds < 1) { c.buildDetail(); builds++; }
        if (c.detail && !c.detail.parent) { this.root.add(c.detail); c.far?.removeFromParent(); }
      }
      if (!wantDetail || !c.detail) {
        if (!c.far && builds < 2) { c.buildFar(); builds++; }
        if (c.far && !c.far.parent) this.root.add(c.far);
        if (!wantDetail) c.detail?.removeFromParent();
      }
      // colliders (closest chunks first, built synchronously when needed so the player never falls through)
      const wantPhys = this.physics.hasChunk(key) ? d < LOD.physics + LOD.physicsHyst : d < LOD.physics;
      if (wantPhys && !this.physics.hasChunk(key)) { if (!c.detail) c.buildDetail(); this.physics.addChunk(c); }
      else if (!wantPhys && this.physics.hasChunk(key)) this.physics.removeChunk(key);
    }
  }

  get chunkSize() { return this.m.chunkSize; }
  get halfSize() { return this.m.halfSize; }

  /** True once all chunks within `r` of the point are loaded (used for the loading screen). */
  readyAround(p: THREE.Vector3, r = 150) {
    return this.m.chunks.every((k) => this.rectDist(k, p.x, p.z) > r || this.chunks.has(k) || this.failed.has(k));
  }

  /** Name of the nearest named road (for the HUD). */
  roadNameAt(p: THREE.Vector3): string {
    let best = '', bd = 40;
    for (const c of this.chunks.values()) {
      if (this.rectDist(c.key, p.x, p.z) > 40) continue;
      for (const r of c.data.roads ?? []) {
        if (!r.n || r.t === 'river') continue;
        for (let i = 0; i + 3 < r.p.length; i += 2) {
          const ax = r.p[i], az = r.p[i + 1], bx = r.p[i + 2], bz = r.p[i + 3];
          const dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz || 1;
          const t = Math.max(0, Math.min(1, ((p.x - ax) * dx + (p.z - az) * dz) / l2));
          const d = Math.hypot(p.x - ax - dx * t, p.z - az - dz * t) - r.w / 2;
          if (d < bd) { bd = d; best = r.n; }
        }
      }
    }
    return best;
  }
  get stats() {
    let detail = 0; for (const c of this.chunks.values()) if (c.detail?.parent) detail++;
    return { loaded: this.chunks.size, detail };
  }
}
