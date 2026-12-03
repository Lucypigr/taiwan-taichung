// Minimal ESRI Shapefile (.shp polygon/polygonZ + .dbf) reader. No dependencies.
import { readFileSync } from 'node:fs';

/** Yields { index, bbox:[x0,y0,x1,y1], parts: [[[x,y],...], ...] } for polygon records intersecting `filter` bbox. */
export function* readPolygons(shpPath, filter) {
  const b = readFileSync(shpPath);
  let o = 100, index = 0;
  while (o + 8 <= b.length) {
    const len = b.readInt32BE(o + 4) * 2; const c = o + 8; o = c + len;
    const type = b.readInt32LE(c); const i = index++;
    if (type !== 5 && type !== 15 && type !== 25) continue;
    const bbox = [b.readDoubleLE(c + 4), b.readDoubleLE(c + 12), b.readDoubleLE(c + 20), b.readDoubleLE(c + 28)];
    if (filter && (bbox[2] < filter[0] || bbox[0] > filter[2] || bbox[3] < filter[1] || bbox[1] > filter[3])) continue;
    const np = b.readInt32LE(c + 36), n = b.readInt32LE(c + 40);
    const starts = []; for (let k = 0; k < np; k++) starts.push(b.readInt32LE(c + 44 + k * 4));
    const pts = c + 44 + np * 4; const parts = [];
    for (let k = 0; k < np; k++) {
      const end = k + 1 < np ? starts[k + 1] : n; const ring = [];
      for (let j = starts[k]; j < end; j++) ring.push([b.readDoubleLE(pts + j * 16), b.readDoubleLE(pts + j * 16 + 8)]);
      parts.push(ring);
    }
    yield { index: i, bbox, parts };
  }
}

/** Returns a function index -> record object (fields as trimmed strings). */
export function dbfReader(dbfPath) {
  const b = readFileSync(dbfPath);
  const n = b.readUInt32LE(4), headerLen = b.readUInt16LE(8), recLen = b.readUInt16LE(10);
  const fields = []; let off = 1;
  for (let p = 32; b[p] !== 0x0d; p += 32) {
    const name = b.toString('latin1', p, p + 11).replace(/\0.*$/, ''); const len = b[p + 16];
    fields.push({ name, off, len }); off += len;
  }
  return Object.assign((i) => {
    const r = headerLen + i * recLen; const o = {};
    for (const f of fields) o[f.name] = b.toString('utf8', r + f.off, r + f.off + f.len).trim();
    return o;
  }, { count: n, fields: fields.map((f) => f.name) });
}
