/** Chunk data format produced by scripts/build-map.mjs (coordinates in meters, x=east, z=south). */
export interface RoadData { t: string; w: number; p: number[]; s?: number; n?: string; o?: 1; mg?: number } // mg: planted median width on the left
export interface AreaData { t: string; p: number[] }
export interface BuildingData { id: number; h: number; mh?: number; p: number[]; k: string; fe: number; n?: string; g?: 1; v?: 1; s?: string[]; rc?: number; lm?: string } // g: inferred, v: official footprint, rc: roof colour sampled from aerial imagery, lm: hand-modelled landmark style
/** Traffic graph edge (see build-map 'traffic network'): flags f = 1 cars, 2 pedestrians, 4 one-way, 8 no left sidewalk (median / another road), 16 kerb parking, 32 no right sidewalk. */
export interface NetEdge { i: number; a: number; b: number; p: number[]; w: number; s: number; k: number; f: number; g?: number; ra?: number; rb?: number }
export interface ChunkData {
  roads?: RoadData[];
  areas?: AreaData[];
  bld?: BuildingData[];
  mk?: number[]; // [type, x1, z1, x2, z2]...  type 0 yellow, 1 white dashed, 2 white edge, 3 red kerb
  cw?: number[]; // [x, z, ang, width, depth]
  jn?: number[]; // [x, z, roadR, sidewalkR]
  tl?: number[]; // [x, z, ang, armLen]
  lamps?: number[]; // [x, z, ang]
  trees?: number[]; // [x, z, scale]
  tk?: number[]; // tree model kind per tree (see props.ts TREE_KINDS)
  sc?: number[]; // [x, z, ang, colorIdx]
  bs?: number[]; // [x, z, ang]
  rail?: { w: number; p: number[] }[];
  pil?: number[]; // [x, z, ang]
  hg?: number[]; // hedges [x1, z1, x2, z2, width]
  pc?: number[]; // parked cars [x, z, ang, colorIdx]
  bu?: number[]; // shrub clumps [x, z, scale]
  nt?: NetEdge[]; // traffic graph edges touching this chunk
  vd?: number[]; // elevated road deck pieces [x1, z1, h1, x2, z2, h2, width]
  vp?: number[]; // viaduct piers [x, z, deckHeight, ang, deckWidth]
}
export interface Manifest {
  region: string; name: string; halfSize: number; chunkSize: number; grid: number; chunks: string[];
  spawn: { x: number; z: number; heading: number };
  cars: { x: number; z: number; heading: number; color: number }[];
  attribution: string; stats: Record<string, number>;
  sources?: { name: string; publisher: string; url: string; license: string }[];
}
