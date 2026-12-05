import * as THREE from 'three';
import { GeoBuilder, col } from './builder';

/** Low-poly prop geometries in local space (+z = facing direction). Built once, shared by all chunks. */
export type PropKind = 'lamp' | 'tree' | 'treeTall' | 'treeFar' | 'bush' | 'car' | 'scooter' | 'tlPole' | 'tlArm' | 'tlHead' | 'ac' | 'tank' | 'busstop' | 'pillar';
let geos: Record<PropKind, THREE.BufferGeometry> | null = null;

export function propGeos() {
  if (geos) return geos;
  const G = () => new GeoBuilder();
  const grey = col('#8a8f94'), dark = col('#3b3f44'), white = col('#ffffff');

  const lamp = G(); // Taiwanese street lamp: tall pole, arm over the road
  lamp.cylinder(0, 0, 0, 0.12, 9, grey, 6);
  lamp.box(0, 8.9, 0.9, 0.06, 0.06, 0.9, 0, grey);
  lamp.box(0, 8.8, 1.8, 0.18, 0.1, 0.35, 0, col('#f4f1d0'));

  // faceted crown blob with per-face shade variation
  const blob = (g: GeoBuilder, x: number, y: number, z: number, r: number, sy: number, base: string, seed: number) => {
    const ico = new THREE.IcosahedronGeometry(r, 0).toNonIndexed();
    ico.scale(1, sy, 1); ico.translate(x, y, z); ico.computeVertexNormals();
    const p = ico.getAttribute('position'), n = ico.getAttribute('normal');
    for (let i = 0; i < p.count; i += 3) {
      const c = col(base).multiplyScalar(0.78 + (((i + seed) * 7919) % 100) / 380);
      g.tri([p.getX(i), p.getY(i), p.getZ(i)], [p.getX(i + 1), p.getY(i + 1), p.getZ(i + 1)], [p.getX(i + 2), p.getY(i + 2), p.getZ(i + 2)], c, undefined, undefined, undefined, [n.getX(i), n.getY(i), n.getZ(i)]);
    }
  };
  const bark = col('#6a5b4b');
  // broad street tree (樟樹/黑板樹-like): tall trunk, wide clustered canopy ~10 m
  const tree = G();
  tree.cylinder(0, 0, 0, 0.22, 5.2, bark, 5);
  blob(tree, 0, 7.4, 0, 3.3, 0.78, '#4d8a3b', 1); blob(tree, 1.9, 6.5, 0.9, 2.4, 0.8, '#5a9442', 2); blob(tree, -1.7, 6.7, -1.1, 2.5, 0.8, '#457f35', 3);
  // tall columnar tree (南洋杉/落羽松-like)
  const treeTall = G();
  treeTall.cylinder(0, 0, 0, 0.2, 3.5, bark, 5);
  blob(treeTall, 0, 7.2, 0, 2.0, 2.3, '#3f7234', 4);
  // far LOD: single blob
  const treeFar = G();
  treeFar.box(0, 2.5, 0, 0.2, 2.5, 0.2, 0, bark); blob(treeFar, 0, 7, 0, 3.2, 0.8, '#4b8539', 5);

  // shrub clump (灌木) for planted medians: two overlapping low blobs
  const bush = G();
  blob(bush, 0, 0.55, 0, 0.85, 0.75, '#4a8a36', 6); blob(bush, 0.55, 0.45, 0.25, 0.6, 0.8, '#5c9a3e', 7);

  const car = G(); // parked car, body tinted by instance colour (+z = front)
  car.box(0, 0.62, 0, 0.88, 0.36, 2.15, 0, white);
  car.box(0, 1.25, -0.2, 0.8, 0.3, 1.15, 0, col('#2a323a'));
  car.box(0, 1.56, -0.2, 0.74, 0.02, 1.0, 0, white);
  for (const [x, z] of [[0.82, 1.35], [-0.82, 1.35], [0.82, -1.35], [-0.82, -1.35]]) car.box(x, 0.33, z, 0.1, 0.33, 0.33, 0, dark);
  car.box(0, 0.7, 2.16, 0.6, 0.08, 0.02, 0, col('#f2f0d8')); car.box(0, 0.75, -2.16, 0.7, 0.07, 0.02, 0, col('#b01e1e'));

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
  const pillar = G(); pillar.cylinder(0, 0, 0, 1.05, 9.5, col('#bdbab2'), 10); pillar.box(0, 9.45, 0, 4.4, 0.55, 1.3, 0, col('#c4c1b9')); // MRT pier with T-cap

  geos = { lamp: lamp.build(), tree: tree.build(), treeTall: treeTall.build(), treeFar: treeFar.build(), bush: bush.build(), car: car.build(), scooter: sc.build(), tlPole: tlPole.build(), tlArm: tlArm.build(), tlHead: tlHead.build(), ac: ac.build(), tank: tank.build(), busstop: bs.build(), pillar: pillar.build() };
  return geos;
}

const _o = new THREE.Object3D();
const SCOOTER_COLORS = ['#e8e8e8', '#c43b3b', '#3a6fb7', '#2b2b2b', '#e6c229'].map((c) => new THREE.Color(c));
// parked-car paint mix observed on 七期 streets: mostly white / silver / grey / black
const CAR_COLORS = ['#f2f2f2', '#f2f2f2', '#c9ccd0', '#9aa0a6', '#3a3d42', '#1f2124', '#e9e6df', '#7d2a2a'].map((c) => new THREE.Color(c));
export const carColor = (i: number) => CAR_COLORS[i % CAR_COLORS.length];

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
