import * as THREE from 'three';
import { RAPIER, PLAYER_GROUPS, type Physics } from './physics';
import type { Input } from './input';

const HALF_H = 0.55, RADIUS = 0.35; // capsule: total height ~1.8 m

/** On-foot character: kinematic capsule + Rapier character controller. */
export class Player {
  body: RAPIER.RigidBody;
  collider: RAPIER.Collider;
  ctrl: RAPIER.KinematicCharacterController;
  mesh = new THREE.Group();
  vy = 0; grounded = false; heading = 0; active = true;
  private limbs: THREE.Mesh[] = [];
  private phase = 0;

  constructor(physics: Physics, pos: THREE.Vector3) {
    const w = physics.world;
    this.body = w.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(pos.x, pos.y + HALF_H + RADIUS, pos.z));
    this.collider = w.createCollider(RAPIER.ColliderDesc.capsule(HALF_H, RADIUS).setCollisionGroups(PLAYER_GROUPS), this.body);
    this.ctrl = w.createCharacterController(0.04);
    this.ctrl.enableAutostep(0.35, 0.2, true);
    this.ctrl.enableSnapToGround(0.3);
    this.ctrl.setMaxSlopeClimbAngle((50 * Math.PI) / 180);
    this.ctrl.setApplyImpulsesToDynamicBodies(true);
    this.buildMesh();
  }

  private buildMesh() {
    const m = (c: number) => new THREE.MeshLambertMaterial({ color: c });
    const box = (w: number, h: number, d: number, mat: THREE.Material, x: number, y: number, z: number, pivotTop = false) => {
      const g = new THREE.BoxGeometry(w, h, d); if (pivotTop) g.translate(0, -h / 2, 0);
      const mesh = new THREE.Mesh(g, mat); mesh.position.set(x, y, z); mesh.castShadow = true; this.mesh.add(mesh); return mesh;
    };
    const skin = m(0xe8c4a0), shirt = m(0x2f7dd1), pants = m(0x2c3440), hair = m(0x1d1a18);
    box(0.5, 0.62, 0.28, shirt, 0, 1.17, 0);
    box(0.32, 0.32, 0.3, skin, 0, 1.68, 0);
    box(0.34, 0.1, 0.32, hair, 0, 1.86, 0);
    this.limbs = [box(0.18, 0.8, 0.2, pants, -0.12, 0.86, 0, true), box(0.18, 0.8, 0.2, pants, 0.12, 0.86, 0, true),
      box(0.13, 0.6, 0.14, shirt, -0.33, 1.46, 0, true), box(0.13, 0.6, 0.14, shirt, 0.33, 1.46, 0, true)];
  }

  get position() { const t = this.body.translation(); return new THREE.Vector3(t.x, t.y - HALF_H - RADIUS, t.z); }

  setActive(on: boolean, pos?: THREE.Vector3) {
    this.active = on; this.mesh.visible = on; this.collider.setEnabled(on);
    if (pos) { this.body.setTranslation({ x: pos.x, y: pos.y + HALF_H + RADIUS + 0.05, z: pos.z }, true); this.body.setNextKinematicTranslation({ x: pos.x, y: pos.y + HALF_H + RADIUS + 0.05, z: pos.z }); }
    this.vy = 0;
  }

  update(dt: number, input: Input, camForward: THREE.Vector3) {
    if (!this.active) return;
    const f = input.axis(['KeyS', 'ArrowDown'], ['KeyW', 'ArrowUp']), s = input.axis(['KeyA', 'ArrowLeft'], ['KeyD', 'ArrowRight']);
    const right = new THREE.Vector3(-camForward.z, 0, camForward.x);
    const move = camForward.clone().multiplyScalar(f).addScaledVector(right, s);
    const running = input.down('ShiftLeft') || input.down('ShiftRight');
    const mag = Math.min(1, move.length()); // analog stick: partial deflection walks slower
    const speed = (running ? 8 : 4) * Math.max(0.35, mag);
    if (move.lengthSq() > 0) {
      move.normalize();
      const target = Math.atan2(move.x, move.z);
      let d = target - this.heading; d = Math.atan2(Math.sin(d), Math.cos(d));
      this.heading += d * Math.min(1, dt * 12);
    }
    if (this.grounded && input.hit('Space')) this.vy = 6.5;
    this.vy -= 22 * dt;
    const desired = { x: move.x * speed * dt, y: this.vy * dt, z: move.z * speed * dt };
    this.ctrl.computeColliderMovement(this.collider, desired, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, PLAYER_GROUPS);
    const mv = this.ctrl.computedMovement();
    this.grounded = this.ctrl.computedGrounded();
    if (this.grounded && this.vy < 0) this.vy = 0;
    const t = this.body.translation();
    this.body.setNextKinematicTranslation({ x: t.x + mv.x, y: t.y + mv.y, z: t.z + mv.z });

    // simple walk cycle
    const moving = move.lengthSq() > 0 && this.grounded;
    this.phase += moving ? dt * (running ? 13 : 8) : 0;
    const sw = moving ? Math.sin(this.phase) * (running ? 0.9 : 0.6) : 0;
    this.limbs[0].rotation.x = sw; this.limbs[1].rotation.x = -sw; this.limbs[2].rotation.x = -sw; this.limbs[3].rotation.x = sw;
  }

  /** Interpolated visual sync after the physics step. */
  sync() {
    const t = this.body.translation();
    this.mesh.position.set(t.x, t.y - HALF_H - RADIUS, t.z);
    this.mesh.rotation.y = this.heading;
  }
}
