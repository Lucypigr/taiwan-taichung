// Playable region: 5 km x 5 km around 台中七期, spanning 西屯 (north to 逢甲) and 南屯 (south to 南屯老街/萬和宮).
// Change this file (or add more regions) to expand coverage.
export const REGION = {
  id: 'taichung',
  name: '台中 西屯・南屯',
  center: { lat: 24.1575, lon: 120.6445 },
  halfSizeM: 2500, // 5000 m x 5000 m
  chunkSize: 125, // meters per chunk (40 x 40 chunks)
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
