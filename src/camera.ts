import * as THREE from 'three';
import { RAPIER, WORLD_ONLY, type Physics } from './physics';
import type { Input } from './input';

/** Third-person orbit/follow camera with simple collision against world geometry. */
export class CameraRig {
  yaw = 0; pitch = 0.38; dist = 6; wantDist = 6;
  private target = new THREE.Vector3();
  private ray = new RAPIER.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 1 });
  constructor(public cam: THREE.PerspectiveCamera, private physics: Physics) {}

  update(dt: number, input: Input, focus: THREE.Vector3, opts: { minDist: number; maxDist: number; follow?: number; exclude?: RAPIER.RigidBody; height: number }) {
    this.yaw -= input.mouseDX * 0.0025;
    this.pitch = THREE.MathUtils.clamp(this.pitch + input.mouseDY * 0.002, -0.35, 1.3);
    this.wantDist = THREE.MathUtils.clamp(this.wantDist + input.wheel * 0.8, opts.minDist, opts.maxDist);
    // auto-align behind a moving vehicle when the mouse is idle
    if (opts.follow !== undefined && input.mouseDX === 0) {
      let d = opts.follow - this.yaw; d = Math.atan2(Math.sin(d), Math.cos(d));
      this.yaw += d * Math.min(1, dt * 2.0);
    }
    this.target.lerp(focus, this.target.lengthSq() === 0 ? 1 : Math.min(1, dt * 12));
    const pivot = this.target.clone(); pivot.y += opts.height;
    const dir = new THREE.Vector3(Math.sin(this.yaw) * Math.cos(this.pitch), Math.sin(this.pitch), Math.cos(this.yaw) * Math.cos(this.pitch));
    // collision: shorten the boom if something is in the way
    this.ray.origin = { x: pivot.x, y: pivot.y, z: pivot.z }; this.ray.dir = { x: dir.x, y: dir.y, z: dir.z };
    const hit = this.physics.world.castRay(this.ray, this.wantDist, true, undefined, WORLD_ONLY, undefined, opts.exclude);
    const maxD = hit ? Math.max(0.8, hit.timeOfImpact - 0.3) : this.wantDist;
    this.dist = Math.min(maxD, THREE.MathUtils.lerp(this.dist, this.wantDist, Math.min(1, dt * 4)));
    this.cam.position.copy(pivot).addScaledVector(dir, this.dist);
    if (this.cam.position.y < 0.3) this.cam.position.y = 0.3;
    this.cam.lookAt(pivot);
  }
  /** Horizontal forward direction (camera looks toward -dir). */
  forward() { return new THREE.Vector3(-Math.sin(this.yaw), 0, -Math.cos(this.yaw)); }
}
