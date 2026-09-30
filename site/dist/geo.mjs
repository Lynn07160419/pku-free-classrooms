import {locations} from './locations.mjs';
export {locations};

// All inputs are WGS84; no GCJ-02 or BD-09 coordinates are mixed in.
export function distanceMeters(a, b) {
  const rad = n => n * Math.PI / 180;
  const dLat = rad(b.latitude - a.latitude), dLon = rad(b.longitude - a.longitude);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.latitude)) * Math.cos(rad(b.latitude)) * Math.sin(dLon / 2) ** 2;
  return 6371008.8 * 2 * Math.asin(Math.sqrt(Math.min(1, Math.max(0, h))));
}

export function validatePosition(coords) {
  const {latitude, longitude, accuracy} = coords;
  if (![latitude, longitude, accuracy].every(Number.isFinite) || Math.abs(latitude) > 90 || Math.abs(longitude) > 180 || accuracy < 0) {
    throw Error('未取得有效位置，请重试。');
  }
  if (accuracy > 200) throw Error(`定位误差约 ${formatDistance(accuracy)}，暂无法区分附近教学楼，请重试或手动点选。`);
  return {latitude, longitude, accuracy};
}

export function formatDistance(meters) {
  return meters < 1000 ? `${Math.max(10, Math.round(meters / 10) * 10)} 米` : `${(meters / 1000).toFixed(1)} 公里`;
}

export function rankBuildings(names, position, counts = {}, coordinates = locations) {
  return names.map((building, order) => ({building, order, count: counts[building] || 0,
    distance: coordinates[building] ? distanceMeters(position, coordinates[building]) : null
  })).sort((a, b) => (a.distance ?? Infinity) - (b.distance ?? Infinity) || a.order - b.order);
}
