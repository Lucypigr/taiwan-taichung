import * as THREE from 'three';
import { texApartment, texGlass, texRibbon, texShop, texStone, texTownhouse } from './textures';

/** Shared materials (created once, reused by every chunk to minimise state changes). */
export type FacadeStyle = 'apt' | 'th' | 'glass' | 'ribbon' | 'stone';
export interface Mats {
  ground: THREE.Material;
  plain: THREE.Material;
  facade: Record<FacadeStyle, THREE.Material>;
  shop: THREE.Material;
  prop: THREE.Material;
  water: THREE.Material;
}

let mats: Mats | null = null;
export function getMats(): Mats {
  if (mats) return mats;
  const lam = (o: THREE.MeshLambertMaterialParameters) => new THREE.MeshLambertMaterial({ vertexColors: true, ...o });
  mats = {
    ground: lam({}),
    plain: lam({}),
    facade: { apt: lam({ map: texApartment() }), th: lam({ map: texTownhouse() }), glass: lam({ map: texGlass() }), ribbon: lam({ map: texRibbon() }), stone: lam({ map: texStone() }) },
    shop: lam({ map: texShop() }),
    prop: lam({}),
    water: new THREE.MeshLambertMaterial({ color: 0x4f86a8, transparent: true, opacity: 0.85 }),
  };
  return mats;
}
