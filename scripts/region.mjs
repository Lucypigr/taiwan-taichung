// Playable region: 8 km x 8 km from 西屯/南屯 (七期, 逢甲, 萬和宮) east to 中區/北區 (台中車站, 台中公園, 中友).
// Change this file (or add more regions) to expand coverage.
export const REGION = {
  id: 'taichung',
  name: '台中 西屯・南屯・中區・北區',
  center: { lat: 24.1575, lon: 120.6524 },
  halfSizeM: 4000, // 8000 m x 8000 m
  chunkSize: 125, // meters per chunk (64 x 64 chunks)
};

const R = 6378137;
export function bbox(region = REGION) {
  const dLat = (region.halfSizeM / R) * (180 / Math.PI);
  const dLon = dLat / Math.cos((region.center.lat * Math.PI) / 180);
  return {
    minLat: region.center.lat - dLat, maxLat: region.center.lat + dLat,
    minLon: region.center.lon - dLon, maxLon: region.center.lon + dLon,
  };
}
// Local tangent-plane projection (meters). +x = east, +z = south (three.js: -z is north).
export function project(lat, lon, region = REGION) {
  const k = Math.PI / 180;
  const x = (lon - region.center.lon) * k * R * Math.cos(region.center.lat * k);
  const z = -(lat - region.center.lat) * k * R;
  return [x, z];
}
