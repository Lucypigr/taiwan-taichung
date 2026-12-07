import RAPIER from '@dimforge/rapier3d-compat';
import type { Chunk } from './world/chunk';

export type R = typeof RAPIER;
export { RAPIER };
/** Collision groups for rays that should only see the static world + player vehicles (not traffic / pedestrians). */
export const WORLD_ONLY = 0x00010001;
/** Player on foot: world member + 'blocks pedestrians' bit (traffic pedestrians collide only with this). */
export const PLAYER_GROUPS = 0x0009ffff;
/** Drivable cars: pass through pedestrian capsules (traffic.ts breaks the pedestrian apart instead). */
export const VEHICLE_GROUPS = 0x0001ffff;

/** Rapier world + on-demand static colliders per chunk. */
export class Physics {
  world: RAPIER.World;
  private chunkBodies = new Map<string, RAPIER.RigidBody>();
  static async create(halfSize: number) { await RAPIER.init(); return new Physics(halfSize); }

  private constructor(half: number) {
    this.world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
    // flat ground for the whole region + invisible boundary walls
    const ground = this.world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
    // ground as 500 m tiles: one multi-km box loses contact precision (feet sink into the ground)
    const T = 250, n = Math.ceil((half + 50) / (2 * T));
    for (let i = -n; i < n; i++) for (let j = -n; j < n; j++)
      this.world.createCollider(RAPIER.ColliderDesc.cuboid(T, 1, T).setTranslation((i + 0.5) * 2 * T, -1, (j + 0.5) * 2 * T).setFriction(1), ground);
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
