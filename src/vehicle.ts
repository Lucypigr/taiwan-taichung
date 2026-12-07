import * as THREE from 'three';
import { RAPIER, WORLD_ONLY, VEHICLE_GROUPS, type Physics } from './physics';

export interface DriveInput { throttle: number; steer: number; handbrake: boolean }

/** Raycast vehicle (Rapier DynamicRayCastVehicleController). Chassis local +x = forward. */
export const CAR = {
  half: { x: 2.1, y: 0.42, z: 0.88 },
  mass: 1100,
  wheelRadius: 0.36,
  wheelX: 1.35, wheelZ: 0.8, wheelY: -0.2,
  rest: 0.35,
  stiffness: 30, compression: 2.4, relaxation: 3.4, maxForce: 100000,
  frictionSlip: 2.6,
  engine: 2600, // per driven (rear) wheel, N
  reverse: 1400,
  brake: 45,
  maxSteer: 0.55,
  maxSpeed: 27, // m/s (~97 km/h)
};
const COLORS = [0xd8d8d8, 0xc0392b, 0x1f5fa8, 0x2c2c2c, 0xf1c40f];

export class Vehicle {
  body: RAPIER.RigidBody;
  ctrl: RAPIER.DynamicRayCastVehicleController;
  mesh = new THREE.Group();
  wheels: THREE.Object3D[] = [];
  steer = 0;

  constructor(physics: Physics, pos: { x: number; z: number }, heading: number, color = 0, withMesh = true) {
    const w = physics.world;
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), heading - Math.PI / 2);
    this.body = w.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(pos.x, 1.0, pos.z).setRotation(q)
      .setCcdEnabled(true).setLinearDamping(0.05).setAngularDamping(0.8).setCanSleep(true));
    const h = CAR.half;
    w.createCollider(RAPIER.ColliderDesc.cuboid(h.x, h.y, h.z).setFriction(0.4).setRestitution(0.05).setCollisionGroups(VEHICLE_GROUPS)
      .setMassProperties(CAR.mass, { x: 0, y: -0.45, z: 0 }, { x: 900, y: 1900, z: 1700 }, { x: 0, y: 0, z: 0, w: 1 }), this.body);
    // cabin
    w.createCollider(RAPIER.ColliderDesc.cuboid(1.1, 0.33, 0.78).setTranslation(-0.2, h.y + 0.33, 0).setMass(0.0001).setCollisionGroups(VEHICLE_GROUPS), this.body);
    this.ctrl = w.createVehicleController(this.body);
    for (const [x, z] of [[CAR.wheelX, CAR.wheelZ], [CAR.wheelX, -CAR.wheelZ], [-CAR.wheelX, CAR.wheelZ], [-CAR.wheelX, -CAR.wheelZ]]) {
      this.ctrl.addWheel({ x, y: CAR.wheelY, z }, { x: 0, y: -1, z: 0 }, { x: 0, y: 0, z: 1 }, CAR.rest, CAR.wheelRadius);
    }
    for (let i = 0; i < 4; i++) {
      this.ctrl.setWheelSuspensionStiffness(i, CAR.stiffness);
      this.ctrl.setWheelSuspensionCompression(i, CAR.compression);
      this.ctrl.setWheelSuspensionRelaxation(i, CAR.relaxation);
      this.ctrl.setWheelMaxSuspensionForce(i, CAR.maxForce);
      this.ctrl.setWheelFrictionSlip(i, CAR.frictionSlip);
      this.ctrl.setWheelMaxSuspensionTravel(i, 0.3);
    }
    if (withMesh) this.buildMesh(COLORS[color % COLORS.length]);
    this.drive({ throttle: 0, steer: 0, handbrake: true }, 1 / 60);
  }

  private buildMesh(color: number) {
    const paint = new THREE.MeshLambertMaterial({ color }), glass = new THREE.MeshLambertMaterial({ color: 0x24313b }),
      black = new THREE.MeshLambertMaterial({ color: 0x1a1a1a }), light = new THREE.MeshLambertMaterial({ color: 0xfff4c0, emissive: 0x555533 }),
      red = new THREE.MeshLambertMaterial({ color: 0xc81e1e, emissive: 0x330000 });
    const add = (g: THREE.BufferGeometry, m: THREE.Material, x: number, y: number, z: number, parent: THREE.Object3D = this.mesh) => {
      const mesh = new THREE.Mesh(g, m); mesh.position.set(x, y, z); mesh.castShadow = true; parent.add(mesh); return mesh;
    };
    const h = CAR.half;
    add(new THREE.BoxGeometry(h.x * 2, h.y * 2 - 0.1, h.z * 2), paint, 0, 0.05, 0);
    // tapered cabin
    const cab = new THREE.BoxGeometry(2.2, 0.62, 1.56); const p = cab.getAttribute('position');
    for (let i = 0; i < p.count; i++) if (p.getY(i) > 0) p.setX(i, p.getX(i) * 0.78 - 0.1);
    cab.computeVertexNormals();
    add(cab, glass, -0.2, h.y + 0.31, 0);
    add(new THREE.BoxGeometry(1.5, 0.06, 1.5), paint, -0.28, h.y + 0.63, 0);
    add(new THREE.BoxGeometry(0.05, 0.16, 0.36), light, h.x, 0.1, 0.55); add(new THREE.BoxGeometry(0.05, 0.16, 0.36), light, h.x, 0.1, -0.55);
    add(new THREE.BoxGeometry(0.05, 0.14, 0.4), red, -h.x, 0.12, 0.55); add(new THREE.BoxGeometry(0.05, 0.14, 0.4), red, -h.x, 0.12, -0.55);
    const wg = new THREE.CylinderGeometry(CAR.wheelRadius, CAR.wheelRadius, 0.26, 10); wg.rotateX(Math.PI / 2);
    for (let i = 0; i < 4; i++) {
      const pivot = new THREE.Object3D(); this.mesh.add(pivot);
      const wm = add(wg, black, 0, 0, 0, pivot); wm.add(new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.08, 0.27), new THREE.MeshLambertMaterial({ color: 0x999999 })));
      this.wheels.push(pivot);
    }
  }

  get position() { const t = this.body.translation(); return new THREE.Vector3(t.x, t.y, t.z); }
  get quaternion() { const r = this.body.rotation(); return new THREE.Quaternion(r.x, r.y, r.z, r.w); }
  /** Heading angle such that forward = (sin h, 0, cos h). */
  get heading() { const f = new THREE.Vector3(1, 0, 0).applyQuaternion(this.quaternion); return Math.atan2(f.x, f.z); }
  get speed() { return this.ctrl.currentVehicleSpeed(); }

  drive(inp: DriveInput, dt: number) {
    const v = this.speed;
    const steerTarget = inp.steer * CAR.maxSteer * (1 - Math.min(0.6, Math.abs(v) / 40));
    this.steer += (steerTarget - this.steer) * Math.min(1, dt * 6);
    this.ctrl.setWheelSteering(0, this.steer); this.ctrl.setWheelSteering(1, this.steer);
    let engine = 0, brake = 0;
    if (inp.throttle > 0) { if (v < -0.5) brake = CAR.brake; else if (v < CAR.maxSpeed) engine = CAR.engine * inp.throttle; }
    else if (inp.throttle < 0) { if (v > 0.5) brake = CAR.brake; else if (v > -8) engine = -CAR.reverse; }
    else brake = 2; // rolling resistance
    if (inp.handbrake) brake = CAR.brake * 1.5;
    for (let i = 0; i < 4; i++) {
      this.ctrl.setWheelEngineForce(i, i >= 2 ? engine : 0);
      this.ctrl.setWheelBrake(i, brake);
    }
    // wake on any input: a sleeping car keeps a stale small speed that would otherwise only ever brake
    if (inp.throttle !== 0 || inp.steer !== 0) this.body.wakeUp();
  }

  /** Must be called before world.step(). */
  step(dt: number) { this.ctrl.updateVehicle(dt, undefined, WORLD_ONLY); } // wheels ride on the road, not on pedestrians

  /** Put the car back on its wheels (key R). */
  reset() {
    const t = this.body.translation(), h = this.heading;
    this.body.setTranslation({ x: t.x, y: 1.2, z: t.z }, true);
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), h - Math.PI / 2);
    this.body.setRotation(q, true); this.body.setLinvel({ x: 0, y: 0, z: 0 }, true); this.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
  }
  get flipped() { return new THREE.Vector3(0, 1, 0).applyQuaternion(this.quaternion).y < 0.3; }

  sync() {
    this.mesh.position.copy(this.position); this.mesh.quaternion.copy(this.quaternion);
    for (let i = 0; i < 4; i++) {
      const c = this.ctrl.wheelChassisConnectionPointCs(i)!;
      const susp = this.ctrl.wheelSuspensionLength(i) ?? CAR.rest;
      const w = this.wheels[i];
      w.position.set(c.x, c.y - susp, c.z);
      w.rotation.set(0, this.ctrl.wheelSteering(i) ?? 0, 0);
      w.children[0].rotation.z = -(this.ctrl.wheelRotation(i) ?? 0);
    }
  }
}
