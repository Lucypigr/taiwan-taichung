import * as THREE from 'three';
import { GeoBuilder, col } from './builder';

/** Low-poly prop geometries in local space (+z = facing direction). Built once, shared by all chunks. */
export type PropKind = 'lamp' | 'tree' | 'scooter' | 'tlPole' | 'tlArm' | 'tlHead' | 'ac' | 'tank' | 'busstop' | 'pillar';
let geos: Record<PropKind, THREE.BufferGeometry> | null = null;

export function propGeos() {
  if (geos) return geos;
  const G = () => new GeoBuilder();
  const grey = col('#8a8f94'), dark = col('#3b3f44'), white = col('#ffffff');

  const lamp = G(); // Taiwanese street lamp: tall pole, arm over the road
  lamp.cylinder(0, 0, 0, 0.12, 9, grey, 6);
  lamp.box(0, 8.9, 0.9, 0.06, 0.06, 0.9, 0, grey);
  lamp.box(0, 8.8, 1.8, 0.18, 0.1, 0.35, 0, col('#f4f1d0'));

  const tree = G(); // trunk + faceted crown (榕樹/行道樹)
  tree.cylinder(0, 0, 0, 0.18, 2.6, col('#6b4f36'), 5);
  const crown = new THREE.IcosahedronGeometry(2.2, 0).toNonIndexed();
  crown.scale(1, 0.85, 1); crown.translate(0, 3.9, 0); crown.computeVertexNormals();
  const cp = crown.getAttribute('position'), cn = crown.getAttribute('normal');
  for (let i = 0; i < cp.count; i += 3) {
    const g = 0.75 + ((i * 7919) % 100) / 400; const c = col('#4c8a3c').multiplyScalar(g);
    tree.tri([cp.getX(i), cp.getY(i), cp.getZ(i)], [cp.getX(i + 1), cp.getY(i + 1), cp.getZ(i + 1)], [cp.getX(i + 2), cp.getY(i + 2), cp.getZ(i + 2)], c, undefined, undefined, undefined, [cn.getX(i), cn.getY(i), cn.getZ(i)]);
  }

  const sc = G(); // scooter (機車), body tinted by instance color
  sc.box(0, 0.3, 0.55, 0.05, 0.3, 0.3, 0, dark); sc.box(0, 0.3, -0.55, 0.05, 0.3, 0.3, 0, dark); // wheels
  sc.box(0, 0.5, 0, 0.22, 0.14, 0.55, 0, white); // floorboard/body
  sc.box(0, 0.75, -0.25, 0.2, 0.18, 0.4, 0, white); // seat box
  sc.box(0, 0.95, -0.25, 0.17, 0.04, 0.33, 0, dark); // seat
  sc.box(0, 0.85, 0.62, 0.17, 0.35, 0.08, 0, white); // front shield
  sc.box(0, 1.18, 0.6, 0.32, 0.03, 0.03, 0, dark); // handlebar

  const tlPole = G(); tlPole.cylinder(0, 0, 0, 0.13, 6, col('#9aa0a6'), 6);
  const tlArm = G(); tlArm.box(-0.5, 5.8, 0, 0.5, 0.07, 0.07, 0, col('#9aa0a6')); // unit length along -x, scaled per instance
  const tlHead = G(); // horizontal 3-lamp signal facing -z (oncoming traffic)
  tlHead.box(0, 0, 0, 0.6, 0.2, 0.15, 0, col('#2b2b2b'));
  tlHead.box(-0.38, 0, -0.16, 0.13, 0.13, 0.02, 0, col('#e33'));
  tlHead.box(0, 0, -0.16, 0.13, 0.13, 0.02, 0, col('#552'));
  tlHead.box(0.38, 0, -0.16, 0.13, 0.13, 0.02, 0, col('#253'));

  const ac = G(); ac.box(0, 0, 0, 0.42, 0.28, 0.17, 0, col('#e4e4e0')); ac.box(0.12, 0, 0.175, 0.17, 0.17, 0.01, 0, col('#777'));
  const tank = G(); tank.cylinder(0, 0, 0, 0.7, 0.4, col('#888'), 4); tank.cylinder(0, 0.4, 0, 0.6, 1.3, col('#c9ced4'), 8); // stainless water tank on stand

  const bs = G(); bs.cylinder(0, 0, 0, 0.05, 2.6, grey, 5); bs.box(0, 2.45, 0, 0.3, 0.25, 0.03, 0, col('#1e64b4'));
  const pillar = G(); pillar.box(0, 4.7, 0, 1.1, 4.7, 1.1, 0, col('#c8c6c0')); pillar.box(0, 9.6, 0, 3.6, 0.3, 1.4, 0, col('#c8c6c0'));

  geos = { lamp: lamp.build(), tree: tree.build(), scooter: sc.build(), tlPole: tlPole.build(), tlArm: tlArm.build(), tlHead: tlHead.build(), ac: ac.build(), tank: tank.build(), busstop: bs.build(), pillar: pillar.build() };
  return geos;
}

const _o = new THREE.Object3D();
const SCOOTER_COLORS = ['#e8e8e8', '#c43b3b', '#3a6fb7', '#2b2b2b', '#e6c229'].map((c) => new THREE.Color(c));

/** Build one InstancedMesh from flat records. `stride` = values per instance. */
export function instanced(kind: PropKind, data: number[] | undefined, stride: number, mat: THREE.Material,
  place: (o: THREE.Object3D, r: number[], i: number) => THREE.Color | void): THREE.InstancedMesh | null {
  if (!data || !data.length) return null;
  const n = data.length / stride;
  const m = new THREE.InstancedMesh(propGeos()[kind], mat, n);
  for (let i = 0; i < n; i++) {
    _o.position.set(0, 0, 0); _o.rotation.set(0, 0, 0); _o.scale.set(1, 1, 1);
    const c = place(_o, data.slice(i * stride, i * stride + stride), i);
    _o.updateMatrix(); m.setMatrixAt(i, _o.matrix);
    if (c) m.setColorAt(i, c);
  }
  m.computeBoundingSphere();
  m.castShadow = true;
  return m;
}
export const scooterColor = (i: number) => SCOOTER_COLORS[i % SCOOTER_COLORS.length];
