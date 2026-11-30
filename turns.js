'use strict';
// หาทางเลี้ยว/แยกบนเส้นทาง + ตั้งชื่อถนนจาก OSM cache (scripts/osm/ways-cache.json ถ้ามี)
// ใช้ทั้งหน้านำเสนอ (บรรยายเส้นทาง) และ scripts/seed-team.js
const fs = require('fs');
const path = require('path');

const R = 6371;
const segKm = (a, b) => { const dLat = (b[1] - a[1]) * Math.PI / 180, dLng = (b[0] - a[0]) * Math.PI / 180; const x = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * Math.PI / 180) * Math.cos(b[1] * Math.PI / 180) * Math.sin(dLng / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(x)); };
// ทิศ 0 = เหนือ ตามเข็ม
const heading = (a, b) => (Math.atan2((b[0] - a[0]) * Math.cos(a[1] * Math.PI / 180), b[1] - a[1]) * 180 / Math.PI + 360) % 360;
const DIR8 = ['เหนือ', 'ตะวันออกเฉียงเหนือ', 'ตะวันออก', 'ตะวันออกเฉียงใต้', 'ใต้', 'ตะวันตกเฉียงใต้', 'ตะวันตก', 'ตะวันตกเฉียงเหนือ'];
const compass = (deg) => DIR8[Math.round(((deg % 360) + 360) % 360 / 45) % 8];

// แหล่งชื่อถนน: scripts/osm/ways-cache.json (กรุงเทพฯ เดิม) + data/osm/ways-<eventId>.json (scripts/osm-roadnames.js ดึงตามแนวเส้นทางของแต่ละงาน)
// โหลดใหม่เองเมื่อไฟล์เปลี่ยน ไม่ต้องรีสตาร์ต
let ways = [], places = [], stamp = '';
const OSM_DIR = path.join(__dirname, 'data', 'osm');
function osmFiles() { const f = [path.join(__dirname, 'scripts', 'osm', 'ways-cache.json')]; try { for (const n of fs.readdirSync(OSM_DIR)) if (/^ways-[0-9]+[.]json$/.test(n)) f.push(path.join(OSM_DIR, n)); } catch {} return f; }
function loadWays() {
  const files = osmFiles(); const st = files.map((f) => { try { return f + fs.statSync(f).mtimeMs; } catch { return ''; } }).join('|');
  if (st === stamp) return ways;
  stamp = st; ways = []; places = []; const seen = new Set();
  for (const f of files) { try { const j = JSON.parse(fs.readFileSync(f, 'utf8'));
    for (const w of j.elements || []) if (w.type === 'way' && w.tags && w.tags.name && w.geometry && !seen.has(w.id)) { seen.add(w.id); ways.push({ ...w, tags: { ...w.tags, name: w.tags['name:th'] || w.tags.name } }); }
    for (const p of j.places || []) places.push(p); } catch {} }
  return ways;
}
function loadPlaces() { loadWays(); return places; }
function distToSegM(p, a, b) { const kx = 111.32 * Math.cos(p[1] * Math.PI / 180), ky = 110.57; const px = (p[0] - a[0]) * kx, py = (p[1] - a[1]) * ky, bx = (b[0] - a[0]) * kx, by = (b[1] - a[1]) * ky; const l2 = bx * bx + by * by || 1e-9; const t = Math.max(0, Math.min(1, (px * bx + py * by) / l2)); return Math.hypot(px - t * bx, py - t * by) * 1000; }
function roadsNear(pt, maxM = 30) {
  const names = new Map();
  for (const w of loadWays()) for (let i = 1; i < w.geometry.length; i++) {
    const a = [w.geometry[i - 1].lon, w.geometry[i - 1].lat], b = [w.geometry[i].lon, w.geometry[i].lat];
    const d = distToSegM(pt, a, b); if (d <= maxM && (!names.has(w.tags.name) || names.get(w.tags.name) > d)) names.set(w.tags.name, d);
  }
  return [...names.entries()].sort((x, y) => x[1] - y[1]).map((x) => x[0]);
}
// ถนนที่ "เข้า" หลังเลี้ยว = ถนนที่อยู่ใกล้จุดถัดไป ~60 ม. หลังแยก
function roadAfter(C, cum, i) { const target = cum[i] + 0.06; for (let k = i + 1; k < C.length; k++) if (cum[k] >= target) return roadsNear(C[k], 25)[0] || null; return null; }
function roadBefore(C, cum, i) { const target = cum[i] - 0.06; for (let k = i - 1; k >= 0; k--) if (cum[k] <= target) return roadsNear(C[k], 25)[0] || null; return null; }

// คืน { total, start:{pt,heading,road}, finish, turns:[{km, angle, dir, pt, roads, from, to}] }
function analyze(C, { minAngle = 45, mergeKm = 0.12 } = {}) {
  if (!C || C.length < 2) return null;
  const cum = [0]; for (let i = 1; i < C.length; i++) cum.push(cum[i - 1] + segKm(C[i - 1], C[i]));
  const total = cum[cum.length - 1];
  const raw = [];
  for (let i = 1; i < C.length - 1; i++) {
    let j = i - 1; while (j > 0 && cum[i] - cum[j] < 0.04) j--;
    let k = i + 1; while (k < C.length - 1 && cum[k] - cum[i] < 0.04) k++;
    const h1 = heading(C[j], C[i]), h2 = heading(C[i], C[k]);
    let d = ((h2 - h1 + 540) % 360) - 180;   // + = เลี้ยวขวา, - = เลี้ยวซ้าย
    if (Math.abs(d) >= minAngle) raw.push({ i, km: cum[i], angle: Math.abs(d), dir: d > 0 ? 'R' : 'L', pt: C[i], heading_after: h2 });
  }
  const merged = [];
  for (const t of raw.sort((x, y) => y.angle - x.angle)) if (!merged.some((m) => segKm(m.pt, t.pt) < mergeKm)) merged.push(t);
  merged.sort((x, y) => x.km - y.km);
  const turns = merged.map((t) => ({ km: Math.round(t.km * 100) / 100, angle: Math.round(t.angle), dir: t.dir, dir_th: t.angle > 150 ? 'กลับตัว' : t.dir === 'L' ? 'เลี้ยวซ้าย' : 'เลี้ยวขวา', pt: t.pt, heading_after: Math.round(t.heading_after), roads: roadsNear(t.pt), from: roadBefore(C, cum, t.i), to: roadAfter(C, cum, t.i) }));
  const h0 = heading(C[0], C[Math.min(C.length - 1, 5)]);
  const loop = segKm(C[0], C[C.length - 1]) < 0.05;
  return { total: Math.round(total * 100) / 100, loop, start: { pt: C[0], heading: Math.round(h0), compass: compass(h0), road: roadsNear(C[0], 40)[0] || null }, finish: { pt: C[C.length - 1], road: roadsNear(C[C.length - 1], 40)[0] || null }, turns };
}
module.exports = { analyze, roadsNear, segKm, heading, compass, loadWays, loadPlaces };
