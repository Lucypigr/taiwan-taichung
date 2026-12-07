// Web Mercator (EPSG:3857) tile/pixel math for GoogleMapsCompatible WMTS tiles.
export const TILE = 256;
export function lonLatToPixel(lat, lon, z) {
  const n = TILE * 2 ** z, s = Math.sin((lat * Math.PI) / 180);
  return [((lon + 180) / 360) * n, (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n];
}
export function pixelToLonLat(px, py, z) {
  const n = TILE * 2 ** z;
  return [(Math.atan(Math.sinh(Math.PI * (1 - (2 * py) / n))) * 180) / Math.PI, (px / n) * 360 - 180];
}
