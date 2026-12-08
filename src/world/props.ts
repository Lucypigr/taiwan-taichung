import * as THREE from 'three';
import { GeoBuilder, col } from './builder';

/** Low-poly prop geometries in local space (+z = facing direction). Built once, shared by all chunks. */
export type PropKind = 'lamp' | 'tree' | 'treeTall' | 'alstonia' | 'treeTier' | 'palm' | 'cypress' | 'treeSmall' | 'banyan' | 'luan' | 'treeFar' | 'bush' | 'car' | 'scooter' | 'tlPole' | 'tlArm' | 'tlHead' | 'ac' | 'tank' | 'busstop' | 'pillar';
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
    const ico0 = new THREE.IcosahedronGeometry(r, 0), ico = ico0.index ? ico0.toNonIndexed() : ico0;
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
  // 黑板樹: tall oval crown with soft whorled tiers, dark glossy green
  const alstonia = G();
  alstonia.cylinder(0, 0, 0, 0.24, 8, bark, 5);
  [[4.4, 2.7, 0.42], [6.1, 2.6, 0.45], [7.8, 2.2, 0.45], [9.4, 1.6, 0.5], [10.6, 0.9, 0.7]].forEach(([y, r, sy], i) => {
    blob(alstonia, 0, y, 0, r, sy, '#3f7a34', 70 + i);
    blob(alstonia, r * 0.45, y + 0.3, r * 0.3, r * 0.6, sy, '#4a8a3c', 75 + i);
  });
  // 小葉欖仁: straight trunk with flat, airy horizontal whorls, light green
  const treeTier = G();
  treeTier.cylinder(0, 0, 0, 0.2, 9.6, bark, 5);
  [[4.6, 3.3], [6.3, 2.8], [7.9, 2.1], [9.3, 1.3]].forEach(([y, r], i) => {
    blob(treeTier, 0, y, 0, r, 0.22, '#5f9a45', 10 + i);
    blob(treeTier, r * 0.35, y + 0.15, -r * 0.3, r * 0.6, 0.25, '#6aa64c', 20 + i);
  });
  // palm (大王椰子): tall smooth grey trunk, drooping fronds
  const palm = G();
  palm.cylinder(0, 0, 0, 0.3, 11.5, col('#b3ada2'), 7);
  palm.cylinder(0, 10.4, 0, 0.36, 1.6, col('#6f8f4a'), 7); // crown shaft
  blob(palm, 0, 12.1, 0, 0.7, 0.8, '#4f7f37', 30);
  for (let i = 0; i < 9; i++) {
    const a = (i / 9) * Math.PI * 2 + 0.3, ca = Math.cos(a), sa = Math.sin(a), droop = i % 2 ? 1.6 : 2.4;
    const base: [number, number, number] = [0, 12.1, 0], mid: [number, number, number] = [ca * 2.2, 12.8, sa * 2.2], tip: [number, number, number] = [ca * 4.3, 12.1 - droop, sa * 4.3];
    const w = 0.55, px = -sa * w, pz = ca * w, fc = col(i % 2 ? '#4c7d35' : '#5b8c3e');
    for (const up of [1, -1] as const) {
      palm.tri(base, [mid[0] + px, mid[1], mid[2] + pz], [mid[0] - px, mid[1], mid[2] - pz], fc, undefined, undefined, undefined, [0, up, 0]);
      palm.tri([mid[0] + px, mid[1], mid[2] + pz], tip, [mid[0] - px, mid[1], mid[2] - pz], fc, undefined, undefined, undefined, [0, up, 0]);
    }
  }
  // swamp cypress (落羽松): narrow cone, rust-brown in December
  const cypress = G();
  cypress.cylinder(0, 0, 0, 0.25, 2.2, bark, 5);
  for (let i = 0; i < 7; i++) {
    const a0 = (i / 7) * Math.PI * 2, a1 = ((i + 1) / 7) * Math.PI * 2, r = 2.9;
    const c = col('#9c6236').multiplyScalar(0.8 + ((i * 37) % 10) / 30);
    cypress.tri([Math.cos(a0) * r, 1.8, Math.sin(a0) * r], [Math.cos(a1) * r, 1.8, Math.sin(a1) * r], [0, 11.5, 0], c, undefined, undefined, undefined, [Math.cos((a0 + a1) / 2), 0.3, Math.sin((a0 + a1) / 2)]);
    cypress.tri([Math.cos(a0) * r, 1.8, Math.sin(a0) * r], [Math.cos(a1) * r, 1.8, Math.sin(a1) * r], [0, 1.2, 0], c.clone().multiplyScalar(0.7), undefined, undefined, undefined, [0, -1, 0]);
  }
  // small flowering street tree (櫻花 / 羊蹄甲 / 水黃皮 / 阿勃勒 …): short trunk, compact round crown
  const treeSmall = G();
  treeSmall.cylinder(0, 0, 0, 0.14, 2.6, bark, 5);
  blob(treeSmall, 0, 4.1, 0, 2.1, 0.8, '#5e9a46', 40); blob(treeSmall, 1.0, 3.6, 0.6, 1.4, 0.8, '#6aa34d', 41);
  // banyan (榕樹): thick short trunk, very wide dense dark dome
  const banyan = G();
  banyan.cylinder(0, 0, 0, 0.5, 3.2, col('#7a6e62'), 6);
  blob(banyan, 0, 5.6, 0, 4.4, 0.6, '#3b7230', 50); blob(banyan, 2.8, 4.9, 1.2, 3.0, 0.65, '#437c35', 51); blob(banyan, -2.6, 5.0, -1.5, 3.1, 0.62, '#36692c', 52); blob(banyan, 0.5, 4.8, -2.9, 2.6, 0.65, '#3f7632', 53);
  // 臺灣欒樹 in early winter: round green crown topped with pink-brown seed capsules
  const luan = G();
  luan.cylinder(0, 0, 0, 0.2, 4.4, bark, 5);
  blob(luan, 0, 6.6, 0, 3.0, 0.8, '#5d8f3f', 60); blob(luan, 1.6, 6.1, 1.0, 2.0, 0.8, '#668f41', 61);
  for (const [x, y, z, r] of [[0.4, 8.2, 0.2, 1.9], [-1.5, 7.7, -0.7, 1.5], [1.7, 7.3, -1.3, 1.4], [-0.5, 7.5, 1.7, 1.5], [2.3, 6.9, 1.3, 1.1]]) blob(luan, x, y, z, r, 0.45, '#a87a62', 62 + Math.round(x * 10));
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
  const tlArm = G(); tlArm.box(0.5, 5.8, 0, 0.5, 0.07, 0.07, 0, col('#9aa0a6')); // unit length along +x (from the kerb-side pole over the approach lanes), scaled per instance
  const tlHead = G(); // horizontal 3-lamp signal facing -z (oncoming traffic)
  tlHead.box(0, 0, 0, 0.6, 0.2, 0.15, 0, col('#2b2b2b'));
  tlHead.box(-0.38, 0, -0.16, 0.13, 0.13, 0.02, 0, col('#522')); // unlit lamps; the lit one is drawn by Chunk.updateLights
  tlHead.box(0, 0, -0.16, 0.13, 0.13, 0.02, 0, col('#552'));
  tlHead.box(0.38, 0, -0.16, 0.13, 0.13, 0.02, 0, col('#253'));

  const ac = G(); ac.box(0, 0, 0, 0.42, 0.28, 0.17, 0, col('#e4e4e0')); ac.box(0.12, 0, 0.175, 0.17, 0.17, 0.01, 0, col('#777'));
  const tank = G(); tank.cylinder(0, 0, 0, 0.7, 0.4, col('#888'), 4); tank.cylinder(0, 0.4, 0, 0.6, 1.3, col('#c9ced4'), 8); // stainless water tank on stand

  const bs = G(); bs.cylinder(0, 0, 0, 0.05, 2.6, grey, 5); bs.box(0, 2.45, 0, 0.3, 0.25, 0.03, 0, col('#1e64b4'));
  const pillar = G(); pillar.cylinder(0, 0, 0, 1.05, 9.5, col('#bdbab2'), 10); pillar.box(0, 9.45, 0, 4.4, 0.55, 1.3, 0, col('#c4c1b9')); // MRT pier with T-cap

  geos = { lamp: lamp.build(), tree: tree.build(), treeTall: treeTall.build(), alstonia: alstonia.build(), treeTier: treeTier.build(), palm: palm.build(), cypress: cypress.build(), treeSmall: treeSmall.build(), banyan: banyan.build(), luan: luan.build(), treeFar: treeFar.build(), bush: bush.build(), car: car.build(), scooter: sc.build(), tlPole: tlPole.build(), tlArm: tlArm.build(), tlHead: tlHead.build(), ac: ac.build(), tank: tank.build(), busstop: bs.build(), pillar: pillar.build() };
  return geos;
}

/** Tree model per kind code in ChunkData.tk (scripts/build-map.mjs), with a colour tint per kind. */
export const TREE_KINDS: { kind: PropKind; tint: number; far: string }[] = [
  { kind: 'tree', tint: 1, far: '#4b8539' }, // 0 broad (樟樹、茄冬 …)
  { kind: 'treeTall', tint: 1, far: '#3f7234' }, // 1 upright (光蠟樹、桃花心木 …)
  { kind: 'alstonia', tint: 1, far: '#3e6f31' }, // 2 黑板樹
  { kind: 'treeTier', tint: 1.15, far: '#6ea04c' }, // 3 小葉欖仁
  { kind: 'palm', tint: 1, far: '#4f7f37' }, // 4 大王椰子
  { kind: 'cypress', tint: 1, far: '#a5632f' }, // 5 落羽松 (winter colour)
  { kind: 'treeSmall', tint: 1, far: '#5e9a46' }, // 6 flowering small trees
  { kind: 'banyan', tint: 1, far: '#3b7230' }, // 7 榕樹
  { kind: 'luan', tint: 1, far: '#7d8247' }, // 8 臺灣欒樹
];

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
