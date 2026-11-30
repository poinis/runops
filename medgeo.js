'use strict';
// EMS Run — คำนวณพิกัด: ระยะ haversine, ตำแหน่ง กม. บนเส้นทาง, อ่านไฟล์ GPX/KML/GeoJSON
const R = 6371, rad = Math.PI / 180;
const haversineKm = (a, b) => {
  const dLat = (b[1] - a[1]) * rad, dLng = (b[0] - a[0]) * rad;
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * rad) * Math.cos(b[1] * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(s));
};
const haversineM = (a, b) => 1000 * haversineKm(a, b);
function lineKm(coords) { let d = 0; for (let i = 1; i < coords.length; i++) d += haversineKm(coords[i - 1], coords[i]); return d; }

// จุดที่ใกล้เส้นที่สุด → { km, distM, snapped:[lng,lat] } (ฉายลงแต่ละช่วงด้วยระนาบท้องถิ่น)
function kmAlong(coords, p) {
  if (!Array.isArray(coords) || coords.length < 2) return null;
  let best = null, cum = 0;
  const kx = Math.cos(p[1] * rad) * 111.32, ky = 110.57;   // กม./องศา
  for (let i = 1; i < coords.length; i++) {
    const a = coords[i - 1], b = coords[i];
    const ax = (a[0] - p[0]) * kx, ay = (a[1] - p[1]) * ky, bx = (b[0] - p[0]) * kx, by = (b[1] - p[1]) * ky;
    const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy;
    let t = len2 ? -(ax * dx + ay * dy) / len2 : 0; t = Math.max(0, Math.min(1, t));
    const sx = ax + t * dx, sy = ay + t * dy, d = Math.hypot(sx, sy);
    const segKm = Math.sqrt(len2);
    if (!best || d < best.distKm) best = { distKm: d, km: cum + t * segKm, snapped: [p[0] + sx / kx, p[1] + sy / ky] };
    cum += segKm;
  }
  return best ? { km: Math.round(best.km * 100) / 100, distM: Math.round(best.distKm * 1000), snapped: best.snapped } : null;
}
// พิกัดที่ กม. X บนเส้น
function pointAtKm(coords, km) {
  if (!Array.isArray(coords) || coords.length < 2) return null;
  let cum = 0;
  for (let i = 1; i < coords.length; i++) {
    const seg = haversineKm(coords[i - 1], coords[i]);
    if (cum + seg >= km) { const t = seg ? (km - cum) / seg : 0; const a = coords[i - 1], b = coords[i]; return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]; }
    cum += seg;
  }
  return coords[coords.length - 1];
}

// อ่านไฟล์เส้นทาง: GPX (trkpt/rtept), KML (LineString coordinates), GeoJSON (LineString/MultiLineString) หรือ JSON [[lng,lat]]
function parseRouteText(text) {
  const t = String(text || '').trim();
  if (!t) return null;
  if (t[0] === '[' || t[0] === '{') {
    const j = JSON.parse(t);
    if (Array.isArray(j)) return j.map((p) => [+p[0], +p[1]]);
    const feats = j.type === 'FeatureCollection' ? j.features : [j];
    for (const f of feats) { const g = f.geometry || f; if (g.type === 'LineString') return g.coordinates.map((p) => [+p[0], +p[1]]); if (g.type === 'MultiLineString') return g.coordinates.flat().map((p) => [+p[0], +p[1]]); }
    return null;
  }
  if (/<gpx/i.test(t)) {
    const pts = [...t.matchAll(/<(?:trkpt|rtept)\s+[^>]*lat="([-\d.]+)"[^>]*lon="([-\d.]+)"/g)].map((m) => [+m[2], +m[1]]);
    const alt = [...t.matchAll(/<(?:trkpt|rtept)\s+[^>]*lon="([-\d.]+)"[^>]*lat="([-\d.]+)"/g)].map((m) => [+m[1], +m[2]]);
    return (pts.length >= alt.length ? pts : alt);
  }
  if (/<kml/i.test(t) || /<LineString/i.test(t)) {
    const m = t.match(/<LineString>[\s\S]*?<coordinates>([\s\S]*?)<\/coordinates>/i);
    if (!m) return null;
    return m[1].trim().split(/\s+/).map((s) => s.split(',')).filter((a) => a.length >= 2).map((a) => [+a[0], +a[1]]);
  }
  return null;
}
// ลดจำนวนจุด (Douglas–Peucker อย่างง่าย) ให้ไฟล์ไม่บวม
function simplify(coords, tolM = 3) {
  if (coords.length < 3) return coords;
  const tol = tolM / 1000;
  const kx = Math.cos(coords[0][1] * rad) * 111.32, ky = 110.57;
  const d2 = (p, a, b) => { const ax = (a[0] - p[0]) * kx, ay = (a[1] - p[1]) * ky, bx = (b[0] - p[0]) * kx, by = (b[1] - p[1]) * ky, dx = bx - ax, dy = by - ay, l = dx * dx + dy * dy; let t = l ? -(ax * dx + ay * dy) / l : 0; t = Math.max(0, Math.min(1, t)); return Math.hypot(ax + t * dx, ay + t * dy); };
  const keep = new Uint8Array(coords.length); keep[0] = keep[coords.length - 1] = 1;
  const stack = [[0, coords.length - 1]];
  while (stack.length) { const [s, e] = stack.pop(); let mi = -1, md = tol; for (let i = s + 1; i < e; i++) { const d = d2(coords[i], coords[s], coords[e]); if (d > md) { md = d; mi = i; } } if (mi > 0) { keep[mi] = 1; stack.push([s, mi], [mi, e]); } }
  return coords.filter((_, i) => keep[i]);
}
module.exports = { haversineKm, haversineM, lineKm, kmAlong, pointAtKm, parseRouteText, simplify };
