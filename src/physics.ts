import RAPIER from '@dimforge/rapier3d-compat';
import type { Chunk } from './world/chunk';

export type R = typeof RAPIER;
export { RAPIER };

/** Rapier world + on-demand static colliders per chunk. */
export class Physics {
  world: RAPIER.World;
  private chunkBodies = new Map<string, RAPIER.RigidBody>();
  static async create(halfSize: number) { await RAPIER.init(); return new Physics(halfSize); }

  private constructor(half: number) {
    this.world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
    // flat ground for the whole region + invisible boundary walls
    const ground = this.world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
    this.world.createCollider(RAPIER.ColliderDesc.cuboid(half + 50, 1, half + 50).setTranslation(0, -1, 0).setFriction(1), ground);
    for (const [x, z, hx, hz] of [[half, 0, 1, half], [-half, 0, 1, half], [0, half, half, 1], [0, -half, half, 1]])
      this.world.createCollider(RAPIER.ColliderDesc.cuboid(hx, 20, hz).setTranslation(x, 20, z), ground);
  }

  hasChunk(key: string) { return this.chunkBodies.has(key); }

  addChunk(c: Chunk) {
    if (this.chunkBodies.has(c.key) || !c.colTri) return;
    const body = this.world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
    if (c.colTri.i.length) this.world.createCollider(RAPIER.ColliderDesc.trimesh(c.colTri.v, c.colTri.i), body);
    for (const p of c.colPoints) this.world.createCollider(RAPIER.ColliderDesc.cylinder(p.h / 2, p.r).setTranslation(p.x, p.h / 2, p.z), body);
    this.chunkBodies.set(c.key, body);
  }

  removeChunk(key: string) {
    const b = this.chunkBodies.get(key); if (!b) return;
    this.world.removeRigidBody(b); this.chunkBodies.delete(key);
  }

  get colliderChunks() { return this.chunkBodies.size; }
}
