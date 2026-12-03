// MVP test region: ~1 km² around 市政路, 台中七期 (Xitun District).
// Change this file (or add more regions) to expand coverage.
export const REGION = {
  id: 'qiqi',
  name: '台中七期 市政路周邊',
  center: { lat: 24.1570, lon: 120.6440 },
  halfSizeM: 500, // 1000 m x 1000 m
  chunkSize: 125, // meters per chunk (8 x 8 chunks)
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
