'use strict';
// ใส่จุดประจำการ + รายชื่อทีมงานให้ 1 งานจากเส้นทางที่วาดไว้แล้ว
//   node scripts/seed-team.js <eventId> <รายชื่อ.csv> [--reset] [--dry]
// กติกา (ตามที่ผู้จัดสั่ง 2026-10-19): จุดน้ำทุก 2 กม. (อาสา 5 คน/จุด) · ตำรวจ 10 คน + ทีมเส้นทาง 20 คน ตรงแยก/ทางเลี้ยว
//   · แพทย์ 10 คน 2 จุด (เส้นชัย + กม. 6) · รายชื่อเอาจาก CSV (คอลัมน์ ชื่อ-สกุล / เบอร์โทร / สถานะการทำงาน = ทำงาน)
// --reset = ลบจุดและการมอบหมายเดิมของงานก่อน (ไม่ลบ users) · --dry = แค่พิมพ์แผน ไม่เขียน DB
const fs = require('fs');
const path = require('path');
const db = require('../db');

const [eventId, csvPath] = [Number(process.argv[2]), process.argv[3]];
const RESET = process.argv.includes('--reset'), DRY = process.argv.includes('--dry');
if (!eventId || !csvPath) { console.error('ใช้: node scripts/seed-team.js <eventId> <รายชื่อ.csv> [--reset] [--dry]'); process.exit(1); }
const ev = db.prepare('SELECT * FROM events WHERE id = ?').get(eventId); if (!ev) throw new Error('ไม่พบงาน ' + eventId);
const dists = db.prepare('SELECT * FROM distances WHERE event_id = ? ORDER BY km DESC').all(eventId).map((d) => ({ ...d, route: d.route_json ? JSON.parse(d.route_json) : null }));
const main = dists.find((d) => d.route && d.route.coords && d.route.coords.length > 1); if (!main) throw new Error('ยังไม่มีเส้นทาง');
const C = main.route.coords;

// ---------- เรขาคณิต ----------
const R = 6371;
const segKm = (a, b) => { const dLat = (b[1] - a[1]) * Math.PI / 180, dLng = (b[0] - a[0]) * Math.PI / 180; const x = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * Math.PI / 180) * Math.cos(b[1] * Math.PI / 180) * Math.sin(dLng / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(x)); };
const heading = (a, b) => Math.atan2((b[0] - a[0]) * Math.cos(a[1] * Math.PI / 180), b[1] - a[1]) * 180 / Math.PI;
const cum = [0]; for (let i = 1; i < C.length; i++) cum.push(cum[i - 1] + segKm(C[i - 1], C[i]));
const total = cum[cum.length - 1];
function atKm(km) { for (let i = 1; i < C.length; i++) if (cum[i] >= km) { const t = (km - cum[i - 1]) / (cum[i] - cum[i - 1] || 1); return [C[i - 1][0] + (C[i][0] - C[i - 1][0]) * t, C[i - 1][1] + (C[i][1] - C[i - 1][1]) * t]; } return C[C.length - 1]; }

// ชื่อถนนจาก OSM cache (ถ้ามี) เพื่อตั้งชื่อแยก
let ways = [];
try { ways = JSON.parse(fs.readFileSync(path.join(__dirname, 'osm', 'ways-cache.json'), 'utf8')).elements.filter((w) => w.type === 'way' && w.tags && w.tags.name && w.geometry); } catch {}
function roadsNear(pt, maxM = 30) {
  const names = new Map();
  for (const w of ways) for (let i = 1; i < w.geometry.length; i++) {
    const a = [w.geometry[i - 1].lon, w.geometry[i - 1].lat], b = [w.geometry[i].lon, w.geometry[i].lat];
    const d = distToSegM(pt, a, b); if (d <= maxM && (!names.has(w.tags.name) || names.get(w.tags.name) > d)) names.set(w.tags.name, d);
  }
  return [...names.entries()].sort((x, y) => x[1] - y[1]).map((x) => x[0]);
}
function distToSegM(p, a, b) { const kx = 111.32 * Math.cos(p[1] * Math.PI / 180), ky = 110.57; const px = (p[0] - a[0]) * kx, py = (p[1] - a[1]) * ky, bx = (b[0] - a[0]) * kx, by = (b[1] - a[1]) * ky; const l2 = bx * bx + by * by || 1e-9; const t = Math.max(0, Math.min(1, (px * bx + py * by) / l2)); return Math.hypot(px - t * bx, py - t * by) * 1000; }

// ---------- ทางเลี้ยว/แยก ----------
function turns() {
  const out = [];
  for (let i = 1; i < C.length - 1; i++) {
    // มองย้อน/ไปข้างหน้า ~40 ม. กันจุดถี่ ๆ บนโค้ง
    let j = i - 1; while (j > 0 && cum[i] - cum[j] < 0.04) j--;
    let k = i + 1; while (k < C.length - 1 && cum[k] - cum[i] < 0.04) k++;
    let a = heading(C[j], C[i]) - heading(C[i], C[k]); a = Math.abs(((a + 540) % 360) - 180);
    if (a >= 45) out.push({ i, km: cum[i], angle: a, pt: C[i] });
  }
  // รวมที่อยู่ใกล้กันใน 120 ม. เก็บมุมมากสุด
  const merged = [];
  for (const t of out.sort((x, y) => y.angle - x.angle)) if (!merged.some((m) => segKm(m.pt, t.pt) < 0.12)) merged.push(t);
  return merged.sort((x, y) => x.km - y.km);
}
const allTurns = turns();
// เลือก 10 แยกให้กระจายทั่วเส้น: ไล่ตามมุมมากสุด แต่ห่างจากที่เลือกแล้ว ≥ 250 ม.
const picked = [];
for (const t of allTurns.slice().sort((x, y) => y.angle - x.angle)) { if (picked.length >= 10) break; if (segKm(t.pt, C[0]) < 0.15) continue; if (!picked.some((p) => segKm(p.pt, t.pt) < 0.25)) picked.push(t); }
picked.sort((x, y) => x.km - y.km);

// ---------- แผนจุด ----------
const plan = [];
let w = 0; for (let km = 2; km < total - 0.3; km += 2) plan.push({ code: 'W' + (++w), name: `จุดน้ำ กม. ${km}`, kind: 'water', team: 'volunteer', pt: atKm(km), km_mark: km, need: 5, sort: 10 + w });
plan.push({ code: 'M1', name: 'จุดพยาบาล กม. 6', kind: 'medical', team: 'medical', pt: atKm(6), km_mark: 6, need: 5, sort: 30 });
plan.push({ code: 'M2', name: 'จุดพยาบาล เส้นชัย', kind: 'medical', team: 'medical', pt: C[C.length - 1], km_mark: Math.round(total * 10) / 10, need: 5, sort: 31 });
// กระจายคนลงแยก: ตำรวจ 10 คน / ทีมเส้นทาง 20 คน (แยกมุมมากสุดได้คนเพิ่มก่อน)
const spread = (totalPeople) => { const n = picked.length, base = Math.floor(totalPeople / n); let extra = totalPeople - base * n; const byAngle = picked.slice().sort((x, y) => y.angle - x.angle); const m = new Map(picked.map((t) => [t, base])); for (const t of byAngle) { if (!extra) break; m.set(t, base + 1); extra--; } return m; };
const policeNeed = spread(10), courseNeed = spread(20);
picked.forEach((t, n) => {
  const roads = roadsNear(t.pt); const nm = roads.length >= 2 ? `แยก${roads[0]} × ${roads[1]}` : roads.length === 1 ? `ทางเลี้ยว ${roads[0]}` : `ทางเลี้ยวที่ ${n + 1}`;
  const km = Math.round(t.km * 10) / 10;
  plan.push({ code: String(101 + n), name: `${nm} (กม. ${km})`, kind: 'traffic', team: 'police', pt: t.pt, km_mark: km, need: policeNeed.get(t), sort: 40 + n });
  plan.push({ code: 'S' + (n + 1), name: `${nm} (กม. ${km})`, kind: 'marshal', team: 'course', pt: atKm(Math.max(0, t.km - 0.035)), km_mark: km, need: courseNeed.get(t), sort: 60 + n });   // มาร์แชลยืนก่อนถึงแยก ~35 ม. (หมุดไม่ทับตำรวจ)
});

// ---------- รายชื่อ ----------
function parseCsv(text) { const rows = []; let row = [], cell = '', q = false; for (let i = 0; i < text.length; i++) { const ch = text[i]; if (q) { if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += ch; } else if (ch === '"') q = true; else if (ch === ',') { row.push(cell); cell = ''; } else if (ch === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; } else if (ch !== '\r') cell += ch; } if (cell || row.length) { row.push(cell); rows.push(row); } return rows; }
const rows = parseCsv(fs.readFileSync(csvPath, 'utf8').replace(/^﻿/, ''));
const hi = rows.findIndex((r) => r.some((c) => /ชื่อ/.test(c)) && r.some((c) => /เบอร์/.test(c)));
const H = rows[hi]; const ci = (re) => H.findIndex((c) => re.test(c));
const iName = ci(/ชื่อ/), iPhone = ci(/เบอร์/), iStatus = ci(/สถานะการทำงาน|สถานะ/);
const people = rows.slice(hi + 1).map((r) => ({ name: (r[iName] || '').trim().replace(/\s+/g, ' '), phone: (r[iPhone] || '').replace(/\D/g, ''), status: (r[iStatus] || '').trim() }))
  .filter((p) => p.name && (iStatus < 0 || /ทำงาน/.test(p.status)));
const needTotal = plan.reduce((n, p) => n + p.need, 0);
if (people.length < needTotal) console.warn(`รายชื่อมี ${people.length} คน แต่ต้องการ ${needTotal} คน — จะใส่เท่าที่มี`);

// ---------- พิมพ์แผน ----------
console.log(`งาน: ${ev.name} · เส้นหลัก ${main.name} ${total.toFixed(2)} กม. · ทางเลี้ยวทั้งหมด ${allTurns.length} เลือก ${picked.length}`);
for (const p of plan) console.log(`  ${p.code.padEnd(4)} ${p.team.padEnd(9)} กม.${String(p.km_mark).padStart(5)}  ต้องการ ${p.need}  ${p.name}`);
console.log(`รายชื่อใช้ได้ ${people.length} คน · ต้องใช้ ${needTotal} คน`);
if (DRY) process.exit(0);

// ---------- เขียน DB ----------
const q = {
  insPoint: db.prepare('INSERT INTO points (event_id,code,name,kind,team,lng,lat,km_mark,need_count,sort,open_volunteer) VALUES (?,?,?,?,?,?,?,?,?,?,?)'),
  findUser: db.prepare(`SELECT * FROM users WHERE name = ? AND COALESCE(phone,'') = COALESCE(?, '') LIMIT 1`),
  insUser: db.prepare('INSERT INTO users (name,rank,unit,phone,email,team,note) VALUES (?,?,?,?,?,?,?)'),
  insAssign: db.prepare("INSERT INTO assignments (event_id,user_id,point_id,team,role,status,source) VALUES (?,?,?,?,?,'confirmed','import')"),
};
db.exec('BEGIN');
try {
  if (RESET) {
    const a = db.prepare('DELETE FROM assignments WHERE event_id = ?').run(eventId).changes, p = db.prepare('DELETE FROM points WHERE event_id = ?').run(eventId).changes;
    db.prepare('DELETE FROM deliveries WHERE event_id = ?').run(eventId);
    console.log(`ลบของเดิม: การมอบหมาย ${a} · จุด ${p}`);
  }
  let k = 0, made = 0;
  for (const p of plan) {
    const pid = Number(q.insPoint.run(eventId, p.code, p.name, p.kind, p.team, p.pt[0], p.pt[1], p.km_mark, p.need, p.sort, p.team === 'volunteer' ? 1 : 0).lastInsertRowid);
    for (let n = 0; n < p.need && k < people.length; n++, k++) {
      const per = people[k]; let u = q.findUser.get(per.name, per.phone || null);
      if (!u) u = { id: Number(q.insUser.run(per.name, null, 'นักศึกษา', per.phone || null, null, p.team, null).lastInsertRowid) };
      q.insAssign.run(eventId, u.id, pid, p.team, n === 0 ? 'lead' : 'staff'); made++;
    }
  }
  db.exec('COMMIT');
  console.log(`สร้างจุด ${plan.length} จุด · ใส่คน ${made} คน`);
} catch (e) { db.exec('ROLLBACK'); throw e; }
