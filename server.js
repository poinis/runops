'use strict';
// RunOps — ops.example.com : ระบบวางแผนและคุมทีมงานวิ่ง (Node built-ins + node:sqlite)
const http = require('http');
const fs = require('fs');
const path = require('path');
const db = require('./db');
const { parseXlsx } = require('./xlsx');
const calc = require('./calc');
const turns = require('./turns');

const ROOT = __dirname;
const PUBLIC = path.join(ROOT, 'public');

function loadEnv(p) {
  const e = {};
  try {
    for (const line of fs.readFileSync(p, 'utf8').split('\n')) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
      if (m) e[m[1]] = m[2];
    }
  } catch {}
  return e;
}
const ENV = loadEnv(path.join(ROOT, '.env'));
const PORT = parseInt(process.env.PORT || ENV.PORT || '3110', 10);
const crypto = require('crypto');
const SECRET = ENV.SESSION_SECRET || crypto.randomBytes(32).toString('hex');
const CHECKIN_ANYTIME = (process.env.CHECKIN_ANYTIME || ENV.CHECKIN_ANYTIME) === '1';   // ทดสอบนอกช่วงเวลางาน

// ---------- token แบบ HMAC (ไม่เก็บ session ฝั่งเซิร์ฟเวอร์) ----------
const b64u = (b) => Buffer.from(b).toString('base64url');
const sign = (s) => b64u(crypto.createHmac('sha256', SECRET).update(s).digest());
const makeToken = (payload, days = 3) => { const p = b64u(JSON.stringify({ ...payload, exp: Date.now() + days * 864e5 })); return p + '.' + sign(p); };
function verifyToken(t) {
  t = String(t || ''); const i = t.indexOf('.'); if (i < 0) return null;
  const p = t.slice(0, i), s = t.slice(i + 1), e = sign(p);
  if (s.length !== e.length || !crypto.timingSafeEqual(Buffer.from(s), Buffer.from(e))) return null;
  try { const o = JSON.parse(Buffer.from(p, 'base64url').toString()); return o.exp > Date.now() ? o : null; } catch { return null; }
}
function readToken(req) {
  const t = req.headers['x-token'] || ''; const i = t.indexOf('.'); if (i < 0) return null;
  const p = t.slice(0, i), s = t.slice(i + 1), e = sign(p);
  if (s.length !== e.length || !crypto.timingSafeEqual(Buffer.from(s), Buffer.from(e))) return null;
  try { const o = JSON.parse(Buffer.from(p, 'base64url').toString()); return o.exp > Date.now() ? o : null; } catch { return null; }
}
// ---------- login ผู้จัด (รหัสเดียวทั้งระบบในเฟสนี้; scrypt ใน .env + cookie HMAC 7 วัน) ----------
const PASS_HASH = ENV.ADMIN_PASS_HASH || '';
function verifyPassword(pw) {
  if (!PASS_HASH.includes(':')) return false;
  const [salt, hash] = PASS_HASH.split(':');
  const der = crypto.scryptSync(String(pw || ''), Buffer.from(salt, 'hex'), 64), known = Buffer.from(hash, 'hex');
  return der.length === known.length && crypto.timingSafeEqual(der, known);
}
function cookies(req) { const c = {}; const h = req.headers.cookie; if (h) for (const part of h.split(';')) { const i = part.indexOf('='); if (i > 0) c[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim()); } return c; }
// ผู้ใช้หลังบ้าน (บัญชีใน accounts.js) · null = ไม่ได้เข้าระบบ
function adminOf(req) { return acc.accountOf(req); }
const loginAttempts = new Map();   // ip → {n, until}
// หน้าที่เปิดสาธารณะ: รายการงาน, หน้ามือถือเช็กอิน, login; ที่เหลือต้อง login
const PUBLIC_PAGE = (p) => /^\/p\/[A-Za-z0-9_-]{8,}$/.test(p) || p === '/login' || p === '/login.html' || p === '/vol.html' || p === '/crew.html' || p.startsWith('/manual/') || /^\/c\/\d+$/.test(p) || /^\/(checkin|app)\.(js|css)$/.test(p) || /\.(css|js|png|jpg|svg|ico|woff2)$/.test(p);
// API สาธารณะ: อ่านรายการงาน/งาน (หน้ามือถือใช้) + เช็กอินของเจ้าหน้าที่ (ใช้ token จุด)
const PUBLIC_API = (p, method) => (method === 'GET' && (/^\/api\/events\/\d+$/.test(p) || /^\/api\/landmarks\/\d+\/photo$/.test(p) || /^\/api\/p\/[A-Za-z0-9_-]{8,}\/present$/.test(p))) || p === '/api/checkin' || p === '/api/checkin/status' || p === '/api/checkin/incident' || p === '/api/checkin/stock' || p === '/api/checkin/stock/undo' || p === '/api/checkout' || /^\/api\/events\/\d+\/checkin\/login$/.test(p) || p === '/api/login' || p === '/api/logout' || p === '/api/me';

// เวลาไทย (+7) ของงาน: อยู่ในช่วงเช็กอินไหม
function checkinWindow(ev) {
  if (!ev.date || !ev.checkin_open || !ev.checkin_close) return { open: true, reason: 'ไม่ได้ตั้งช่วงเวลา' };
  const now = Date.now() + 7 * 3600e3;
  const d = (hm) => Date.parse(`${ev.date}T${hm}:00Z`);
  const open = now >= d(ev.checkin_open) - 0 && now <= d(ev.checkin_close);
  return { open, from: ev.checkin_open, to: ev.checkin_close, date: ev.date };
}
// เวลาเลิกของคน/จุด (เวลาไทย): กะของคน > กะของจุด > ปิดเช็กอินของงาน · early = ออกก่อนเวลาเกิน 10 นาที
function shiftEnd(ev, p, a) {
  const hm = (a && a.shift_end) || p.shift_end || ev.checkin_close; if (!ev.date || !hm || !/^\d{1,2}:\d{2}$/.test(hm)) return null;
  const end = Date.parse(`${ev.date}T${hm.padStart(5, '0')}:00Z`), now = Date.now() + 7 * 3600e3;
  return { hm, early: now < end - 10 * 60e3 };
}
const haversineM = (a, b) => 1000 * (function () { const R = 6371, r = Math.PI / 180, dLat = (b[1] - a[1]) * r, dLng = (b[0] - a[0]) * r;
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * r) * Math.cos(b[1] * r) * Math.sin(dLng / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(s)); })();

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.mp4': 'video/mp4', '.webm': 'video/webm',
  '.woff2': 'font/woff2', '.gpx': 'application/gpx+xml', '.webp': 'image/webp',
};

// ---------- helpers ----------
const json = (res, code, obj) => {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
};
const fail = (res, code, msg) => json(res, code, { error: msg });
async function readJson(req, limit = 2e6) {
  let size = 0; const chunks = [];
  for await (const c of req) { size += c.length; if (size > limit) throw new Error('payload too large'); chunks.push(c); }
  const s = Buffer.concat(chunks).toString('utf8');
  return s ? JSON.parse(s) : {};
}
const slugify = (s) => String(s || '').toLowerCase().normalize('NFKD')
  .replace(/[^a-z0-9ก-๙\s-]/g, '').trim().replace(/[\s_]+/g, '-').replace(/-+/g, '-').slice(0, 60);

// ระยะทางตามเส้น (haversine) หน่วยกิโลเมตร
function lineKm(coords) {
  if (!Array.isArray(coords) || coords.length < 2) return 0;
  const R = 6371, rad = Math.PI / 180;
  let d = 0;
  for (let i = 1; i < coords.length; i++) {
    const [x1, y1] = coords[i - 1], [x2, y2] = coords[i];
    const dLat = (y2 - y1) * rad, dLng = (x2 - x1) * rad;
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(y1 * rad) * Math.cos(y2 * rad) * Math.sin(dLng / 2) ** 2;
    d += 2 * R * Math.asin(Math.sqrt(a));
  }
  return d;
}
const validCoords = (c) => Array.isArray(c) && c.every((p) => Array.isArray(p) && p.length >= 2
  && Number.isFinite(p[0]) && Number.isFinite(p[1]) && Math.abs(p[0]) <= 180 && Math.abs(p[1]) <= 90);

const DIST_COLORS = ['#e11d48', '#2563eb', '#16a34a', '#d97706', '#7c3aed', '#0891b2'];

// ---------- queries ----------
const q = {
  events: db.prepare(`SELECT e.*, (SELECT COUNT(*) FROM distances d WHERE d.event_id=e.id) AS n_dist,
    (SELECT COUNT(*) FROM points p WHERE p.event_id=e.id) AS n_points,
    (SELECT COALESCE(SUM(runners),0) FROM distances d WHERE d.event_id=e.id) AS runners
    FROM events e ORDER BY date DESC, id DESC`),
  event: db.prepare('SELECT * FROM events WHERE id = ?'),
  eventBySlug: db.prepare('SELECT id FROM events WHERE slug = ?'),
  insEvent: db.prepare(`INSERT INTO events (slug,name,date,venue,organizer,checkin_open,checkin_close,cancel_hours,geo_radius_m,auto_approve,template,center_lng,center_lat,zoom)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`),
  updEvent: db.prepare(`UPDATE events SET name=?,date=?,venue=?,organizer=?,checkin_open=?,checkin_close=?,cancel_hours=?,geo_radius_m=?,auto_approve=?,template=?,status=?,center_lng=?,center_lat=?,zoom=?,updated_at=datetime('now') WHERE id=?`),
  delEvent: db.prepare('DELETE FROM events WHERE id = ?'),
  setVol: db.prepare('UPDATE events SET volunteer_open=?, volunteer_note=?, volunteer_pay=? WHERE id=?'),
  setPointOpen: db.prepare('UPDATE points SET open_volunteer=? WHERE id=?'),
  planParams: db.prepare('SELECT key, value FROM plan_params WHERE event_id = ?'),
  setParam: db.prepare('INSERT INTO plan_params (event_id, key, value) VALUES (?,?,?) ON CONFLICT(event_id, key) DO UPDATE SET value = excluded.value'),
  delParams: db.prepare('DELETE FROM plan_params WHERE event_id = ?'),
  setNeed: db.prepare('UPDATE points SET need_count=? WHERE id=?'),
  insIncident: db.prepare('INSERT INTO incidents (event_id,type,note,lat,lng,accuracy_m,point_id,assignment_id,reporter) VALUES (?,?,?,?,?,?,?,?,?)'),
  incident: db.prepare('SELECT * FROM incidents WHERE id = ?'),
  setIncidentPhoto: db.prepare('UPDATE incidents SET photo=? WHERE id=?'),
  incidents: db.prepare(`SELECT i.*, p.code AS point_code, p.name AS point_name, u.name AS reporter_name, u.phone AS reporter_phone
    FROM incidents i LEFT JOIN points p ON p.id = i.point_id LEFT JOIN assignments a ON a.id = i.assignment_id LEFT JOIN users u ON u.id = a.user_id
    WHERE i.event_id = ? ORDER BY i.status = 'closed', i.id DESC LIMIT 200`),
  acceptIncident: db.prepare("UPDATE incidents SET status='accepted', accepted_at=datetime('now') WHERE id=? AND status='new'"),
  closeIncident: db.prepare("UPDATE incidents SET status='closed', closed_at=datetime('now'), resolution=? WHERE id=?"),
  reopenIncident: db.prepare("UPDATE incidents SET status='new', accepted_at=NULL, closed_at=NULL WHERE id=?"),
  dists: db.prepare('SELECT * FROM distances WHERE event_id = ? ORDER BY sort, id'),
  dist: db.prepare('SELECT * FROM distances WHERE id = ?'),
  insDist: db.prepare('INSERT INTO distances (event_id,name,km,runners,start_time,color,sort) VALUES (?,?,?,?,?,?,?)'),
  updDist: db.prepare('UPDATE distances SET name=?,km=?,runners=?,start_time=?,color=?,sort=? WHERE id=?'),
  delDistsNotIn: (eventId, keep) => db.prepare(`DELETE FROM distances WHERE event_id=? AND id NOT IN (${keep.map(() => '?').join(',') || 'NULL'})`).run(eventId, ...keep),
  setRoute: db.prepare('UPDATE distances SET route_json=?, route_km=? WHERE id=?'),
  points: db.prepare('SELECT * FROM points WHERE event_id = ? ORDER BY sort, id'),
  point: db.prepare('SELECT * FROM points WHERE id = ?'),
  insPoint: db.prepare('INSERT INTO points (event_id,code,name,kind,team,lng,lat,km_mark,sector,need_count,shift_start,shift_end,radius_m,note,sort) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)'),
  updPoint: db.prepare('UPDATE points SET code=?,name=?,kind=?,team=?,lng=?,lat=?,km_mark=?,sector=?,need_count=?,shift_start=?,shift_end=?,radius_m=?,note=?,sort=? WHERE id=?'),
  delPoint: db.prepare('DELETE FROM points WHERE id = ?'),
  // ทีมงาน
  staff: db.prepare(`SELECT a.id, a.event_id, a.user_id, a.point_id, a.team, a.role, a.status, a.shift_start, a.shift_end, a.note,
      a.source, a.score, a.score_note, a.pay_amount, a.paid_at, a.pay_note, a.pay_method, a.paid_by, a.crew_type, a.crew_group, a.pay_slip IS NOT NULL AS has_slip, u.bank_name, u.bank_account, u.bank_holder, u.bank_qr IS NOT NULL AS has_bank_qr,
      u.name, u.rank, u.unit, u.phone, u.email, CASE WHEN u.avatar IS NOT NULL THEN '/api/users/' || u.id || '/avatar?' || u.avatar ELSE u.line_picture END AS avatar_url, p.code AS point_code, p.name AS point_name, p.kind AS point_kind,
      (SELECT MIN(at) FROM checkins c WHERE c.assignment_id = a.id) AS checked_at,
      (SELECT checkout_at FROM checkins c WHERE c.assignment_id = a.id ORDER BY c.id DESC LIMIT 1) AS checkout_at,
      -- ประวัติข้ามงาน (ไม่นับงานนี้) ใช้ให้คะแนนอาสา
      (SELECT COUNT(*) FROM assignments x WHERE x.user_id = u.id AND x.event_id != a.event_id AND x.status IN ('checked_in','done')) AS past_events,
      (SELECT COUNT(*) FROM assignments x WHERE x.user_id = u.id AND x.event_id != a.event_id AND x.status IN ('no_show','cancelled_late')) AS past_bad,
      (SELECT ROUND(AVG(score), 1) FROM assignments x WHERE x.user_id = u.id AND x.event_id != a.event_id AND x.score IS NOT NULL) AS past_avg
    FROM assignments a JOIN users u ON u.id = a.user_id LEFT JOIN points p ON p.id = a.point_id
    WHERE a.event_id = ? ORDER BY a.team, p.sort, p.code, u.name`),
  setScore: db.prepare('UPDATE assignments SET score=?, score_note=? WHERE id=?'),
  // ส่งของถึงจุด
  deliveries: db.prepare('SELECT d.*, p.code AS point_code, p.name AS point_name, p.kind AS point_kind, p.km_mark, p.sort FROM deliveries d JOIN points p ON p.id = d.point_id WHERE d.event_id = ? ORDER BY p.sort, p.km_mark, p.code, d.id'),
  delivery: db.prepare('SELECT * FROM deliveries WHERE id = ?'),
  upsertDelivery: db.prepare(`INSERT INTO deliveries (event_id, point_id, item, qty_plan, source) VALUES (?,?,?,?,?)
    ON CONFLICT(event_id, point_id, item) DO UPDATE SET qty_plan = excluded.qty_plan`),
  pruneCalcDeliveries: db.prepare("DELETE FROM deliveries WHERE event_id = ? AND source = 'calc' AND delivered_at IS NULL AND id NOT IN (SELECT value FROM json_each(?))"),
  markDelivery: db.prepare('UPDATE deliveries SET delivered_at=?, delivered_by=?, qty_sent=?, note=? WHERE id=?'),
  delDelivery: db.prepare('DELETE FROM deliveries WHERE id = ?'),
  supplyByPoint: db.prepare('SELECT point_id, COUNT(*) AS total, SUM(delivered_at IS NOT NULL) AS done FROM deliveries WHERE event_id = ? GROUP BY point_id'),
  setPay: db.prepare('UPDATE assignments SET pay_amount=?, paid_at=?, pay_note=?, pay_method=?, paid_by=? WHERE id=?'),
  setPaySlip: db.prepare('UPDATE assignments SET pay_slip=? WHERE id=?'),
  assignment: db.prepare('SELECT * FROM assignments WHERE id = ?'),
  findUser: db.prepare(`SELECT * FROM users WHERE name = ? AND COALESCE(phone,'') = COALESCE(?, '') LIMIT 1`),
  findUserByName: db.prepare('SELECT * FROM users WHERE name = ? LIMIT 1'),
  insUser: db.prepare('INSERT INTO users (name,rank,unit,phone,email,team,note) VALUES (?,?,?,?,?,?,?)'),
  updUser: db.prepare('UPDATE users SET name=?,rank=?,unit=?,phone=?,email=?,team=?,note=? WHERE id=?'),
  user: db.prepare('SELECT * FROM users WHERE id = ?'),
  insAssign: db.prepare('INSERT INTO assignments (event_id,user_id,point_id,team,role,status,shift_start,shift_end,note) VALUES (?,?,?,?,?,?,?,?,?)'),
  updAssign: db.prepare('UPDATE assignments SET point_id=?,team=?,role=?,status=?,shift_start=?,shift_end=?,note=? WHERE id=?'),
  delAssign: db.prepare('DELETE FROM assignments WHERE id = ?'),
  assignByUser: db.prepare('SELECT * FROM assignments WHERE event_id = ? AND user_id = ?'),
  pointByCode: db.prepare('SELECT * FROM points WHERE event_id = ? AND code = ? COLLATE NOCASE'),
  pointByName: db.prepare('SELECT * FROM points WHERE event_id = ? AND name LIKE ? LIMIT 1'),
  // เช็กอิน
  peopleAtPoint: db.prepare(`SELECT a.id, a.status, a.role, a.team, u.name, u.rank,
      (SELECT at FROM checkins c WHERE c.assignment_id = a.id ORDER BY c.id DESC LIMIT 1) AS checked_at,
      (SELECT result FROM checkins c WHERE c.assignment_id = a.id ORDER BY c.id DESC LIMIT 1) AS checkin_result,
      (SELECT distance_m FROM checkins c WHERE c.assignment_id = a.id ORDER BY c.id DESC LIMIT 1) AS distance_m,
      (SELECT id FROM checkins c WHERE c.assignment_id = a.id AND c.photo IS NOT NULL ORDER BY c.id DESC LIMIT 1) AS photo_checkin_id,
      (SELECT checkout_at FROM checkins c WHERE c.assignment_id = a.id ORDER BY c.id DESC LIMIT 1) AS checkout_at
    FROM assignments a JOIN users u ON u.id = a.user_id WHERE a.event_id = ? AND a.point_id = ? ORDER BY a.role DESC, u.name`),
  insCheckin: db.prepare('INSERT INTO checkins (assignment_id,point_id,lat,lng,accuracy_m,distance_m,within_radius,result,device_id,by_assignment_id) VALUES (?,?,?,?,?,?,?,?,?,?)'),
  setAssignStatus: db.prepare('UPDATE assignments SET status=? WHERE id=?'),
  setCheckout: db.prepare("UPDATE checkins SET checkout_at = datetime('now'), checkout_lat = ?, checkout_lng = ?, checkout_distance_m = ?, checkout_result = ?, checkout_note = ? WHERE id = ?"),
  undoCheckout: db.prepare('UPDATE checkins SET checkout_at = NULL, checkout_lat = NULL, checkout_lng = NULL, checkout_distance_m = NULL, checkout_result = NULL, checkout_note = NULL WHERE id = ?'),
  deviceOf: db.prepare('SELECT * FROM devices WHERE assignment_id = ? AND unbound_at IS NULL ORDER BY id DESC LIMIT 1'),
  insDevice: db.prepare('INSERT INTO devices (assignment_id, device_id) VALUES (?,?)'),
  lastCheckin: db.prepare('SELECT * FROM checkins WHERE assignment_id = ? ORDER BY id DESC LIMIT 1'),
  checkin: db.prepare('SELECT * FROM checkins WHERE id = ?'),
  // สถานะวันงาน: ทุกคนในงาน + เช็กอินล่าสุด
  eventStatus: db.prepare(`SELECT a.id, a.point_id, a.team, a.role, a.status, u.name, u.rank, u.phone,
      c.id AS checkin_id, c.at AS checked_at, c.checkout_at, c.checkout_result, c.checkout_note, c.result, c.distance_m, c.accuracy_m, c.confirmed_at, c.photo IS NOT NULL AS has_photo,
      (SELECT COUNT(*) FROM devices d WHERE d.assignment_id = a.id AND d.unbound_at IS NULL) AS bound
    FROM assignments a JOIN users u ON u.id = a.user_id
    LEFT JOIN checkins c ON c.id = (SELECT id FROM checkins WHERE assignment_id = a.id ORDER BY id DESC LIMIT 1)
    WHERE a.event_id = ? ORDER BY a.point_id, a.role DESC, u.name`),
  // ย้อนดูรายวัน (?day=YYYY-MM-DD เวลาไทย): ใช้เช็กอินล่าสุด "ของวันนั้น" และวางคนไว้ที่จุดที่เช็กอินวันนั้น
  eventStatusDay: db.prepare(`SELECT a.id, COALESCE(c.point_id, a.point_id) AS point_id, a.team, a.role, a.status, u.name, u.rank, u.phone,
      c.id AS checkin_id, c.at AS checked_at, c.checkout_at, c.checkout_result, c.checkout_note, c.result, c.distance_m, c.accuracy_m, c.confirmed_at, c.photo IS NOT NULL AS has_photo,
      (SELECT COUNT(*) FROM devices d WHERE d.assignment_id = a.id AND d.unbound_at IS NULL) AS bound
    FROM assignments a JOIN users u ON u.id = a.user_id
    LEFT JOIN checkins c ON c.id = (SELECT id FROM checkins WHERE assignment_id = a.id AND date(at, '+7 hours') BETWEEN ? AND ? ORDER BY id DESC LIMIT 1)
    WHERE a.event_id = ? ORDER BY a.point_id, a.role DESC, u.name`),
  checkinDays: db.prepare(`SELECT date(c.at, '+7 hours') AS d, COUNT(*) AS n FROM checkins c JOIN assignments a ON a.id = c.assignment_id WHERE a.event_id = ? GROUP BY d ORDER BY d`),
  confirmCheckin: db.prepare("UPDATE checkins SET confirmed_at = datetime('now'), confirmed_by = ? WHERE id = ?"),
  unbindDevices: db.prepare("UPDATE devices SET unbound_at = datetime('now') WHERE assignment_id = ? AND unbound_at IS NULL"),
  setPhoto: db.prepare('UPDATE checkins SET photo=? WHERE id=?'),
  // ลิงก์ดูอย่างเดียว
  links: db.prepare('SELECT * FROM share_links WHERE event_id = ? ORDER BY revoked_at IS NOT NULL, id DESC'),
  link: db.prepare('SELECT * FROM share_links WHERE id = ?'),
  linkByToken: db.prepare('SELECT * FROM share_links WHERE token = ?'),
  insLink: db.prepare('INSERT INTO share_links (event_id, token, label, pages, teams) VALUES (?,?,?,?,?)'),
  landmarks: db.prepare('SELECT * FROM landmarks WHERE event_id = ? ORDER BY sort, id'),
  landmark: db.prepare('SELECT * FROM landmarks WHERE id = ?'),
  insLandmark: db.prepare('INSERT INTO landmarks (event_id,name,subtitle,detail,icon,color,lng,lat,credit,credit_url,hold,play,sort) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)'),
  updLandmark: db.prepare('UPDATE landmarks SET name=?,subtitle=?,detail=?,icon=?,color=?,lng=?,lat=?,credit=?,credit_url=?,hold=?,play=?,sort=? WHERE id=?'),
  setLandmarkPhoto: db.prepare('UPDATE landmarks SET photo = ? WHERE id = ?'),
  delLandmark: db.prepare('DELETE FROM landmarks WHERE id = ?'),
  revokeLink: db.prepare("UPDATE share_links SET revoked_at = datetime('now') WHERE id = ?"),
  touchLink: db.prepare("UPDATE share_links SET last_used_at = datetime('now'), uses = uses + 1 WHERE id = ?"),
};
const LINK_PAGES = ['present', 'control', 'plan', 'supply'];
// ฝ่าย/ทีมของงาน: events.teams JSON หรือ 4 ฝ่ายมาตรฐาน ('volunteer' ต้องมีเสมอ เพราะระบบรับสมัครอาสาผูกกับ id นี้)
const DEFAULT_TEAMS = [
  { id: 'police', name: 'ตำรวจ', icon: '👮', color: '#1e3a8a', unit: 'นาย' },
  { id: 'course', name: 'ทีมเส้นทาง', icon: '🚩', color: '#ea580c', unit: 'คน' },
  { id: 'volunteer', name: 'อาสาสมัคร', icon: '🙋', color: '#0284c7', unit: 'คน' },
  { id: 'medical', name: 'แพทย์', icon: '✚', color: '#dc2626', unit: 'คน' },
];
function teamsOf(ev) { try { const a = ev && ev.teams ? JSON.parse(ev.teams) : null; return Array.isArray(a) && a.length ? a : DEFAULT_TEAMS; } catch { return DEFAULT_TEAMS; } }
const teamIds = (ev) => teamsOf(ev).map((t) => t.id);
// ตรวจรายการฝ่ายที่ผู้จัดส่งมา → คืน array ที่สะอาด หรือ string ข้อผิดพลาด
function cleanTeams(arr) {
  if (!Array.isArray(arr) || !arr.length) return 'ต้องมีอย่างน้อย 1 ฝ่าย';
  if (arr.length > 12) return 'ฝ่ายได้ไม่เกิน 12';
  const out = [], seen = new Set();
  for (const t of arr) {
    const id = String(t.id || '').trim();
    if (!/^[a-z][a-z0-9_]{0,23}$/.test(id)) return 'รหัสฝ่ายไม่ถูกต้อง: ' + id;
    if (seen.has(id)) return 'รหัสฝ่ายซ้ำ: ' + id; seen.add(id);
    const name = String(t.name || '').trim().slice(0, 40); if (!name) return 'ใส่ชื่อฝ่าย';
    const icon = String(t.icon || '●').trim().slice(0, 4) || '●';
    const color = /^#[0-9a-f]{6}$/i.test(String(t.color || '')) ? String(t.color).toLowerCase() : '#64748b';
    const unit = t.unit === 'นาย' ? 'นาย' : 'คน';
    out.push({ id, name, icon, color, unit });
  }
  if (!seen.has('volunteer')) return 'ต้องมีฝ่าย "อาสาสมัคร" (volunteer) เสมอ เปลี่ยนชื่อได้แต่ลบไม่ได้';
  return out;
}
const parseLink = (l) => l && ({ ...l, pages: JSON.parse(l.pages || '[]'), teams: l.teams ? JSON.parse(l.teams) : null });
// (viewer ถูกกำหนดในแต่ละ request ใน api(); ใช้ร่วมกับ VIEWER_API)
// ผู้ดูจากลิงก์ (cookie ro_view) → ลิงก์ที่ยังใช้ได้ หรือ null
function viewerOf(req) {
  const o = verifyToken(cookies(req).ro_view); if (!o || o.k !== 'view') return null;
  const l = parseLink(q.link.get(o.l)); return l && !l.revoked_at ? l : null;
}
// GET ที่ผู้ดูเปิดได้ในงานของลิงก์ตัวเอง
const VIEWER_API = (p, method, v) => (method === 'GET' && (
  p === `/api/events/${v.event_id}/status` || p === `/api/events/${v.event_id}/incidents` || p === `/api/events/${v.event_id}/plan` || p === `/api/events/${v.event_id}/deliveries` || p === `/api/events/${v.event_id}/present` || p === `/api/events/${v.event_id}/schematic` ||
  p === `/api/events/${v.event_id}/stock` || /^\/api\/(checkins|incidents)\/\d+\/photo$/.test(p))) ||
  // ลิงก์ทีมส่งของ/ผู้ควบคุม: รับงานเติมของ + กดเติมแล้ว
  ((v.pages.includes('supply') || v.pages.includes('control')) && method === 'POST' && new RegExp(`^/api/events/${v.event_id}/stock/\\d+/(ack|refill)$`).test(p)) ||
  // ลิงก์ทีมส่งของ: ติ๊กส่งถึงได้ (เขียนได้อย่างเดียวตรงนี้)
  (v.pages.includes('supply') && method === 'POST' && /^\/api\/deliveries\/\d+$/.test(p));
const VIEWER_PAGE = (p, v) => { const r = p.match(/^\/e\/(\d+)\/(present|control|plan|supply|packlist)$/); return !!r && Number(r[1]) === v.event_id && v.pages.includes(r[2] === 'packlist' ? 'plan' : r[2]); };
const PHOTOS = path.join(ROOT, 'data', 'photos');
// ของที่ส่งถึงจุด: key ตรงกับคอลัมน์ผลลัพธ์ของ calc.compute
const SUPPLY_ITEMS = { water_l: ['น้ำเปล่า', 'ลิตร'], elec_l: ['เกลือแร่', 'ลิตร'], bottles: ['น้ำขวด', 'ขวด'], ice_kg: ['น้ำแข็ง', 'กก.'], cups: ['แก้ว', 'ใบ'], tables: ['โต๊ะ', 'ตัว'], tents: ['เต็นท์', 'หลัง'], bins: ['ถังขยะ', 'ใบ'], bags: ['ถุงขยะ', 'ใบ'] };
// รับรูปเป็น data URL (jpeg/png/webp) ย่อมาจากมือถือแล้ว เก็บเป็นไฟล์ data/photos/<event>/<checkin>.jpg
function savePhoto(dataUrl, eventId, checkinId) {
  const mm = String(dataUrl || '').match(/^data:image\/(jpeg|jpg|png|webp);base64,([A-Za-z0-9+/=]+)$/);
  if (!mm) return null;
  const buf = Buffer.from(mm[2], 'base64');
  if (buf.length > 4e6) throw new Error('รูปใหญ่เกิน 4 MB');
  const dir = path.join(PHOTOS, String(eventId)); fs.mkdirSync(dir, { recursive: true });
  const ext = mm[1] === 'png' ? 'png' : mm[1] === 'webp' ? 'webp' : 'jpg';
  const rel = `${eventId}/${checkinId}.${ext}`;   // checkinId อาจเป็น 'inc-<id>' สำหรับรูปเหตุการณ์
  fs.writeFileSync(path.join(PHOTOS, rel), buf);
  return rel;
}
function sendPhoto(res, rel) {
  const file = path.join(PHOTOS, rel); if (!file.startsWith(PHOTOS) || !fs.existsSync(file)) return fail(res, 404, 'ไม่มีรูป');
  res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'image/jpeg', 'Cache-Control': 'private, max-age=86400' });
  return fs.createReadStream(file).pipe(res);
}

// ---------- นำเข้ารายชื่อทีมงาน (Excel/CSV) ----------
// หัวคอลัมน์ที่รู้จัก (ไทย/อังกฤษ) → คีย์มาตรฐาน; จับคู่แบบตรงก่อน แล้วค่อย substring
const COLMAP = {
  name: ['ชื่อ-นามสกุล', 'ชื่อ-สกุล', 'ชื่อ นามสกุล', 'ชื่อสกุล', 'ชื่อ', 'name', 'fullname', 'full name'],
  first_name: ['ชื่อจริง', 'first name', 'firstname'],
  last_name: ['นามสกุล', 'สกุล', 'last name', 'lastname', 'surname'],
  rank: ['ยศ', 'ตำแหน่ง', 'rank', 'position', 'title'],
  unit: ['หน่วย', 'สังกัด', 'หน่วยงาน', 'สน.', 'unit', 'department', 'station'],
  phone: ['เบอร์โทร', 'เบอร์', 'โทร', 'โทรศัพท์', 'มือถือ', 'phone', 'tel', 'mobile'],
  email: ['อีเมล', 'email', 'e-mail'],
  team: ['ทีม', 'ประเภท', 'กลุ่ม', 'team', 'group', 'type'],
  point_code: ['รหัสจุด', 'รหัส', 'code', 'point code'],
  point_name: ['จุดประจำการ', 'จุดยืน', 'จุด', 'ตำแหน่งจุด', 'point', 'location', 'station'],
  role: ['บทบาท', 'หน้าที่', 'role'],
  note: ['หมายเหตุ', 'note', 'remark', 'remarks'],
};
function detectCols(header) {
  const norm = (s) => String(s || '').trim().toLowerCase().replace(/[\s_\-.()]/g, '');
  const cols = header.map(norm);
  const idx = {}, used = new Set();
  for (const key of Object.keys(COLMAP)) for (const alias of COLMAP[key]) {
    const i = cols.indexOf(norm(alias)); if (i >= 0 && !used.has(i)) { idx[key] = i; used.add(i); break; }
  }
  for (const key of Object.keys(COLMAP)) {
    if (idx[key] != null) continue;
    for (const alias of COLMAP[key].map(norm).sort((a, b) => b.length - a.length)) {
      if (alias.length < 3) continue;
      const i = cols.findIndex((c, j) => !used.has(j) && c && (c.includes(alias) || alias.includes(c)));
      if (i >= 0) { idx[key] = i; used.add(i); break; }
    }
  }
  return idx;
}
function parseCSV(text) {
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
    else if (c === '"') q = true;
    else if (c === ',' || c === '\t') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((x) => String(x).trim()));
}
const TEAM_WORDS = { police: ['police', 'ตำรวจ', 'จราจร', 'สายตรวจ', 'ตร'], course: ['course', 'เส้นทาง', 'route', 'ทีมเส้นทาง', 'มาร์แชล'], volunteer: ['volunteer', 'อาสา', 'อาสาสมัคร', 'vol'], medical: ['medical', 'แพทย์', 'พยาบาล', 'medic', 'ems', 'กู้ชีพ'] };
function teamOf(s, fallback, teams) {
  const v = String(s || '').trim().toLowerCase(); if (!v) return fallback;
  for (const t of teams || []) if (v === t.id || v.includes(String(t.name).toLowerCase())) return t.id;
  for (const [t, words] of Object.entries(TEAM_WORDS)) if (words.some((w) => v.includes(w)) && (!teams || teams.some((x) => x.id === t))) return t;
  return fallback;
}
const normPhone = (s) => { const d = String(s || '').replace(/\D/g, ''); return d ? (d.startsWith('66') && d.length === 11 ? '0' + d.slice(2) : d) : null; };

function importStaff(eventId, sheets, defaultTeam) {
  const report = { added: 0, updated: 0, skipped: 0, unmatched: [], sheets: [] };
  const evTeams = teamsOf(q.event.get(eventId));
  for (const sheet of sheets) {
    const rows = sheet.rows.filter((r) => r.some((x) => String(x ?? '').trim()));
    if (rows.length < 2) continue;
    // หาแถวหัวตาราง: แถวแรกที่จับคู่คอลัมน์ชื่อได้
    let hi = rows.findIndex((r) => { const i = detectCols(r); return i.name != null || (i.first_name != null && i.last_name != null); });
    if (hi < 0) { report.sheets.push({ name: sheet.name, error: 'ไม่พบคอลัมน์ชื่อ' }); continue; }
    const idx = detectCols(rows[hi]);
    const get = (r, k) => idx[k] == null ? '' : String(r[idx[k]] ?? '').trim();
    let n = 0;
    for (const r of rows.slice(hi + 1)) {
      let name = get(r, 'name') || get(r, 'first_name');
      const last = get(r, 'last_name');
      if (last && name && !name.includes(last)) name = `${name} ${last}`;   // ไฟล์แยกคอลัมน์ ชื่อ / นามสกุล
      if (!name) { report.skipped++; continue; }
      const rank = get(r, 'rank') || null, unit = get(r, 'unit') || null, phone = normPhone(get(r, 'phone')), email = get(r, 'email') || null;
      const team = teamOf(get(r, 'team'), defaultTeam, evTeams);
      const role = /หัวหน้า|lead|head/i.test(get(r, 'role')) ? 'lead' : 'staff';
      const note = get(r, 'note') || null;
      // จุด: รหัสก่อน แล้วค่อยชื่อ
      let point = null; const code = get(r, 'point_code'), pname = get(r, 'point_name');
      if (code) point = q.pointByCode.get(eventId, code);
      if (!point && pname) point = q.pointByName.get(eventId, `%${pname}%`);
      if (!point && (code || pname)) report.unmatched.push({ name, point: code || pname });
      let u = q.findUser.get(name, phone) || (!phone ? q.findUserByName.get(name) : null);
      if (u) q.updUser.run(name, rank ?? u.rank, unit ?? u.unit, phone ?? u.phone, email ?? u.email, team, note ?? u.note, u.id);
      else u = q.user.get(Number(q.insUser.run(name, rank, unit, phone, email, team, note).lastInsertRowid));
      const a = q.assignByUser.get(eventId, u.id);
      if (a) { q.updAssign.run(point ? point.id : a.point_id, team, role, a.status, a.shift_start, a.shift_end, note ?? a.note, a.id); report.updated++; }
      else { q.insAssign.run(eventId, u.id, point ? point.id : null, team, role, 'confirmed', null, null, note); report.added++; }
      n++;
    }
    report.sheets.push({ name: sheet.name, rows: n, columns: Object.keys(idx) });
  }
  return report;
}

function parseDist(d) {
  return d.route_json ? { ...d, route: JSON.parse(d.route_json), route_json: undefined } : { ...d, route: null, route_json: undefined };
}
function fullEvent(id) {
  const ev = q.event.get(id);
  if (!ev) return null;
  return { ...ev, distances: q.dists.all(id).map(parseDist), points: q.points.all(id) };
}

// บันทึกระยะของงาน: มี id = อัปเดต, ไม่มี = เพิ่ม, ที่หายไปจากรายการ = ลบ
function saveDistances(eventId, list) {
  const keep = [];
  list.forEach((d, i) => {
    const name = String(d.name || '').trim(); if (!name) return;
    const km = d.km === '' || d.km == null ? null : Number(d.km);
    const runners = Math.max(0, parseInt(d.runners || 0, 10) || 0);
    const color = d.color || DIST_COLORS[i % DIST_COLORS.length];
    if (d.id && q.dist.get(d.id)?.event_id === eventId) {
      q.updDist.run(name, km, runners, d.start_time || null, color, i, d.id); keep.push(d.id);
    } else {
      const r = q.insDist.run(eventId, name, km, runners, d.start_time || null, color, i); keep.push(Number(r.lastInsertRowid));
    }
  });
  q.delDistsNotIn(eventId, keep);
}

const INCIDENT_TYPES = { injury: '🚑 นักวิ่งบาดเจ็บ/หมดสติ', supply: '💧 ของหมด (น้ำ/แก้ว/น้ำแข็ง)', traffic: '🚗 ปัญหาจราจร/รถเข้าเส้นทาง', equipment: '🔧 อุปกรณ์เสีย/ขาด', lost: '🧒 คนหาย/ของหาย', other: '📣 อื่นๆ' };
const STOCK_ITEMS = { water: '💧 น้ำ', ice: '🧊 น้ำแข็ง', cups: '🥤 แก้ว' };
const STOCK_LEVELS = { ok: 'พอ', low: 'ใกล้หมด', out: 'หมด' };
const STOCK_KINDS = new Set(['water', 'food', 'finish']);
// งานที่ใช้ลงทะเบียนหน้างานแบบไม่เลือกจุด (crew_events.free_mode): ไม่มีการ์ดสต็อก ใช้แจ้งเหตุ "ของหมด" แทน · จุดไม่จำกัดจำนวนคน
const freeMode = (eventId) => { try { return !!(db.prepare('SELECT free_mode FROM crew_events WHERE event_id = ?').get(eventId) || {}).free_mode; } catch { return false; } };   // จุดที่มีปุ่มแจ้งสต็อก
// สต็อกปัจจุบัน = แถวล่าสุดต่อ (จุด, ของ)
function stockNow(eventId, pointId) {
  const rows = db.prepare(`SELECT s.* FROM stock_reports s JOIN (SELECT MAX(id) id FROM stock_reports WHERE event_id = ?${pointId ? ' AND point_id = ?' : ''} GROUP BY point_id, item) x ON x.id = s.id`).all(...(pointId ? [eventId, pointId] : [eventId]));
  const out = {}; for (const r of rows) (out[r.point_id] = out[r.point_id] || {})[r.item] = { level: r.level, at: r.created_at, by: r.by_name, source: r.source, ack_at: r.ack_at, ack_by: r.ack_by, id: r.id };
  return out;
}
// แจ้ง Telegram ถ้าตั้ง TELEGRAM_BOT_TOKEN + TELEGRAM_CHAT_ID ใน .env (ไม่ตั้ง = ข้าม)
function telegram(text) {
  if (!ENV.TELEGRAM_BOT_TOKEN || !ENV.TELEGRAM_CHAT_ID) return;
  fetch(`https://api.telegram.org/bot${ENV.TELEGRAM_BOT_TOKEN}/sendMessage`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: ENV.TELEGRAM_CHAT_ID, text, disable_web_page_preview: true }) }).catch((e) => console.error('telegram', e.message));
}

const pool = require('./pool');
const acc = require('./accounts')({ json, fail, readJson, makeToken, verifyToken, cookies, ENV });
// ระบบแพทย์ฉุกเฉิน (ย้ายจาก EMS Run): หน้าเว็บ /ems/... · API /api/ems/... (ตรวจสิทธิ์เองในโมดูล)
// ลงทะเบียนหน้างาน (เด็กจุดน้ำ walk-up + LINE แยกต่องาน): หน้า /j/<id>, /crew/<id> · API /api/crew/...
const crew = require('./crew')({ json, fail, readJson, makeToken, verifyToken, cookies, ENV, normPhone, savePhoto, acc, ROOT });
const medic = require('./medic')({ json, fail, readJson, makeToken, verifyToken, acc, telegram, ENV, ROOT });
const vol = require('./volunteer')({ json, fail, readJson, makeToken, verifyToken, cookies, ENV, normPhone, sendPhoto, savePhoto });
const rk = require('./runkup')({ json, fail, makeToken, ENV });   // เชื่อม RunKup: ซิงก์งาน + SSO

// ---------- API ----------
async function api(req, res, url) {
  if (url.pathname.startsWith('/api/ems/')) return medic.api(req, res, url);
  if (url.pathname.startsWith('/api/crew/')) return crew.api(req, res, url);
  const m = (re) => url.pathname.match(re);
  let r;

  // ---------- login ----------
  if (url.pathname === '/api/login' && req.method === 'POST') return acc.login(req, res, verifyPassword);
  if (url.pathname === '/api/logout') { res.writeHead(200, { 'Content-Type': 'application/json', 'Set-Cookie': 'ro_admin=; Path=/; Max-Age=0' }); return res.end('{"ok":true}'); }
  const viewer = adminOf(req) ? null : viewerOf(req);   // ผู้ดูจากลิงก์ (ไม่ใช่ผู้จัด)
  const me = adminOf(req);
  if (url.pathname === '/api/me') return json(res, 200, { admin: !!me, account: me ? acc.meInfo(me) : null, viewer: viewer && { event_id: viewer.event_id, label: viewer.label, pages: viewer.pages, teams: viewer.teams } });
  if (url.pathname.startsWith('/api/v/')) return vol.api(req, res, url);   // อาสาสมัคร: ตรวจสิทธิ์เองในโมดูล
  if (url.pathname.startsWith('/api/integrations/runkup/')) return rk.api(req, res, url);   // RunKup → RunOps (ลายเซ็น HMAC แทนการ login)
  if (!PUBLIC_API(url.pathname, req.method) && !me && !(viewer && VIEWER_API(url.pathname, req.method, viewer))) return fail(res, 401, 'กรุณาเข้าสู่ระบบผู้จัด');
  // บริษัท/บทบาท: งานของบริษัทอื่น = ไม่พบ · ผู้ควบคุมแก้แผนไม่ได้ · ข้อมูลเงินเฉพาะเจ้าของ
  if (me && !PUBLIC_API(url.pathname, req.method)) { const g = acc.guard(me, req.method, url.pathname); if (g) return fail(res, g.code, g.msg); }
  if (me && /^\/api\/(account|org|admin)\//.test(url.pathname) && !url.pathname.startsWith('/api/org/volunteers') && !url.pathname.startsWith('/api/admin/volunteers')) { const out = await acc.api(req, res, url, me); if (out !== null) return; return fail(res, 404, 'ไม่พบ'); }
  // ---------- ผู้ดูแลระบบ: อาสาทั้งระบบ (ติดต่อชวนร่วมงาน / เพิ่มเข้าคลังบริษัท) · guard ให้ผ่านเฉพาะ super ----------
  if (me && url.pathname.startsWith('/api/admin/volunteers')) {
    let rr;
    if (url.pathname === '/api/admin/volunteers' && req.method === 'GET') return json(res, 200, pool.allList());
    if ((rr = url.pathname.match(/^\/api\/admin\/volunteers\/(\d+)$/)) && req.method === 'GET') return json(res, 200, pool.allHistory(Number(rr[1])));
    if ((rr = url.pathname.match(/^\/api\/admin\/volunteers\/(\d+)\/pool$/)) && req.method === 'POST') {
      const b = await readJson(req); const org = db.prepare('SELECT id FROM orgs WHERE id = ?').get(Number(b.org_id)); if (!org) return fail(res, 404, 'ไม่พบบริษัท');
      if (!q.user.get(Number(rr[1]))) return fail(res, 404, 'ไม่พบอาสา');
      pool.addToOrg(org.id, Number(rr[1])); return json(res, 200, { ok: true });
    }
    return fail(res, 404, 'ไม่พบ');
  }
  // ---------- คลังอาสาสมัครของบริษัท ----------
  if (me && url.pathname.startsWith('/api/org/volunteers')) {
    const orgId = me.role === 'super' ? Number(url.searchParams.get('org')) || null : me.org_id; if (!orgId) return fail(res, 400, 'เลือกบริษัท');
    const money = acc.seesMoney(me); let rr;
    if (url.pathname === '/api/org/volunteers' && req.method === 'GET') return json(res, 200, pool.list(orgId, money));
    if (url.pathname.startsWith('/api/org/volunteers/all')) {   // ทีมอาสาเห็นอาสาทั้งระบบเพื่อโทรชวนร่วมงาน (ไม่เห็นบัญชีธนาคาร/ค่าตอบแทน)
      const og = db.prepare('SELECT type FROM orgs WHERE id = ?').get(orgId);
      if (me.role !== 'super' && (!og || og.type !== 'volunteer')) return fail(res, 403, 'เฉพาะทีมอาสา');
      const strip = (o) => { for (const k of ['bank_name', 'bank_account', 'bank_holder', 'has_bank_qr', 'pay_amount', 'paid_at', 'pay_note', 'pay_method', 'paid_by', 'has_slip']) delete o[k]; return o; };
      // เฉพาะคนที่ยินยอมฉบับที่ให้ทีมอาสาเห็น (2026-11-02 ขึ้นไป) หรืออยู่ในคลังของทีมอยู่แล้ว
      if (url.pathname === '/api/org/volunteers/all' && req.method === 'GET') return json(res, 200, pool.allList().filter((r) => (r.consent_version || '') >= '2026-11-02' || r.orgs.some((o) => o.id === orgId)).map(strip));
      if ((rr = url.pathname.match(/^\/api\/org\/volunteers\/all\/(\d+)$/)) && req.method === 'GET') return json(res, 200, pool.allHistory(Number(rr[1])).map(strip));
      if ((rr = url.pathname.match(/^\/api\/org\/volunteers\/all\/(\d+)\/pool$/)) && req.method === 'POST') {
        if (!acc.can(me, 'pool.manage')) return fail(res, 403, 'ไม่มีสิทธิ์จัดการคลังอาสา');
        if (!q.user.get(Number(rr[1]))) return fail(res, 404, 'ไม่พบอาสา');
        pool.addToOrg(orgId, Number(rr[1])); return json(res, 200, { ok: true });
      }
      return fail(res, 404, 'ไม่พบ');
    }
    if ((rr = url.pathname.match(/^\/api\/org\/volunteers\/(\d+)$/)) && req.method === 'GET') {
      const uid = Number(rr[1]); if (!pool.statusIn(orgId, uid)) return fail(res, 404, 'ไม่พบในคลัง');
      return json(res, 200, pool.history(orgId, uid, money));
    }
    if ((rr = url.pathname.match(/^\/api\/org\/volunteers\/(\d+)$/)) && req.method === 'PUT') {
      const uid = Number(rr[1]); if (!pool.statusIn(orgId, uid)) return fail(res, 404, 'ไม่พบในคลัง');
      const b = await readJson(req);
      if (b.status !== undefined) { if (!['pending', 'approved', 'rejected'].includes(b.status)) return fail(res, 400, 'สถานะไม่ถูกต้อง'); pool.setStatus(orgId, uid, b.status, me.id || null); }
      if (b.tags !== undefined || b.note !== undefined) { const cur = pool.q.get.get(orgId, uid); pool.setInfo(orgId, uid, b.tags !== undefined ? b.tags : cur.tags, b.note !== undefined ? b.note : cur.note); }
      return json(res, 200, { ok: true });
    }
    if (url.pathname === '/api/org/volunteers/bulk' && req.method === 'POST') {
      const b = await readJson(req); if (!['approved', 'rejected'].includes(b.status)) return fail(res, 400, 'สถานะไม่ถูกต้อง');
      let n = 0; for (const uid of (Array.isArray(b.user_ids) ? b.user_ids : []).slice(0, 500)) n += pool.setStatus(orgId, Number(uid), b.status, me.id || null);
      return json(res, 200, { ok: true, n });
    }
    return fail(res, 404, 'ไม่พบ');
  }

  // ---------- ลิงก์ดูอย่างเดียว (ผู้จัดจัดการ) ----------
  if ((r = m(/^\/api\/events\/(\d+)\/links$/)) && req.method === 'GET') return json(res, 200, q.links.all(Number(r[1])).map(parseLink));
  if ((r = m(/^\/api\/events\/(\d+)\/links$/)) && req.method === 'POST') {
    const id = Number(r[1]); const ev = q.event.get(id); if (!ev) return fail(res, 404, 'ไม่พบงาน');
    const b = await readJson(req);
    const pages = (Array.isArray(b.pages) ? b.pages : []).filter((p) => LINK_PAGES.includes(p));
    if (!pages.length) return fail(res, 400, 'เลือกอย่างน้อย 1 หน้า');
    const TEAMS = teamIds(ev);
    const teams = Array.isArray(b.teams) ? b.teams.filter((t) => TEAMS.includes(t)) : [];
    const token = crypto.randomBytes(9).toString('base64url');
    const ins = q.insLink.run(id, token, String(b.label || '').trim().slice(0, 80) || 'ลิงก์ดู', JSON.stringify(pages), teams.length && teams.length < TEAMS.length ? JSON.stringify(teams) : null);
    return json(res, 200, parseLink(q.link.get(Number(ins.lastInsertRowid))));
  }
  if ((r = m(/^\/api\/links\/(\d+)\/revoke$/)) && req.method === 'POST') { q.revokeLink.run(Number(r[1])); return json(res, 200, { ok: true }); }

  // ---------- รายงานเหตุ (ผู้ควบคุม) ----------
  if ((r = m(/^\/api\/events\/(\d+)\/incidents$/)) && req.method === 'GET') {
    if (!q.event.get(Number(r[1]))) return fail(res, 404, 'ไม่พบงาน');
    return json(res, 200, { types: INCIDENT_TYPES, incidents: q.incidents.all(Number(r[1])).map((i) => ({ ...i, photo: !!i.photo })) });
  }
  if ((r = m(/^\/api\/incidents\/(\d+)\/(accept|close|reopen)$/)) && req.method === 'POST') {
    const i = q.incident.get(Number(r[1])); if (!i) return fail(res, 404, 'ไม่พบเหตุ');
    const b = await readJson(req);
    if (r[2] === 'accept') q.acceptIncident.run(i.id); else if (r[2] === 'close') q.closeIncident.run(String(b.resolution || '').slice(0, 300) || null, i.id); else q.reopenIncident.run(i.id);
    return json(res, 200, { ok: true });
  }

  // ---------- กำหนดการวันงาน (ไทม์ไลน์หน้าผู้ควบคุม) ----------
  if ((r = m(/^\/api\/events\/(\d+)\/teams$/)) && req.method === 'PUT') {
    const id = Number(r[1]); if (!q.event.get(id)) return fail(res, 404, 'ไม่พบงาน');
    const b = await readJson(req);
    const teams = cleanTeams(b.teams); if (typeof teams === 'string') return fail(res, 400, teams);
    // ฝ่ายที่ถูกลบแต่ยังมีจุด/คนอยู่ → ไม่ให้ลบ
    const ids = new Set(teams.map((t) => t.id));
    const used = new Set([...db.prepare('SELECT DISTINCT team FROM points WHERE event_id = ?').all(id), ...db.prepare("SELECT DISTINCT team FROM assignments WHERE event_id = ? AND status NOT IN ('cancelled','cancelled_late','organizer_cancelled')").all(id)].map((x) => x.team).filter((t) => t && !ids.has(t)));
    if (used.size) return fail(res, 400, 'ลบไม่ได้ ยังมีจุดหรือคนอยู่ในฝ่าย: ' + [...used].join(', '));
    db.prepare('UPDATE events SET teams = ? WHERE id = ?').run(JSON.stringify(teams), id);
    return json(res, 200, { ok: true, teams });
  }
  if ((r = m(/^\/api\/events\/(\d+)\/schedule$/)) && req.method === 'PUT') {
    const id = Number(r[1]); if (!q.event.get(id)) return fail(res, 404, 'ไม่พบงาน');
    const b = await readJson(req);
    db.prepare('UPDATE events SET schedule = ? WHERE id = ?').run(String(b.schedule || '').slice(0, 3000) || null, id);
    return json(res, 200, { ok: true });
  }
  // ---------- ผังถนน + จุดยืน: คลี่เส้นทางหลักเป็นช่วงถนนตรง ๆ ระหว่างทางเลี้ยว ----------
  if ((r = m(/^\/api\/events\/(\d+)\/schematic$/)) && req.method === 'GET') {
    const id = Number(r[1]); const ev = fullEvent(id); if (!ev) return fail(res, 404, 'ไม่พบงาน');
    const teamOk = (t) => !viewer || !viewer.teams || viewer.teams.includes(t);
    const main = ev.distances.filter((d) => d.route && d.route.coords && d.route.coords.length > 1).sort((a, b) => (b.km || 0) - (a.km || 0))[0];
    if (!main) return json(res, 200, { segments: [], distance: null });
    const C = main.route.coords, g = turns.analyze(C);
    const cum = [0]; for (let i = 1; i < C.length; i++) cum.push(cum[i - 1] + turns.segKm(C[i - 1], C[i]));
    // ตำแหน่งบนเส้น (กม.) + ฝั่งถนน ของพิกัดใด ๆ: หาช่วงที่ใกล้สุด
    const project = (pt, hint) => { let best = { d: 1e9 }; const cands = []; for (let i = 1; i < C.length; i++) { const a = C[i - 1], b = C[i]; const kx = 111.32 * Math.cos(pt[1] * Math.PI / 180), ky = 110.57; const px = (pt[0] - a[0]) * kx, py = (pt[1] - a[1]) * ky, bx = (b[0] - a[0]) * kx, by = (b[1] - a[1]) * ky; const l2 = bx * bx + by * by || 1e-9; const t = Math.max(0, Math.min(1, (px * bx + py * by) / l2)); const d = Math.hypot(px - t * bx, py - t * by); const c = { d, km: cum[i - 1] + (cum[i] - cum[i - 1]) * t, side: (bx * py - by * px) > 0 ? 'L' : 'R' }; if (d < best.d) best = c; if (hint != null && d < 0.08) cands.push(c); }
      if (hint != null && cands.length) best = cands.sort((x, y) => Math.abs(x.km - hint) - Math.abs(y.km - hint))[0];
      return { dist_m: Math.round(best.d * 1000), km: Math.round(best.km * 1000) / 1000, side: best.side }; };
    const cuts = [0, ...g.turns.map((t) => t.km), g.total];
    const pts = ev.points.filter((p) => p.lng != null && teamOk(p.team)).map((p) => ({ id: p.id, code: p.code, name: p.name, kind: p.kind, team: p.team, need_count: p.need_count, note: p.note || null, shift_start: p.shift_start || null, shift_end: p.shift_end || null, ...project([p.lng, p.lat], p.km_mark) })).filter((p) => p.dist_m <= 150);
    // ถนนที่ตัดผ่านเส้นทาง (จาก OSM cache): ชื่อถนนที่เข้าใกล้เส้น ≤ 20 ม. แต่ไม่ใช่ถนนที่วิ่งอยู่
    const crossings = [];
    // ถนนจาก OSM cache (turns.loadWays: กรุงเทพฯ เดิม + data/osm/ways-<id>.json จาก scripts/osm-roadnames.js) · ตัดทางที่อยู่นอกกรอบเส้นทางทิ้งก่อน
    let bx0 = 180, by0 = 90, bx1 = -180, by1 = -90; for (const c of C) { bx0 = Math.min(bx0, c[0]); bx1 = Math.max(bx1, c[0]); by0 = Math.min(by0, c[1]); by1 = Math.max(by1, c[1]); }
    const PAD = 0.003, inBox = (g) => g.lon >= bx0 - PAD && g.lon <= bx1 + PAD && g.lat >= by0 - PAD && g.lat <= by1 + PAD;
    const ways = turns.loadWays().filter((w) => w.geometry.some(inBox));
    const places = turns.loadPlaces().filter((p) => inBox({ lon: p.lon, lat: p.lat }));
    const PLACE_TH = { school: 'โรงเรียน', university: 'มหาวิทยาลัย', hospital: 'โรงพยาบาล', place_of_worship: 'วัด/ศาสนสถาน', hotel: 'โรงแรม', fuel: 'ปั๊มน้ำมัน', police: 'สถานีตำรวจ', convenience: 'ร้านสะดวกซื้อ', park: 'สวน', marketplace: 'ตลาด', bank: 'ธนาคาร', restaurant: 'ร้านอาหาร', cafe: 'คาเฟ่' };
    // จุดบนเส้นทางที่ระยะ km
    const at = (km) => { for (let i = 1; i < C.length; i++) if (cum[i] >= km) { const t = (km - cum[i - 1]) / ((cum[i] - cum[i - 1]) || 1e-9); return [C[i - 1][0] + (C[i][0] - C[i - 1][0]) * t, C[i - 1][1] + (C[i][1] - C[i - 1][1]) * t]; } return C[C.length - 1]; };
    const nearPlace = (pt, maxM) => { let best = null; for (const p of places) { const d = turns.segKm(pt, [p.lon, p.lat]) * 1000; if (d <= maxM && (!best || d < best.d)) best = { name: p.name, kind: PLACE_TH[p.kind] || null, d: Math.round(d) }; } return best; };
    pts.forEach((p) => { const pt = ev.points.find((x) => x.id === p.id); p.place = nearPlace([pt.lng, pt.lat], 80); p.road = turns.roadsNear([pt.lng, pt.lat], 40)[0] || null; });
    for (const w of ways) { const hits = []; for (const gpt of w.geometry) { const pr = project([gpt.lon, gpt.lat]); if (pr.dist_m <= 20) hits.push(pr); } if (!hits.length) continue;
      // ถ้าทางนี้แนบเส้นทางยาว > 100 ม. = ถนนที่วิ่งอยู่ ไม่ใช่ทางตัด
      const kms = hits.map((h) => h.km); if (Math.max(...kms) - Math.min(...kms) > 0.1) continue;
      const best = hits.sort((x, y) => x.dist_m - y.dist_m)[0]; const far = w.geometry.map((g) => project([g.lon, g.lat])).sort((x, y) => y.dist_m - x.dist_m)[0];
      crossings.push({ name: w.tags.name, km: best.km, side: far.side }); }
    const segments = [];
    for (let i = 0; i < cuts.length - 1; i++) {
      const a = cuts[i], b = cuts[i + 1]; if (b - a < 0.05) continue;
      // ชื่อถนน: ถนนหลังทางเลี้ยว · ไม่มีก็ใช้ชื่อที่เจอบ่อยสุดตลอดช่วง (สุ่มทุก 100 ม. ระยะ ≤ 35 ม.)
      let road = i === 0 ? (g.start.road || g.turns[0]?.from || null) : (g.turns[i - 1].to || null);
      if (!road) { const cnt = {}; for (let k = a + 0.05; k < b - 0.02; k += 0.1) { const n = turns.roadsNear(at(k), 35)[0]; if (n) cnt[n] = (cnt[n] || 0) + (/วงเวียน/.test(n) ? 0.2 : 1); } road = Object.entries(cnt).sort((x, y) => y[1] - x[1])[0]?.[0] || null; }
      // OSM ไม่มีชื่อถนนเลย → บอกตำแหน่งด้วยสถานที่ใกล้กลางช่วง
      const roadNote = road ? null : (() => { const pl = nearPlace(at((a + b) / 2), 600); return pl ? 'ถนนไม่มีชื่อในแผนที่ · ใกล้ ' + pl.name : 'ถนนไม่มีชื่อในแผนที่'; })();
      const cr = crossings.filter((c) => c.km > a + 0.03 && c.km < b - 0.03 && c.name !== road).sort((x, y) => x.km - y.km);
      const dedup = []; for (const c of cr) if (!dedup.some((d) => d.name === c.name && Math.abs(d.km - c.km) < 0.3)) dedup.push(c);
      segments.push({ idx: i + 1, road: road || roadNote, road_named: !!road, km_start: Math.round(a * 100) / 100, km_end: Math.round(b * 100) / 100, heading: i === 0 ? g.start.heading : g.turns[i - 1].heading_after, compass: turns.compass(i === 0 ? g.start.heading : g.turns[i - 1].heading_after),
        turn_in: i === 0 ? null : g.turns[i - 1].dir_th, turn_out: i < g.turns.length ? g.turns[i].dir_th + (g.turns[i].to ? ' เข้า ' + g.turns[i].to : '') : 'เส้นชัย',
        points: pts.filter((p) => p.km >= a && (p.km < b || (i === cuts.length - 2 && p.km <= b + 0.05))).map((p) => ({ ...p, at: Math.round((p.km - a) * 1000) / 1000 })), crossings: dedup.map((c) => ({ ...c, at: Math.round((c.km - a) * 1000) / 1000 })),
        // หลัก กม. ในช่วงนี้ + คำบรรยาย: ถนนที่อยู่ · ทางแยกที่ใกล้ (≤150 ม.) · สถานที่ริมทางที่ใกล้ (≤150 ม.)
        km_marks: Array.from({ length: Math.max(0, Math.floor(b + 1e-9) - Math.ceil(a - 1e-9) + 1) }, (_, k) => Math.ceil(a - 1e-9) + k).filter((k) => k > 0 && k >= a && k <= b).map((k) => { const pt = at(k);
          const here = turns.roadsNear(pt, 30)[0] || road;
          const cx = crossings.filter((c) => Math.abs(c.km - k) <= 0.15 && c.name !== here && c.name !== road).sort((x, y) => Math.abs(x.km - k) - Math.abs(y.km - k))[0];
          return { km: k, at: Math.round((k - a) * 1000) / 1000, road: here, cross: cx ? cx.name : null, place: nearPlace(pt, 150), lat: Math.round(pt[1] * 1e5) / 1e5, lng: Math.round(pt[0] * 1e5) / 1e5 }; }) });
    }
    return json(res, 200, { event: { id: ev.id, name: ev.name, date: ev.date }, distance: { id: main.id, name: main.name, color: main.color, total: g.total }, osm: ways.length > 0, segments });
  }

  // ---------- ข้อมูลหน้านำเสนอ: เส้นทาง+ทางเลี้ยว, จุดพร้อมของใช้และคน ----------
  // หน้าสาธารณะ /p/<token> (ฝังเว็บอื่น/แชร์): ใช้ลิงก์ดูอย่างเดียวที่เปิดหน้านำเสนอ · ไม่ส่งชื่อ-เบอร์ทีมงาน · เฉพาะจุดบริการนักวิ่ง
  if ((r = m(/^\/api\/p\/([A-Za-z0-9_-]{8,})\/present$/)) && req.method === 'GET') {
    const l = parseLink(q.linkByToken.get(r[1]));
    if (!l || l.revoked_at || !l.pages.includes('present')) return fail(res, 404, 'ลิงก์นี้ถูกยกเลิกแล้ว หรือไม่ถูกต้อง');
    q.touchLink.run(l.id);
    const out = presentPayload(l.event_id, l, true); if (!out) return fail(res, 404, 'ไม่พบงาน');
    return json(res, 200, out);
  }
  // ลิงก์แชร์สาธารณะของงาน (ใช้ลิงก์ "แชร์/ฝังเว็บ" ที่มีอยู่ หรือสร้างใหม่)
  if ((r = m(/^\/api\/events\/(\d+)\/public-link$/)) && req.method === 'POST') {
    const id = Number(r[1]); if (!q.event.get(id)) return fail(res, 404, 'ไม่พบงาน');
    let l = q.links.all(id).map(parseLink).find((x) => !x.revoked_at && x.label === 'แชร์/ฝังเว็บ (สาธารณะ)');
    if (!l) { const token = crypto.randomBytes(9).toString('base64url'); const ins = q.insLink.run(id, token, 'แชร์/ฝังเว็บ (สาธารณะ)', JSON.stringify(['present']), null); l = parseLink(q.link.get(Number(ins.lastInsertRowid))); }
    return json(res, 200, { token: l.token, url: `/p/${l.token}` });
  }
  // ---------- แลนด์มาร์ก (ผู้จัด) ----------
  if ((r = m(/^\/api\/events\/(\d+)\/landmarks$/)) && req.method === 'GET') return json(res, 200, q.landmarks.all(Number(r[1])).map(lmOut));
  if ((r = m(/^\/api\/events\/(\d+)\/landmarks$/)) && req.method === 'POST') {
    const id = Number(r[1]); if (!q.event.get(id)) return fail(res, 404, 'ไม่พบงาน');
    const b = await readJson(req, 8e6); const v = lmClean(b, {}); if (typeof v === 'string') return fail(res, 400, v);
    const ins = q.insLandmark.run(id, v.name, v.subtitle, v.detail, v.icon, v.color, v.lng, v.lat, v.credit, v.credit_url, v.hold, v.play, v.sort);
    const lid = Number(ins.lastInsertRowid);
    if (b.photo_data) { try { const rel = savePhoto(b.photo_data, id, `lm-${lid}-${Date.now()}`); if (rel) q.setLandmarkPhoto.run(rel, lid); } catch (e) { return fail(res, 400, e.message); } }
    return json(res, 201, lmOut(q.landmark.get(lid)));
  }
  if ((r = m(/^\/api\/landmarks\/(\d+)$/)) && req.method === 'PUT') {
    const lid = Number(r[1]); const old = q.landmark.get(lid); if (!old) return fail(res, 404, 'ไม่พบแลนด์มาร์ก');
    const b = await readJson(req, 8e6); const v = lmClean(b, old); if (typeof v === 'string') return fail(res, 400, v);
    q.updLandmark.run(v.name, v.subtitle, v.detail, v.icon, v.color, v.lng, v.lat, v.credit, v.credit_url, v.hold, v.play, v.sort, lid);
    if (b.photo_data) { try { const rel = savePhoto(b.photo_data, old.event_id, `lm-${lid}-${Date.now()}`); if (rel) { q.setLandmarkPhoto.run(rel, lid); rmPhoto(old.photo); } } catch (e) { return fail(res, 400, e.message); } }
    else if (b.photo_remove) { q.setLandmarkPhoto.run(null, lid); rmPhoto(old.photo); }
    return json(res, 200, lmOut(q.landmark.get(lid)));
  }
  if ((r = m(/^\/api\/landmarks\/(\d+)$/)) && req.method === 'DELETE') {
    const old = q.landmark.get(Number(r[1])); if (!old) return fail(res, 404, 'ไม่พบแลนด์มาร์ก');
    q.delLandmark.run(old.id); rmPhoto(old.photo); return json(res, 200, { ok: true });
  }
  if ((r = m(/^\/api\/landmarks\/(\d+)\/photo$/)) && req.method === 'GET') {
    const l = q.landmark.get(Number(r[1])); if (!l || !l.photo) return fail(res, 404, 'ไม่มีรูป');
    const file = path.join(PHOTOS, l.photo); if (!file.startsWith(PHOTOS) || !fs.existsSync(file)) return fail(res, 404, 'ไม่มีรูป');
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'image/jpeg', 'Cache-Control': 'public, max-age=604800, immutable' });
    return fs.createReadStream(file).pipe(res);
  }

  if ((r = m(/^\/api\/events\/(\d+)\/present$/)) && req.method === 'GET') {
    const out = presentPayload(Number(r[1]), viewer, false); if (!out) return fail(res, 404, 'ไม่พบงาน');
    return json(res, 200, out);
  }
  // ---------- ส่งของถึงจุดวันงาน ----------
  if ((r = m(/^\/api\/events\/(\d+)\/deliveries$/)) && req.method === 'GET') {
    const id = Number(r[1]); const ev = q.event.get(id); if (!ev) return fail(res, 404, 'ไม่พบงาน');
    const teamOk = (t) => !viewer || !viewer.teams || viewer.teams.includes(t);
    const pts = q.points.all(id).filter((p) => teamOk(p.team));
    const rows = q.deliveries.all(id).filter((d) => pts.some((p) => p.id === d.point_id));
    return json(res, 200, { items: SUPPLY_ITEMS, event: { id: ev.id, name: ev.name, date: ev.date, status: ev.status }, points: pts.map((p) => ({ id: p.id, code: p.code, name: p.name, kind: p.kind, team: p.team, km_mark: p.km_mark, lng: p.lng, lat: p.lat, note: p.note })), deliveries: rows,
      summary: { total: rows.length, done: rows.filter((d) => d.delivered_at).length, points: new Set(rows.map((d) => d.point_id)).size, points_done: pts.filter((p) => { const ds = rows.filter((d) => d.point_id === p.id); return ds.length && ds.every((d) => d.delivered_at); }).length } });
  }
  // สร้าง/อัปเดตรายการจากสูตรคำนวณ (ไม่แตะรายการที่ติ๊กส่งแล้ว และรายการที่เพิ่มเอง)
  if ((r = m(/^\/api\/events\/(\d+)\/deliveries\/generate$/)) && req.method === 'POST') {
    const id = Number(r[1]); const ev = fullEvent(id); if (!ev) return fail(res, 404, 'ไม่พบงาน');
    const out = calc.compute(ev, Object.fromEntries(q.planParams.all(id).map((x) => [x.key, x.value])));
    const keep = []; let n = 0;
    db.exec('BEGIN'); try {
      for (const row of out.points) for (const k of Object.keys(SUPPLY_ITEMS)) { const v = row[k]; if (!(v > 0)) continue;
        const ex = db.prepare('SELECT id, delivered_at FROM deliveries WHERE event_id = ? AND point_id = ? AND item = ?').get(id, row.id, k);
        if (ex && ex.delivered_at) { keep.push(ex.id); continue; }
        q.upsertDelivery.run(id, row.id, k, v, 'calc'); keep.push(db.prepare('SELECT id FROM deliveries WHERE event_id = ? AND point_id = ? AND item = ?').get(id, row.id, k).id); n++; }
      q.pruneCalcDeliveries.run(id, JSON.stringify(keep)); db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    return json(res, 200, { ok: true, updated: n });
  }
  if ((r = m(/^\/api\/events\/(\d+)\/deliveries$/)) && req.method === 'POST') {   // เพิ่มรายการเอง
    const id = Number(r[1]); if (!q.event.get(id)) return fail(res, 404, 'ไม่พบงาน');
    const b = await readJson(req); const p = q.point.get(Number(b.point_id)); if (!p || p.event_id !== id) return fail(res, 400, 'ไม่พบจุด');
    const item = SUPPLY_ITEMS[b.item] ? b.item : 'other:' + String(b.item || '').replace(/^other:/, '').trim().slice(0, 40);
    if (item === 'other:') return fail(res, 400, 'ใส่ชื่อของ');
    const qty = Math.max(0, parseFloat(b.qty) || 0);
    db.prepare(`INSERT INTO deliveries (event_id, point_id, item, qty_plan, source) VALUES (?,?,?,?,'manual') ON CONFLICT(event_id, point_id, item) DO UPDATE SET qty_plan = excluded.qty_plan, source = 'manual'`).run(id, p.id, item, qty);
    return json(res, 200, { ok: true });
  }
  if ((r = m(/^\/api\/deliveries\/(\d+)$/)) && req.method === 'POST') {   // ติ๊กส่งถึง / ยกเลิก / จำนวนจริง
    const d = q.delivery.get(Number(r[1])); if (!d) return fail(res, 404, 'ไม่พบรายการ');
    if (viewer && viewer.event_id !== d.event_id) return fail(res, 403, 'ไม่มีสิทธิ์');
    const b = await readJson(req);
    const delivered = b.delivered === undefined ? !!d.delivered_at : !!b.delivered;
    const at = delivered ? (d.delivered_at || new Date().toISOString().slice(0, 19).replace('T', ' ')) : null;
    q.markDelivery.run(at, delivered ? String(b.by ?? d.delivered_by ?? '').trim().slice(0, 60) || null : null, b.qty_sent === undefined ? d.qty_sent : (b.qty_sent === '' || b.qty_sent == null ? null : parseFloat(b.qty_sent)), b.note === undefined ? d.note : (String(b.note).trim().slice(0, 200) || null), d.id);
    return json(res, 200, { ok: true, ...q.delivery.get(d.id) });
  }
  if ((r = m(/^\/api\/deliveries\/(\d+)$/)) && req.method === 'DELETE') { q.delDelivery.run(Number(r[1])); return json(res, 200, { ok: true }); }

  // ---------- ตัวคำนวณแผนของใช้ ----------
  if ((r = m(/^\/api\/events\/(\d+)\/plan$/))) {
    const id = Number(r[1]); const ev = fullEvent(id); if (!ev) return fail(res, 404, 'ไม่พบงาน');
    const saved = Object.fromEntries(q.planParams.all(id).map((x) => [x.key, x.value]));
    if (req.method === 'PUT') {
      const b = await readJson(req);
      if (b.reset) q.delParams.run(id);
      else for (const [k, v] of Object.entries(b.params || {})) { if (!(k in calc.DEFAULTS)) continue; if (v === '' || v == null) db.prepare('DELETE FROM plan_params WHERE event_id = ? AND key = ?').run(id, k); else if (Number.isFinite(Number(v))) q.setParam.run(id, k, Number(v)); }
      Object.assign(saved, Object.fromEntries(q.planParams.all(id).map((x) => [x.key, x.value])));
    }
    const out = calc.compute(ev, Object.fromEntries(q.planParams.all(id).map((x) => [x.key, x.value])));
    out.saved = Object.fromEntries(q.planParams.all(id).map((x) => [x.key, x.value]));
    return json(res, 200, out);
  }
  if ((r = m(/^\/api\/events\/(\d+)\/plan\/apply-need$/)) && req.method === 'POST') {
    const id = Number(r[1]); const ev = fullEvent(id); if (!ev) return fail(res, 404, 'ไม่พบงาน');
    const out = calc.compute(ev, Object.fromEntries(q.planParams.all(id).map((x) => [x.key, x.value])));
    let n = 0; for (const p of out.points) if (p.vol && p.vol !== p.need_count) { q.setNeed.run(p.vol, p.id); n++; }
    return json(res, 200, { ok: true, updated: n });
  }

  // ---------- ผู้จัด: คำขอของอาสาสมัคร ----------
  // รูปโปรไฟล์อาสา: ผู้ดูแลระบบ หรือบริษัท/ทีมที่อาสาคนนี้อยู่ในคลัง หรือเคยลงงาน
  if ((r = m(/^\/api\/users\/(\d+)\/avatar$/)) && req.method === 'GET') {
    const uid = Number(r[1]); const u = db.prepare('SELECT avatar FROM users WHERE id = ?').get(uid); if (!u || !u.avatar) return fail(res, 404, 'ไม่มีรูป');
    if (!canSeeUser(me, uid)) return fail(res, 404, 'ไม่มีรูป');
    return sendPhoto(res, u.avatar);
  }
  // QR รับเงิน: เฉพาะคนที่เห็นข้อมูลเงิน และอาสาอยู่ในคลัง/งานของบริษัท (ทีมอาสาทั้งระบบไม่เห็น)
  if ((r = m(/^\/api\/users\/(\d+)\/bank-qr$/)) && req.method === 'GET') {
    const uid = Number(r[1]); const u = db.prepare('SELECT bank_qr FROM users WHERE id = ?').get(uid);
    if (!u || !u.bank_qr || !me || !acc.seesMoney(me) || !canSeeUser(me, uid, true)) return fail(res, 404, 'ไม่มี QR');
    return sendPhoto(res, u.bank_qr);
  }
  if ((r = m(/^\/api\/events\/(\d+)\/applications$/)) && req.method === 'GET') {
    if (!q.event.get(Number(r[1]))) return fail(res, 404, 'ไม่พบงาน');
    return json(res, 200, vol.listApplications(Number(r[1])));
  }
  if ((r = m(/^\/api\/assignments\/(\d+)\/approve$/)) && req.method === 'POST') {
    const a = q.assignment.get(Number(r[1])); if (!a) return fail(res, 404, 'ไม่พบรายการ');
    const b = await readJson(req); const pt = q.point.get(Number(b.point_id));
    if (!pt || pt.event_id !== a.event_id) return fail(res, 400, 'เลือกจุดในงานนี้');
    vol.approve(a.id, pt.id); pool.ensure(a.event_id, a.user_id, true); return json(res, 200, { ok: true });
  }
  if ((r = m(/^\/api\/assignments\/(\d+)\/reject$/)) && req.method === 'POST') {
    const a = q.assignment.get(Number(r[1])); if (!a) return fail(res, 404, 'ไม่พบรายการ');
    const b = await readJson(req); vol.reject(a.id, b.reason); return json(res, 200, { ok: true });
  }

  if (url.pathname === '/api/events' && req.method === 'GET') { const all = q.events.all(); const o = Number(url.searchParams.get('org')) || null;
    return json(res, 200, me && me.role === 'super' ? (o ? all.filter((e) => e.org_id === o) : all) : all.filter((e) => me && e.org_id === me.org_id && (me.scope !== 'volunteer' || e.kind === 'volunteer'))); }

  if (url.pathname === '/api/events' && req.method === 'POST') {
    const b = await readJson(req);
    const name = String(b.name || '').trim();
    if (!name) return fail(res, 400, 'กรุณาใส่ชื่องาน');
    const og = acc.orgForNewEvent(me, b); if (og.error) return fail(res, 403, og.error);
    let slug = slugify(b.slug || name) || 'event';
    let base = slug, n = 2;
    while (q.eventBySlug.get(slug)) slug = `${base}-${n++}`;
    const ins = q.insEvent.run(slug, name, b.date || null, b.venue || null, b.organizer || null,
      b.checkin_open || null, b.checkin_close || null, parseInt(b.cancel_hours ?? 48, 10) || 48,
      parseInt(b.geo_radius_m ?? 150, 10) || 150, b.auto_approve ? 1 : 0, b.template || 'full',
      b.center_lng ?? null, b.center_lat ?? null, b.zoom ?? null);
    const id = Number(ins.lastInsertRowid);
    db.prepare('UPDATE events SET org_id = ?, kind = ? WHERE id = ?').run(og.org_id, og.kind || 'full', id);
    q.setVol.run(b.volunteer_open ? 1 : 0, b.volunteer_note || null, b.volunteer_pay || null, id);
    if (['meet_lng', 'meet_lat', 'meet_time', 'meet_note'].some((k) => b[k] !== undefined)) { const cur = q.event.get(id);
      const num = (v, o) => v === undefined ? o : v === null || v === '' ? null : Number(v);
      db.prepare('UPDATE events SET meet_lng=?, meet_lat=?, meet_time=?, meet_note=? WHERE id=?').run(num(b.meet_lng, cur.meet_lng), num(b.meet_lat, cur.meet_lat),
        b.meet_time !== undefined ? (String(b.meet_time || '').trim() || null) : cur.meet_time, b.meet_note !== undefined ? (String(b.meet_note || '').trim().slice(0, 300) || null) : cur.meet_note, id); }
    if (Array.isArray(b.distances)) saveDistances(id, b.distances);
    return json(res, 201, { ...fullEvent(id), quota_warning: og.warn || null });
  }

  if ((r = m(/^\/api\/events\/(\d+)$/))) {
    const id = Number(r[1]); const ev = q.event.get(id);
    if (!ev) return fail(res, 404, 'ไม่พบงาน');
    if (req.method === 'GET') return json(res, 200, fullEvent(id));
    if (req.method === 'PUT') {
      const b = await readJson(req);
      const name = String(b.name ?? ev.name).trim(); if (!name) return fail(res, 400, 'กรุณาใส่ชื่องาน');
      q.updEvent.run(name, b.date ?? ev.date, b.venue ?? ev.venue, b.organizer ?? ev.organizer,
        b.checkin_open ?? ev.checkin_open, b.checkin_close ?? ev.checkin_close,
        parseInt(b.cancel_hours ?? ev.cancel_hours, 10) || 48, parseInt(b.geo_radius_m ?? ev.geo_radius_m, 10) || 150,
        (b.auto_approve ?? ev.auto_approve) ? 1 : 0, b.template ?? ev.template, b.status ?? ev.status,
        b.center_lng ?? ev.center_lng, b.center_lat ?? ev.center_lat, b.zoom ?? ev.zoom, id);
      q.setVol.run((b.volunteer_open ?? ev.volunteer_open) ? 1 : 0, b.volunteer_note ?? ev.volunteer_note, b.volunteer_pay ?? ev.volunteer_pay, id);
      if (['meet_lng', 'meet_lat', 'meet_time', 'meet_note'].some((k) => b[k] !== undefined)) { const cur = q.event.get(id);
      const num = (v, o) => v === undefined ? o : v === null || v === '' ? null : Number(v);
      db.prepare('UPDATE events SET meet_lng=?, meet_lat=?, meet_time=?, meet_note=? WHERE id=?').run(num(b.meet_lng, cur.meet_lng), num(b.meet_lat, cur.meet_lat),
        b.meet_time !== undefined ? (String(b.meet_time || '').trim() || null) : cur.meet_time, b.meet_note !== undefined ? (String(b.meet_note || '').trim().slice(0, 300) || null) : cur.meet_note, id); }
      if (Array.isArray(b.distances)) saveDistances(id, b.distances);
      return json(res, 200, fullEvent(id));
    }
    if (req.method === 'DELETE') { q.delEvent.run(id); return json(res, 200, { ok: true }); }
  }

  // เส้นทางของระยะ: {vertices, coords, snapped}
  if ((r = m(/^\/api\/distances\/(\d+)\/route$/)) && req.method === 'PUT') {
    const d = q.dist.get(Number(r[1])); if (!d) return fail(res, 404, 'ไม่พบระยะ');
    const b = await readJson(req, 8e6);
    if (b.coords == null) { q.setRoute.run(null, null, d.id); return json(res, 200, { ok: true, route_km: null }); }
    if (!validCoords(b.coords) || (b.vertices && !validCoords(b.vertices))) return fail(res, 400, 'พิกัดไม่ถูกต้อง');
    const route = { vertices: b.vertices || b.coords, coords: b.coords, snapped: !!b.snapped };
    const km = Math.round(lineKm(b.coords) * 1000) / 1000;
    q.setRoute.run(JSON.stringify(route), km, d.id);
    return json(res, 200, { ok: true, route_km: km });
  }

  // จุดประจำการ
  // ---------- ผูกงานอาสา (ทีมอาสา) เข้ากับงานเต็ม (บริษัทผู้จัด) ----------
  // ฝั่งงานเต็ม: รหัสเชิญ + รายการทีมที่ผูก
  if ((r = m(/^\/api\/events\/(\d+)\/linked$/)) && req.method === 'GET') {
    const ev = q.event.get(Number(r[1])); if (!ev) return fail(res, 404, 'ไม่พบงาน');
    const teams = db.prepare(`SELECT e.id, e.name, e.date, o.name AS team_name,
        (SELECT COUNT(*) FROM points p WHERE p.event_id = e.id) AS n_pos, (SELECT COUNT(*) FROM points p WHERE p.event_id = e.id AND p.linked_point_id IS NOT NULL) AS n_mapped,
        (SELECT COUNT(*) FROM assignments a WHERE a.event_id = e.id AND a.status NOT IN ('cancelled','cancelled_late','organizer_cancelled')) AS n_people
      FROM events e LEFT JOIN orgs o ON o.id = e.org_id WHERE e.linked_event_id = ? ORDER BY e.id`).all(ev.id);
    return json(res, 200, { invite_code: ev.invite_code, teams });
  }
  if ((r = m(/^\/api\/events\/(\d+)\/invite$/)) && (req.method === 'POST' || req.method === 'DELETE')) {
    const ev = q.event.get(Number(r[1])); if (!ev) return fail(res, 404, 'ไม่พบงาน');
    if (ev.kind === 'volunteer') return fail(res, 400, 'รหัสเชิญออกจากงานเต็มของบริษัทผู้จัด');
    let code = null;
    if (req.method === 'POST') { const AB = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; do { code = Array.from(crypto.randomBytes(6), (x) => AB[x % AB.length]).join(''); } while (db.prepare('SELECT 1 FROM events WHERE invite_code = ?').get(code)); }
    db.prepare('UPDATE events SET invite_code = ? WHERE id = ?').run(code, ev.id);
    return json(res, 200, { invite_code: code });
  }
  // ฝั่งงานอาสา: ผูกด้วยรหัสเชิญ (หรือผู้ดูแลระบบระบุงานเอง) · ยกเลิกผูก · ดูจุดของงานหลักเพื่อจับคู่
  if ((r = m(/^\/api\/events\/(\d+)\/link$/)) && req.method === 'POST') {
    const ve = q.event.get(Number(r[1])); if (!ve || ve.kind !== 'volunteer') return fail(res, 400, 'ผูกได้เฉพาะงานอาสา');
    const b = await readJson(req); let target = null;
    if (b.event_id && me && me.role === 'super') target = q.event.get(Number(b.event_id));
    else if (b.code) target = db.prepare('SELECT * FROM events WHERE invite_code = ?').get(String(b.code).trim().toUpperCase());
    if (!target) return fail(res, 404, 'รหัสเชิญไม่ถูกต้อง หรือผู้จัดยกเลิกรหัสแล้ว (ขอรหัสใหม่จากผู้จัด)');
    if (target.kind === 'volunteer' || target.id === ve.id) return fail(res, 400, 'ผูกได้กับงานเต็มของบริษัทผู้จัดเท่านั้น');
    db.prepare('UPDATE events SET linked_event_id = ? WHERE id = ?').run(target.id, ve.id);
    db.prepare('UPDATE points SET linked_point_id = NULL WHERE event_id = ?').run(ve.id);
    return json(res, 200, { ok: true, event: { id: target.id, name: target.name, date: target.date } });
  }
  if ((r = m(/^\/api\/events\/(\d+)\/unlink$/)) && req.method === 'POST') {
    const ve = q.event.get(Number(r[1])); if (!ve || ve.kind !== 'volunteer') return fail(res, 400, 'ไม่ใช่งานอาสา');
    db.prepare('UPDATE events SET linked_event_id = NULL WHERE id = ?').run(ve.id); db.prepare('UPDATE points SET linked_point_id = NULL WHERE event_id = ?').run(ve.id);
    return json(res, 200, { ok: true });
  }
  if ((r = m(/^\/api\/events\/(\d+)\/link-target$/)) && req.method === 'GET') {
    const ve = q.event.get(Number(r[1])); if (!ve || ve.kind !== 'volunteer') return fail(res, 400, 'ไม่ใช่งานอาสา');
    if (!ve.linked_event_id) return json(res, 200, null);
    const t = q.event.get(ve.linked_event_id); if (!t) return json(res, 200, null);
    const org = t.org_id ? db.prepare('SELECT name FROM orgs WHERE id = ?').get(t.org_id) : null;
    const pts = db.prepare('SELECT id, code, name, kind, team, lng, lat, km_mark, need_count FROM points WHERE event_id = ? ORDER BY km_mark IS NULL, km_mark, sort, id').all(t.id);
    return json(res, 200, { id: t.id, name: t.name, date: t.date, venue: t.venue, org_name: org && org.name, points: pts });
  }

  if ((r = m(/^\/api\/events\/(\d+)\/points$/)) && req.method === 'POST') {
    const id = Number(r[1]); if (!q.event.get(id)) return fail(res, 404, 'ไม่พบงาน');
    const b = await readJson(req);
    const name = String(b.name || '').trim(); if (!name) return fail(res, 400, 'กรุณาใส่ชื่อจุด');
    const ins = q.insPoint.run(id, b.code || null, name, b.kind || 'traffic', b.team || 'police', b.lng ?? null, b.lat ?? null,
      b.km_mark ?? null, b.sector || null, parseInt(b.need_count ?? 1, 10) || 1, b.shift_start || null, b.shift_end || null,
      b.radius_m ?? null, b.note || null, parseInt(b.sort ?? 0, 10) || 0);
    q.setPointOpen.run(b.open_volunteer != null ? (b.open_volunteer ? 1 : 0) : ((b.team || 'police') === 'volunteer' ? 1 : 0), Number(ins.lastInsertRowid));
    return json(res, 201, q.point.get(Number(ins.lastInsertRowid)));
  }
  if ((r = m(/^\/api\/points\/(\d+)$/))) {
    const p = q.point.get(Number(r[1])); if (!p) return fail(res, 404, 'ไม่พบจุด');
    if (req.method === 'PUT') {
      const b = await readJson(req);
      if (b.linked_point_id !== undefined) {
        const ve = q.event.get(p.event_id); if (!ve || ve.kind !== 'volunteer' || !ve.linked_event_id) return fail(res, 400, 'ผูกงานอาสากับงานหลักก่อน');
        if (b.linked_point_id) { const tp = q.point.get(Number(b.linked_point_id)); if (!tp || tp.event_id !== ve.linked_event_id) return fail(res, 400, 'เลือกจุดในงานหลัก');
          db.prepare('UPDATE points SET linked_point_id = ?, lng = ?, lat = ? WHERE id = ?').run(tp.id, tp.lng, tp.lat, p.id); }
        else db.prepare('UPDATE points SET linked_point_id = NULL WHERE id = ?').run(p.id);
        if (Object.keys(b).length === 1) return json(res, 200, q.point.get(p.id));
      }
      q.updPoint.run(b.code ?? p.code, String(b.name ?? p.name).trim() || p.name, b.kind ?? p.kind, b.team ?? p.team,
        b.lng ?? p.lng, b.lat ?? p.lat, b.km_mark ?? p.km_mark, b.sector ?? p.sector, parseInt(b.need_count ?? p.need_count, 10) || 1,
        b.shift_start ?? p.shift_start, b.shift_end ?? p.shift_end, b.radius_m ?? p.radius_m, b.note ?? p.note, parseInt(b.sort ?? p.sort, 10) || 0, p.id);
      if (b.open_volunteer != null) q.setPointOpen.run(b.open_volunteer ? 1 : 0, p.id);
      return json(res, 200, q.point.get(p.id));
    }
    if (req.method === 'DELETE') { q.delPoint.run(p.id); return json(res, 200, { ok: true }); }
  }

  // ---------- เช็กอิน (มือถือเจ้าหน้าที่) ----------
  const pointPayload = (ev, p) => ({
    event: { id: ev.id, name: ev.name, date: ev.date, checkin_open: ev.checkin_open, checkin_close: ev.checkin_close, window: checkinWindow(ev), anytime: CHECKIN_ANYTIME || ev.status === 'draft', testing: ev.status === 'draft' },
    point: { id: p.id, code: p.code, name: p.name, kind: p.kind, team: p.team, lng: p.lng, lat: p.lat, radius_m: p.radius_m || ev.geo_radius_m, shift_start: p.shift_start, shift_end: p.shift_end, note: p.note, need_count: p.need_count },
    people: q.peopleAtPoint.all(ev.id, p.id),
    supply_lead_only: freeMode(ev.id),   // โหมดไม่เลือกจุด: แจ้งเหตุ/ของหมด ได้เฉพาะหัวหน้าจุด
    incident_lead_only: freeMode(ev.id),
    stock: STOCK_KINDS.has(p.kind) && !freeMode(ev.id) ? { items: STOCK_ITEMS, levels: STOCK_LEVELS, now: stockNow(ev.id, p.id)[p.id] || {} } : null,
  });
  if ((r = m(/^\/api\/events\/(\d+)\/checkin\/login$/)) && req.method === 'POST') {
    const ev = q.event.get(Number(r[1])); if (!ev) return fail(res, 404, 'ไม่พบงาน');
    const b = await readJson(req);
    const code = String(b.code || '').trim().toUpperCase();
    if (!code) return fail(res, 400, 'กรอกรหัสจุด');
    const p = q.pointByCode.get(ev.id, code);
    if (!p) return fail(res, 404, 'ไม่พบรหัสจุดนี้ในงาน ตรวจเลขอีกครั้ง');
    const token = makeToken({ k: 'point', e: ev.id, p: p.id, d: String(b.device || '').slice(0, 64) });
    return json(res, 200, { token, ...pointPayload(ev, p) });
  }
  if (url.pathname === '/api/checkin/status' && req.method === 'GET') {
    const t = readToken(req); if (!t || t.k !== 'point') return fail(res, 401, 'หมดเวลา กรุณาใส่รหัสจุดใหม่');
    const ev = q.event.get(t.e), p = q.point.get(t.p); if (!ev || !p) return fail(res, 404, 'จุดนี้ถูกลบแล้ว');
    return json(res, 200, pointPayload(ev, p));
  }
  if (url.pathname === '/api/checkin' && req.method === 'POST') {
    const t = readToken(req); if (!t || t.k !== 'point') return fail(res, 401, 'หมดเวลา กรุณาใส่รหัสจุดใหม่');
    const ev = q.event.get(t.e), p = q.point.get(t.p); if (!ev || !p) return fail(res, 404, 'จุดนี้ถูกลบแล้ว');
    const b = await readJson(req, 8e6);
    const a = q.assignment.get(Number(b.assignment_id));
    if (!a || a.event_id !== ev.id || a.point_id !== p.id) return fail(res, 400, 'เลือกชื่อของคุณที่จุดนี้ก่อน');
    if (!b.photo && !CHECKIN_ANYTIME) return fail(res, 400, 'ต้องถ่ายรูปตอนเช็กอิน');
    const win = checkinWindow(ev);
    // งานสถานะ "ร่าง" = โหมดทดสอบ เช็กอินได้ตลอด; เปิดงานแล้วจึงบังคับช่วงเวลา
    if (!win.open && !CHECKIN_ANYTIME && ev.status !== 'draft') return fail(res, 403, `เช็กอินได้เฉพาะ ${win.date} เวลา ${win.from}–${win.to} น.`);
    const device = String(b.device || '').slice(0, 64) || null;
    if (device) {
      const dv = q.deviceOf.get(a.id);
      if (dv && dv.device_id !== device) return fail(res, 409, 'ชื่อนี้ถูกผูกกับมือถือเครื่องอื่นแล้ว ติดต่อหัวหน้าทีมเพื่อปลดเครื่อง');
      if (!dv) q.insDevice.run(a.id, device);
    }
    const lat = Number(b.lat), lng = Number(b.lng), acc = Number(b.accuracy) || null;
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return fail(res, 400, 'ไม่ได้รับพิกัด GPS');
    if (p.lat == null) return fail(res, 400, 'จุดนี้ยังไม่ได้ปักบนแผนที่');
    const dist = Math.round(haversineM([lng, lat], [p.lng, p.lat]));
    const radius = p.radius_m || ev.geo_radius_m || 150;
    const within = dist <= radius ? 1 : 0;
    const result = within ? 'ok' : 'outside';
    const ins = q.insCheckin.run(a.id, p.id, lat, lng, acc, dist, within, result, device, null);
    const ckId = Number(ins.lastInsertRowid);
    let photo = null;
    if (b.photo) { photo = savePhoto(b.photo, ev.id, ckId); if (!photo) return fail(res, 400, 'รูปไม่ถูกต้อง'); q.setPhoto.run(photo, ckId); }
    q.setAssignStatus.run('checked_in', a.id);
    const row = q.checkin.get(ckId);
    return json(res, 200, { ok: true, id: ckId, result, distance_m: dist, radius_m: radius, accuracy_m: acc, at: row.at, photo_url: photo ? `/api/checkins/${ckId}/photo` : null, ...pointPayload(ev, p) });
  }
  // เช็กเอาต์ (เลิกงาน): ต้องเช็กอินแล้ว · GPS ถ้ามี · ออกก่อนเวลาเลิก (เกิน 10 นาที) ต้องใส่เหตุผล
  if (url.pathname === '/api/checkout' && req.method === 'POST') {
    const t = readToken(req); if (!t || t.k !== 'point') return fail(res, 401, 'หมดเวลา กรุณาใส่รหัสจุดใหม่');
    const ev = q.event.get(t.e), p = q.point.get(t.p); if (!ev || !p) return fail(res, 404, 'จุดนี้ถูกลบแล้ว');
    const b = await readJson(req);
    const a = q.assignment.get(Number(b.assignment_id));
    if (!a || a.event_id !== ev.id || a.point_id !== p.id) return fail(res, 400, 'เลือกชื่อของคุณที่จุดนี้ก่อน');
    const device = String(b.device || '').slice(0, 64) || null;
    if (device) { const dv = q.deviceOf.get(a.id); if (dv && dv.device_id !== device) return fail(res, 409, 'ชื่อนี้ผูกกับมือถือเครื่องอื่น ใช้เครื่องที่เช็กอิน หรือให้หัวหน้าเช็กเอาต์แทน'); }
    const ck = q.lastCheckin.get(a.id);
    if (!ck) return fail(res, 400, 'ยังไม่ได้เช็กอิน');
    if (ck.checkout_at) return fail(res, 400, 'เช็กเอาต์ไปแล้ว');
    const end = shiftEnd(ev, p, a), note = String(b.note || '').trim().slice(0, 300) || null;
    if (end && end.early && !note) return json(res, 409, { error: `ยังไม่ถึงเวลาเลิก (${end.hm} น.) ใส่เหตุผลที่ออกก่อนเวลา`, need_reason: true, end: end.hm });
    const lat = Number(b.lat), lng = Number(b.lng); let dist = null, result = 'nogps';
    if (Number.isFinite(lat) && Number.isFinite(lng) && p.lat != null) { dist = Math.round(haversineM([lng, lat], [p.lng, p.lat])); result = dist <= (p.radius_m || ev.geo_radius_m || 150) ? 'ok' : 'outside'; }
    q.setCheckout.run(Number.isFinite(lat) ? lat : null, Number.isFinite(lng) ? lng : null, dist, result, note, ck.id);
    q.setAssignStatus.run('done', a.id);
    const row = q.checkin.get(ck.id);
    return json(res, 200, { ok: true, at: row.checkout_at, checked_at: row.at, result, distance_m: dist, early: !!(end && end.early), ...pointPayload(ev, p) });
  }
  // แจ้งสต็อกหน้าจุด (คนประจำจุด/หัวหน้าจุด) → ศูนย์ควบคุม + หน้าส่งของ + Telegram เมื่อใกล้หมด/หมด
  if (url.pathname === '/api/checkin/stock' && req.method === 'POST') {
    const t = readToken(req); if (!t || t.k !== 'point') return fail(res, 401, 'หมดเวลา กรุณาใส่รหัสจุดใหม่');
    const ev = q.event.get(t.e), p = q.point.get(t.p); if (!ev || !p) return fail(res, 404, 'จุดนี้ถูกลบแล้ว');
    const b = await readJson(req);
    if (!STOCK_ITEMS[b.item] || !STOCK_LEVELS[b.level]) return fail(res, 400, 'เลือกของและระดับ');
    const a = b.assignment_id ? q.assignment.get(Number(b.assignment_id)) : null;
    const who = a && a.event_id === ev.id ? (q.user.get(a.user_id) || {}) : {};
    const prev = (stockNow(ev.id, p.id)[p.id] || {})[b.item];
    db.prepare('INSERT INTO stock_reports (event_id, point_id, item, level, by_name, source) VALUES (?,?,?,?,?,?)').run(ev.id, p.id, b.item, b.level, who.name || String(b.reporter || '').slice(0, 80) || null, 'point');
    if (b.level !== 'ok' && (!prev || prev.level !== b.level))
      telegram(`${b.level === 'out' ? '🔴' : '🟡'} ${STOCK_ITEMS[b.item]} ${STOCK_LEVELS[b.level]}
📍 ${p.code ? p.code + ' · ' : ''}${p.name}
👤 ${who.name || b.reporter || 'ไม่ระบุ'}${who.phone ? ' ' + who.phone : ''}${p.lat != null ? `
🧭 https://www.google.com/maps/dir/?api=1&destination=${p.lat},${p.lng}` : ''}
🚚 ${ENV.BASE_URL || 'http://localhost:3110'}/e/${ev.id}/supply`);
    return json(res, 200, { ok: true, now: stockNow(ev.id, p.id)[p.id] || {} });
  }
  // กดผิด: ยกเลิกการแจ้งล่าสุดของจุดนี้ได้ภายใน 5 นาที ถ้ารถยังไม่รับงาน
  if (url.pathname === '/api/checkin/stock/undo' && req.method === 'POST') {
    const t = readToken(req); if (!t || t.k !== 'point') return fail(res, 401, 'หมดเวลา กรุณาใส่รหัสจุดใหม่');
    const ev = q.event.get(t.e), p = q.point.get(t.p); if (!ev || !p) return fail(res, 404, 'จุดนี้ถูกลบแล้ว');
    const b = await readJson(req); if (!STOCK_ITEMS[b.item]) return fail(res, 400, 'เลือกของ');
    const last = db.prepare("SELECT * FROM stock_reports WHERE event_id = ? AND point_id = ? AND item = ? ORDER BY id DESC LIMIT 1").get(ev.id, p.id, b.item);
    if (!last || last.source !== 'point') return fail(res, 400, 'ไม่มีรายการให้ยกเลิก');
    if (last.ack_at) return fail(res, 409, 'รถส่งของรับงานแล้ว ยกเลิกไม่ได้ — กด "พอ" ถ้าของยังพอ');
    if (Date.now() - Date.parse(last.created_at.replace(' ', 'T') + 'Z') > 5 * 60e3) return fail(res, 409, 'เกิน 5 นาทีแล้ว — กดระดับที่ถูกต้องแทน');
    db.prepare('DELETE FROM stock_reports WHERE id = ?').run(last.id);
    if (last.level !== 'ok') telegram(`↩️ ยกเลิกแจ้ง (กดผิด): ${STOCK_ITEMS[b.item]} ${STOCK_LEVELS[last.level]}
📍 ${p.code ? p.code + ' · ' : ''}${p.name}`);
    return json(res, 200, { ok: true, now: stockNow(ev.id, p.id)[p.id] || {} });
  }
  if (url.pathname === '/api/checkin/incident' && req.method === 'POST') {
    const t = readToken(req); if (!t || t.k !== 'point') return fail(res, 401, 'หมดเวลา กรุณาใส่รหัสจุดใหม่');
    const ev = q.event.get(t.e), p = q.point.get(t.p); if (!ev || !p) return fail(res, 404, 'จุดนี้ถูกลบแล้ว');
    const b = await readJson(req, 8e6);
    const type = INCIDENT_TYPES[b.type] ? b.type : 'other';
    const a = b.assignment_id ? q.assignment.get(Number(b.assignment_id)) : null;
    if (freeMode(ev.id) && (!a || (a.role !== 'lead' && a.team !== 'medical'))) return fail(res, 403, 'แจ้งเหตุได้เฉพาะหัวหน้าจุด — เจอเหตุให้บอกหัวหน้าจุดของคุณ');   // โหมดไม่เลือกจุด: อาสาไม่แจ้งเอง หัวหน้าจุด (มีได้หลายคน) แจ้งแทน
    const lat = Number.isFinite(Number(b.lat)) ? Number(b.lat) : null, lng = Number.isFinite(Number(b.lng)) ? Number(b.lng) : null;
    const ins = q.insIncident.run(ev.id, type, String(b.note || '').slice(0, 500) || null, lat, lng, Number(b.accuracy) || null, p.id, a && a.event_id === ev.id ? a.id : null, String(b.reporter || '').slice(0, 80) || null);
    const id = Number(ins.lastInsertRowid);
    if (b.photo) { const ph = savePhoto(b.photo, ev.id, 'inc-' + id); if (ph) q.setIncidentPhoto.run(ph, id); }
    const who = a ? (q.user.get(a.user_id) || {}) : {};
    // นักวิ่งบาดเจ็บ → เปิดเคสในศูนย์แพทย์ + ส่งทีมแพทย์ใกล้สุด (ถ้างานนี้เปิดระบบแพทย์)
    let medCase = null; if (type === 'injury') { try { medCase = medic.fromStaff(ev.id, { point_id: p.id, lat, lng, note: b.note, reporter: who.name || b.reporter, phone: who.phone, incident_id: id, photo: (q.incident.get(id) || {}).photo }); } catch (e) { console.error('medic.fromStaff', e.message); } }
    telegram(`🚨 ${INCIDENT_TYPES[type]}\n📍 ${p.code ? p.code + ' · ' : ''}${p.name}\n${b.note ? '📝 ' + String(b.note).slice(0, 300) + '\n' : ''}👤 ${a && a.team === 'medical' ? '🚑 ทีมแพทย์ ' : ''}${who.name || b.reporter || 'ไม่ระบุ'}${who.phone ? ' ' + who.phone : ''}${lat != null ? `\n🗺 https://www.google.com/maps?q=${lat},${lng}` : ''}\n🖥 ${ENV.BASE_URL || 'http://localhost:3110'}/e/${ev.id}/control`);
    return json(res, 201, { ok: true, id, med_case: medCase });
  }
  // ---------- สต็อกหน้าจุด: ศูนย์ควบคุม / ทีมส่งของ ----------
  if ((r = m(/^\/api\/events\/(\d+)\/stock$/)) && req.method === 'GET') {
    const ev = q.event.get(Number(r[1])); if (!ev) return fail(res, 404, 'ไม่พบงาน');
    const now = stockNow(ev.id);
    const points = db.prepare('SELECT id, code, name, kind, km_mark, lng, lat FROM points WHERE event_id = ? ORDER BY sort, km_mark, id').all(ev.id).filter((p) => STOCK_KINDS.has(p.kind)).map((p) => ({ ...p, stock: now[p.id] || {} }));
    const alerts = []; for (const p of points) for (const [item, s] of Object.entries(p.stock)) if (s.level !== 'ok') alerts.push({ point_id: p.id, code: p.code, name: p.name, km_mark: p.km_mark, lat: p.lat, lng: p.lng, item, ...s });
    alerts.sort((x, y) => (x.level === 'out' ? 0 : 1) - (y.level === 'out' ? 0 : 1) || String(x.at).localeCompare(String(y.at)));
    return json(res, 200, { items: STOCK_ITEMS, levels: STOCK_LEVELS, points, alerts });
  }
  if ((r = m(/^\/api\/events\/(\d+)\/stock\/(\d+)\/(ack|refill)$/)) && req.method === 'POST') {
    const ev = q.event.get(Number(r[1])), p = q.point.get(Number(r[2])); if (!ev || !p || p.event_id !== ev.id) return fail(res, 404, 'ไม่พบจุด');
    const b = await readJson(req); if (!STOCK_ITEMS[b.item]) return fail(res, 400, 'เลือกของ');
    const by = String(b.by || '').trim().slice(0, 80) || (me ? me.name || me.username : viewer ? viewer.label : null);
    const cur = (stockNow(ev.id, p.id)[p.id] || {})[b.item];
    if (r[3] === 'ack') { if (!cur || cur.level === 'ok') return fail(res, 400, 'จุดนี้ไม่ได้ขอของ'); db.prepare("UPDATE stock_reports SET ack_at = datetime('now'), ack_by = ? WHERE id = ?").run(by, cur.id); }
    else db.prepare('INSERT INTO stock_reports (event_id, point_id, item, level, by_name, source) VALUES (?,?,?,?,?,?)').run(ev.id, p.id, b.item, 'ok', by, 'supply');
    return json(res, 200, { ok: true, now: stockNow(ev.id, p.id)[p.id] || {} });
  }
  if ((r = m(/^\/api\/incidents\/(\d+)\/photo$/)) && req.method === 'GET') {
    const c = q.incident.get(Number(r[1])); if (!c || !c.photo) return fail(res, 404, 'ไม่มีรูป');
    const file = path.join(PHOTOS, c.photo); if (!file.startsWith(PHOTOS) || !fs.existsSync(file)) return fail(res, 404, 'ไม่มีรูป');
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'image/jpeg', 'Cache-Control': 'private, max-age=86400' });
    return fs.createReadStream(file).pipe(res);
  }
  if ((r = m(/^\/api\/checkins\/(\d+)\/photo$/)) && req.method === 'GET') {
    const c = q.checkin.get(Number(r[1])); if (!c || !c.photo) return fail(res, 404, 'ไม่มีรูป');
    const file = path.join(PHOTOS, c.photo); if (!file.startsWith(PHOTOS) || !fs.existsSync(file)) return fail(res, 404, 'ไม่มีรูป');
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'image/jpeg', 'Cache-Control': 'private, max-age=86400' });
    return fs.createReadStream(file).pipe(res);
  }

  // ---------- ผู้ควบคุมวันงาน ----------
  if ((r = m(/^\/api\/events\/(\d+)\/status$/)) && req.method === 'GET') {
    const ev = q.event.get(Number(r[1])); if (!ev) return fail(res, 404, 'ไม่พบงาน');
    const teamOk = (t) => !viewer || !viewer.teams || viewer.teams.includes(t);   // ลิงก์ดูบางทีม → เห็นเฉพาะทีมนั้น
    // ?day=YYYY-MM-DD หรือช่วง YYYY-MM-DD~YYYY-MM-DD (เวลาไทย เช่น งานคืนเสาร์–เช้าอาทิตย์) = ย้อนดูว่าช่วงนั้นใครเช็กอินที่จุดไหน
    // ใช้เช็กอินล่าสุดในช่วง · นับ "มาแล้ว" แม้เช็กเอาต์ไปแล้ว (เวลาเช็กเอาต์ยังส่งไปแสดง)
    const dm = /^(\d{4}-\d{2}-\d{2})(?:~(\d{4}-\d{2}-\d{2}))?$/.exec(url.searchParams.get('day') || '');
    const day = dm ? { from: dm[1] <= (dm[2] || dm[1]) ? dm[1] : dm[2], to: dm[1] <= (dm[2] || dm[1]) ? (dm[2] || dm[1]) : dm[1] } : null;
    const rows = day ? q.eventStatusDay.all(day.from, day.to, ev.id) : q.eventStatus.all(ev.id);
    const people = rows.concat(linkedPeople(ev.id, day)).filter((x) => teamOk(x.team)).map((x) => ({ ...x, has_photo: !!x.has_photo, bound: !!x.bound,
      // ok = อยู่ในรัศมี หรือหัวหน้ายืนยันแล้ว หรือเช็กอินแทน; outside = รอยืนยัน
      state: !x.checked_at ? 'none' : (x.checkout_at && !day) ? 'out' : (x.result === 'ok' || x.result === 'manual' || x.confirmed_at) ? 'ok' : 'outside' }));
    const supply = Object.fromEntries(q.supplyByPoint.all(ev.id).map((s) => [s.point_id, { total: s.total, done: s.done }]));
    const free = freeMode(ev.id);
    const points = q.points.all(ev.id).filter((p) => teamOk(p.team)).map((p) => {
      const ps = people.filter((x) => x.point_id === p.id); p = { ...p, supply: supply[p.id] || null, need_count: free && (p.team === 'volunteer' || p.team === 'medical') ? 0 : p.need_count };
      const ok = ps.filter((x) => x.state === 'ok').length, outside = ps.filter((x) => x.state === 'outside').length, out = ps.filter((x) => x.state === 'out').length;
      // closed = ทุกคนที่จุดนี้เช็กเอาต์แล้ว (เลิกงาน/ปิดจุด)
      // โหมดเลือกจุดตอนเช็กอิน (need 0): พร้อม = มีคนเช็กอินแล้ว และคนที่ผูกจุดนี้ไว้ล่วงหน้า (นำเข้ารายชื่อ) มาครบ — เดิม 0 ≥ 0 ขึ้น "พร้อม" ทั้งที่ยังไม่มีใครมา
      const none = ps.filter((x) => x.state === 'none').length;
      const ready = p.need_count > 0 ? ok >= p.need_count : ok > 0 && none === 0;
      return { ...p, assigned: ps.length, ok, outside, out, state: ps.length === 0 ? 'empty' : out === ps.length ? 'closed' : ready ? 'ready' : ok + outside + out > 0 ? 'partial' : 'waiting' };
    });
    const openIncidents = q.incidents.all(ev.id).filter((i) => i.status !== 'closed').length;
    const summary = { incidents_open: openIncidents, people: people.length, ok: people.filter((x) => x.state === 'ok').length, outside: people.filter((x) => x.state === 'outside').length, out: people.filter((x) => x.state === 'out').length,
      unassigned: people.filter((x) => !x.point_id).length, points: points.length, ready: points.filter((p) => p.state === 'ready').length,
      empty: points.filter((p) => p.state === 'empty').length, server_time: new Date().toISOString(), window: checkinWindow(ev), testing: ev.status === 'draft',
      day: day ? (day.from === day.to ? day.from : day.from + '~' + day.to) : null, days: q.checkinDays.all(ev.id) };
    return json(res, 200, { venue: ev.venue, event: { id: ev.id, name: ev.name, kind: ev.kind, date: ev.date, venue: ev.venue, status: ev.status, checkin_open: ev.checkin_open, checkin_close: ev.checkin_close, geo_radius_m: ev.geo_radius_m, center_lng: ev.center_lng, center_lat: ev.center_lat, zoom: ev.zoom, schedule: ev.schedule, teams: teamsOf(ev) },
      summary, points, people, distances: q.dists.all(ev.id).map(parseDist) });
  }
  if ((r = m(/^\/api\/checkins\/(\d+)\/confirm$/)) && req.method === 'POST') {
    const c = q.checkin.get(Number(r[1])); if (!c) return fail(res, 404, 'ไม่พบรายการ');
    q.confirmCheckin.run(null, c.id); return json(res, 200, { ok: true });
  }
  if ((r = m(/^\/api\/assignments\/(\d+)\/manual-checkin$/)) && req.method === 'POST') {
    const a = q.assignment.get(Number(r[1])); if (!a) return fail(res, 404, 'ไม่พบรายการ');
    if (!a.point_id) return fail(res, 400, 'คนนี้ยังไม่มีจุด');
    const b = await readJson(req);
    q.insCheckin.run(a.id, a.point_id, null, null, null, null, 1, 'manual', null, b.by || null);
    q.setAssignStatus.run('checked_in', a.id);
    return json(res, 200, { ok: true });
  }
  if ((r = m(/^\/api\/assignments\/(\d+)\/manual-checkout$/)) && req.method === 'POST') {
    const a = q.assignment.get(Number(r[1])); if (!a) return fail(res, 404, 'ไม่พบรายการ');
    const ck = q.lastCheckin.get(a.id); if (!ck) return fail(res, 400, 'คนนี้ยังไม่ได้เช็กอิน');
    if (ck.checkout_at) return fail(res, 400, 'เช็กเอาต์ไปแล้ว');
    const b = await readJson(req);
    q.setCheckout.run(null, null, null, 'manual', String(b.note || '').trim().slice(0, 300) || null, ck.id); q.setAssignStatus.run('done', a.id);
    return json(res, 200, { ok: true });
  }
  if ((r = m(/^\/api\/assignments\/(\d+)\/undo-checkout$/)) && req.method === 'POST') {
    const a = q.assignment.get(Number(r[1])); if (!a) return fail(res, 404, 'ไม่พบรายการ');
    const ck = q.lastCheckin.get(a.id); if (!ck || !ck.checkout_at) return fail(res, 400, 'คนนี้ยังไม่ได้เช็กเอาต์');
    q.undoCheckout.run(ck.id); q.setAssignStatus.run('checked_in', a.id);
    return json(res, 200, { ok: true });
  }
  if ((r = m(/^\/api\/assignments\/(\d+)\/unbind$/)) && req.method === 'POST') {
    const a = q.assignment.get(Number(r[1])); if (!a) return fail(res, 404, 'ไม่พบรายการ');
    q.unbindDevices.run(a.id); return json(res, 200, { ok: true });
  }
  if ((r = m(/^\/api\/assignments\/(\d+)\/status$/)) && req.method === 'POST') {
    const a = q.assignment.get(Number(r[1])); if (!a) return fail(res, 404, 'ไม่พบรายการ');
    const b = await readJson(req);
    if (!['confirmed', 'no_show', 'cancelled', 'organizer_cancelled', 'done'].includes(b.status)) return fail(res, 400, 'สถานะไม่ถูกต้อง');
    q.setAssignStatus.run(b.status, a.id); return json(res, 200, { ok: true });
  }
  // ให้คะแนนหลังงาน 1–5 (null = ล้างคะแนน) + หมายเหตุสั้น
  if ((r = m(/^\/api\/assignments\/(\d+)\/score$/)) && req.method === 'POST') {
    const a = q.assignment.get(Number(r[1])); if (!a) return fail(res, 404, 'ไม่พบรายการ');
    const b = await readJson(req);
    const score = b.score == null || b.score === '' ? null : Math.min(5, Math.max(1, parseInt(b.score, 10) || 0)) || null;
    q.setScore.run(score, String(b.note ?? a.score_note ?? '').trim().slice(0, 200) || null, a.id);
    return json(res, 200, { ok: true, score });
  }

  // ---------- ค่าตอบแทนอาสา: ยอด/จ่ายแล้ว/สลิป (ฝ่ายการเงิน) ----------
  if ((r = m(/^\/api\/assignments\/(\d+)\/pay$/)) && req.method === 'POST') {
    const a = q.assignment.get(Number(r[1])); if (!a) return fail(res, 404, 'ไม่พบรายการ');
    const b = await readJson(req);
    // โต๊ะจ่ายเงินสด: กันจ่ายซ้ำเมื่อมีหลายคนจ่ายพร้อมกัน
    if (b.only_if_unpaid && a.paid_at) return fail(res, 409, `จ่ายไปแล้ว${a.pay_method === 'cash' ? ' (เงินสด)' : ' (โอน)'}${a.paid_by ? ' โดย ' + a.paid_by : ''}`);
    const amount = b.amount === undefined ? a.pay_amount : (b.amount === '' || b.amount == null ? null : Math.round(parseFloat(b.amount) * 100) / 100 || null);
    const paid = b.paid === undefined ? a.paid_at : (b.paid ? (a.paid_at || new Date().toISOString().slice(0, 19).replace('T', ' ')) : null);
    // วิธีจ่าย: transfer (โอน) | cash (เงินสด) · คนกดบันทึก = บัญชีที่เข้าระบบ
    const method = !paid ? null : ['transfer', 'cash'].includes(b.method) ? b.method : (a.pay_method || 'transfer');
    if (paid && method === 'cash' && !amount) return fail(res, 400, 'ใส่ยอดเงินก่อนบันทึกจ่ายเงินสด');
    const by = !paid ? null : (b.paid && (!a.paid_at || b.method) ? (me.name || me.username) : a.paid_by);
    q.setPay.run(amount, paid, b.note === undefined ? a.pay_note : (String(b.note).trim().slice(0, 200) || null), method, by, a.id);
    if (b.slip) { const rel = savePhoto(b.slip, a.event_id, 'pay-' + a.id); if (!rel) return fail(res, 400, 'รูปสลิปต้องเป็น jpeg/png/webp'); q.setPaySlip.run(rel, a.id); }
    else if (b.slip === null) q.setPaySlip.run(null, a.id);
    const row = q.assignment.get(a.id); return json(res, 200, { ok: true, pay_amount: row.pay_amount, paid_at: row.paid_at, pay_note: row.pay_note, pay_method: row.pay_method, paid_by: row.paid_by, has_slip: !!row.pay_slip });
  }
  if ((r = m(/^\/api\/assignments\/(\d+)\/slip$/)) && req.method === 'GET') {
    const a = q.assignment.get(Number(r[1])); if (!a || !a.pay_slip) return fail(res, 404, 'ไม่มีสลิป'); return sendPhoto(res, a.pay_slip);
  }
  // สรุปหลังจบงาน: คนมาทำงาน/ชั่วโมง/รายจุด/ไทม์ไลน์เช็กอิน/เหตุ/ขอของ/ส่งของ/จ่ายเงิน (หน้า /e/<id>/report)
  if ((r = m(/^\/api\/events\/(\d+)\/report$/)) && req.method === 'GET') {
    const id = Number(r[1]); const ev = q.event.get(id); if (!ev) return fail(res, 404, 'ไม่พบงาน');
    const T = (s) => s ? Date.parse(s.replace(' ', 'T') + 'Z') : null;
    const CANCEL = ['cancelled', 'cancelled_late', 'organizer_cancelled'];
    const teamName = Object.fromEntries(teamsOf(ev).map((t) => [t.id, t.name]));
    // ?team=<id> = สรุปเฉพาะฝ่าย (เช่น medical = ทีมแพทย์, volunteer = อาสา) · ไม่ใส่ = ทุกฝ่าย
    const staffAll = q.staff.all(id).filter((s) => !CANCEL.includes(s.status));
    const tf = url.searchParams.get('team') || ''; const teamOfA = new Map(staffAll.map((s) => [s.id, s.team]));
    const teamsIn = [...new Set(staffAll.map((s) => s.team))].map((t) => ({ id: t, name: teamName[t] || t, n: staffAll.filter((s) => s.team === t).length }));
    const staff = tf ? staffAll.filter((s) => s.team === tf) : staffAll; const inTeam = (aid) => !tf || teamOfA.get(aid) === tf;
    const cks = db.prepare(`SELECT c.id, c.assignment_id, c.point_id, c.at, c.checkout_at, c.result, c.within_radius, c.by_assignment_id, c.checkout_result, p.code, p.name AS pname, p.kind, p.sort, p.km_mark
      FROM checkins c JOIN assignments a ON a.id = c.assignment_id LEFT JOIN points p ON p.id = c.point_id WHERE a.event_id = ? ORDER BY c.at`).all(id).filter((c) => inTeam(c.assignment_id));
    const byA = new Map(); for (const c of cks) { if (!byA.has(c.assignment_id)) byA.set(c.assignment_id, []); byA.get(c.assignment_id).push(c); }
    const now = Date.now();
    const people = staff.filter((s) => !CANCEL.includes(s.status)).map((s) => {
      const list = byA.get(s.id) || []; let ms = 0, open = false;
      for (const c of list) { if (c.checkout_at) ms += Math.max(0, T(c.checkout_at) - T(c.at)); else open = true; }
      return { id: s.id, name: s.name, phone: s.phone, team: s.team, team_name: teamName[s.team] || s.team, role: s.role, crew_type: s.crew_type, unit: s.unit, status: s.status,
        came: list.length > 0 || ['checked_in', 'done'].includes(s.status), first: list[0] ? list[0].at : null, last_out: list.length ? list[list.length - 1].checkout_at : null,
        open, points: [...new Set(list.map((c) => c.code).filter(Boolean))], hours: Math.round(ms / 36e3) / 100, score: s.score,
        pay_amount: s.pay_amount, paid_at: s.paid_at, pay_method: s.pay_method };
    });
    // รายจุด: คนไม่ซ้ำที่เคยเช็กอิน, เช็กอินแรก, คน-ชั่วโมง, หัวหน้า
    const pts = new Map();
    for (const pt of q.points.all(id)) if (!tf || pt.team === tf) pts.set(pt.id, { id: pt.id, code: pt.code, name: pt.name, kind: pt.kind, team: pt.team, team_name: teamName[pt.team] || pt.team, km: pt.km_mark, sort: pt.sort, need: pt.need_count ?? null, people: new Set(), first: null, ms: 0, leads: [] });
    for (const c of cks) { const P = pts.get(c.point_id); if (!P) continue; P.people.add(c.assignment_id); if (!P.first || c.at < P.first) P.first = c.at; if (c.checkout_at) P.ms += Math.max(0, T(c.checkout_at) - T(c.at)); }
    for (const s of staff) if (s.role === 'lead' && !CANCEL.includes(s.status) && pts.get(s.point_id)) pts.get(s.point_id).leads.push(s.name);
    const points = [...pts.values()].map((P) => ({ ...P, people: P.people.size, hours: Math.round(P.ms / 36e3) / 100, ms: undefined }));
    // ไทม์ไลน์: เช็กอิน/เช็กเอาต์ ต่อ 30 นาที (เวลาไทย)
    // ช่องละ 30 นาทีแบบต่อเนื่อง (เติมช่องว่าง) ข้ามวันได้ เช่น คืนเสาร์–เช้าอาทิตย์ · จำกัด 96 ช่องล่าสุด
    const H = 1800e3, slotOf = (s) => Math.floor(T(s) / H);
    const cnt = new Map(); const bump = (k, f) => { if (!cnt.has(k)) cnt.set(k, { in: 0, out: 0 }); cnt.get(k)[f]++; };
    for (const c of cks) { bump(slotOf(c.at), 'in'); if (c.checkout_at) bump(slotOf(c.checkout_at), 'out'); }
    const timeline = [];
    if (cnt.size) { const ks = [...cnt.keys()]; const hi = Math.max(...ks), lo = Math.max(Math.min(...ks), hi - 95);
      for (let k = lo; k <= hi; k++) { const d = new Date(k * H + 7 * 3600e3); timeline.push({ d: d.toISOString().slice(0, 10), t: d.toISOString().slice(11, 16), ...(cnt.get(k) || { in: 0, out: 0 }) }); } }
    const incidents = q.incidents.all(id).filter((i) => !tf || teamOfA.get(i.assignment_id) === tf).map((i) => ({ id: i.id, reporter_team: teamName[teamOfA.get(i.assignment_id)] || null, type: i.type, type_name: INCIDENT_TYPES[i.type] || i.type, note: i.note, status: i.status, point_code: i.point_code, point_name: i.point_name,
      reporter: i.reporter_name || i.reporter, created_at: i.created_at, accepted_at: i.accepted_at, closed_at: i.closed_at, resolution: i.resolution, photo: !!i.photo,
      accept_min: i.accepted_at ? Math.round((T(i.accepted_at) - T(i.created_at)) / 6e4) : null }));
    const stock = db.prepare(`SELECT s.item, s.level, s.created_at, s.ack_at, s.by_name, p.code, p.name FROM stock_reports s JOIN points p ON p.id = s.point_id WHERE s.event_id = ? AND s.level != 'ok' ORDER BY s.id`).all(id);
    const deliv = q.deliveries.all(id);
    const money = acc.seesMoney(me);
    const pay = money ? (() => { const due = people.filter((x) => x.came && x.pay_amount > 0); const paid = due.filter((x) => x.paid_at);
      const sum = (a) => a.reduce((t, x) => t + (Number(x.pay_amount) || 0), 0);
      return { due: due.length, due_amount: sum(due), paid: paid.length, paid_amount: sum(paid), cash: sum(paid.filter((x) => x.pay_method === 'cash')), transfer: sum(paid.filter((x) => x.pay_method !== 'cash')),
        came_no_amount: people.filter((x) => x.came && !(x.pay_amount > 0) && (x.team === 'volunteer' || x.team === 'medical')).length }; })() : null;
    if (!money) for (const x of people) { delete x.pay_amount; delete x.paid_at; delete x.pay_method; }
    return json(res, 200, { event: { id: ev.id, name: ev.name, date: ev.date, venue: ev.venue, organizer: ev.organizer, status: ev.status, kind: ev.kind, free_mode: freeMode(ev.id) }, team: tf, teams: teamsIn,
      generated_at: new Date(now).toISOString(), people, points, timeline,
      checkin_quality: { total: cks.length, outside: cks.filter((c) => c.result === 'outside').length, by_lead: cks.filter((c) => c.by_assignment_id).length, manual: cks.filter((c) => c.result === 'manual').length },
      incidents, stock, deliveries: { total: deliv.length, done: deliv.filter((d) => d.delivered_at).length }, pay });
  }

  // CSV สำหรับโอนเงิน: อาสาที่มาทำงาน + บัญชี + ยอด + สถานะจ่าย
  if ((r = m(/^\/api\/events\/(\d+)\/payout\.csv$/)) && req.method === 'GET') {
    const id = Number(r[1]); const ev = q.event.get(id); if (!ev) return fail(res, 404, 'ไม่พบงาน');
    const cell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const rows = q.staff.all(id).filter((s) => (s.team === 'volunteer' || s.source === 'self' || s.source === 'walkup') && !['cancelled', 'cancelled_late', 'organizer_cancelled', 'no_show'].includes(s.status));
    const hhmm = (s) => s ? new Date(s.replace(' ', 'T') + 'Z').toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Bangkok' }) : '';
    const hrs = (s) => s.checked_at && s.checkout_at ? ((Date.parse(s.checkout_at.replace(' ', 'T') + 'Z') - Date.parse(s.checked_at.replace(' ', 'T') + 'Z')) / 3600e3).toFixed(1) : '';
    const lines = [['ชื่อ', 'เบอร์', 'ประเภท', 'กลุ่มอาสา', 'มหาวิทยาลัย', 'จุด', 'มาทำงาน', 'เข้า', 'ออก', 'ชั่วโมง', 'ธนาคาร', 'เลขบัญชี/พร้อมเพย์', 'ชื่อบัญชี', 'ยอด (บาท)', 'วิธีจ่าย', 'จ่ายแล้วเมื่อ', 'ผู้บันทึกจ่าย', 'หมายเหตุ'].map(cell).join(',')];
    for (const s of rows) lines.push([s.name, s.phone, s.crew_type === 'kys' ? 'กยส.' : s.crew_type === 'staff' ? 'Staff' : s.crew_type === 'medic' ? 'ทีมแพทย์' : '', s.crew_group, s.unit, [s.point_code, s.point_name].filter(Boolean).join(' '), s.checked_at || ['checked_in', 'done'].includes(s.status) ? 'มา' : '', hhmm(s.checked_at), hhmm(s.checkout_at), hrs(s), s.bank_name, s.bank_account, s.bank_holder || s.name, s.pay_amount, s.paid_at ? (s.pay_method === 'cash' ? 'เงินสด' : 'โอน') : '', s.paid_at ? hhmm(s.paid_at) + ' ' + s.paid_at.slice(0, 10) : '', s.paid_by, s.pay_note].map(cell).join(','));
    res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="payout-${id}.csv"` });
    return res.end('\ufeff' + lines.join('\r\n'));
  }

  // ---------- ทีมงานและการมอบหมาย ----------
  if ((r = m(/^\/api\/events\/(\d+)\/staff$/))) {
    const id = Number(r[1]); if (!q.event.get(id)) return fail(res, 404, 'ไม่พบงาน');
    // ข้อมูลการเงิน (บัญชี/ยอด/สลิป) เห็นเฉพาะเจ้าของบริษัทและผู้ดูแลระบบ
    if (req.method === 'GET') { const rows = q.staff.all(id); if (!acc.seesMoney(me)) for (const x of rows) { delete x.bank_name; delete x.bank_account; delete x.bank_holder; delete x.has_bank_qr; delete x.pay_amount; delete x.paid_at; delete x.pay_note; delete x.pay_method; delete x.paid_by; delete x.has_slip; } return json(res, 200, rows); }
    if (req.method === 'POST') {
      const b = await readJson(req);
      const name = String(b.name || '').trim(); if (!name) return fail(res, 400, 'กรุณาใส่ชื่อ');
      const phone = normPhone(b.phone);
      let u = b.user_id ? q.user.get(b.user_id) : (q.findUser.get(name, phone) || null);
      if (u) q.updUser.run(name, b.rank ?? u.rank, b.unit ?? u.unit, phone ?? u.phone, b.email ?? u.email, b.team || u.team, b.note ?? u.note, u.id);
      else u = q.user.get(Number(q.insUser.run(name, b.rank || null, b.unit || null, phone, b.email || null, b.team || 'police', null).lastInsertRowid));
      if (q.assignByUser.get(id, u.id)) return fail(res, 409, `${name} อยู่ในงานนี้แล้ว`);
      const ins = q.insAssign.run(id, u.id, b.point_id || null, b.team || u.team || 'police', b.role === 'lead' ? 'lead' : 'staff', 'confirmed', b.shift_start || null, b.shift_end || null, b.note || null);
      return json(res, 201, q.staff.all(id).find((s) => s.id === Number(ins.lastInsertRowid)));
    }
  }
  if ((r = m(/^\/api\/events\/(\d+)\/staff\/from-pool$/)) && req.method === 'POST') {
    const id = Number(r[1]); const ev = q.event.get(id); if (!ev) return fail(res, 404, 'ไม่พบงาน');
    const b = await readJson(req); const pt = b.point_id ? q.point.get(Number(b.point_id)) : null;
    if (b.point_id && (!pt || pt.event_id !== id)) return fail(res, 400, 'เลือกจุดในงานนี้');
    let added = 0, skipped = 0;
    db.exec('BEGIN');
    try {
      for (const uid of (Array.isArray(b.user_ids) ? b.user_ids : []).slice(0, 300).map(Number)) {
        if (pool.statusIn(ev.org_id, uid) !== 'approved') { skipped++; continue; }
        const ex = db.prepare('SELECT id, status FROM assignments WHERE event_id = ? AND user_id = ?').get(id, uid);
        if (ex && !['cancelled', 'cancelled_late', 'organizer_cancelled'].includes(ex.status)) { skipped++; continue; }
        if (ex) db.prepare("UPDATE assignments SET point_id = ?, team = 'volunteer', status = 'confirmed', source = 'pool', cancelled_at = NULL, cancel_reason = NULL WHERE id = ?").run(pt ? pt.id : null, ex.id);
        else q.insAssign.run(id, uid, pt ? pt.id : null, 'volunteer', 'staff', 'confirmed', null, null, null);
        added++;
      }
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    return json(res, 200, { added, skipped });
  }
  if ((r = m(/^\/api\/events\/(\d+)\/staff\.csv$/)) && req.method === 'GET') {
    const id = Number(r[1]); const ev = q.event.get(id); if (!ev) return fail(res, 404, 'ไม่พบงาน');
    const TEAM_TH = Object.fromEntries(teamsOf(ev).map((t) => [t.id, t.name]));
    const cell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const lines = [['ชื่อ', 'ยศ', 'หน่วย', 'เบอร์', 'ทีม', 'บทบาท', 'รหัสจุด', 'จุดประจำการ', 'สถานะ', 'หมายเหตุ'].map(cell).join(',')];
    for (const s of q.staff.all(id)) lines.push([s.name, s.rank, s.unit, s.phone, TEAM_TH[s.team] || s.team, s.role === 'lead' ? 'หัวหน้า' : '', s.point_code, s.point_name, s.status, s.note].map(cell).join(','));
    res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent('ทีมงาน-' + ev.slug + '.csv')}` });
    return res.end('﻿' + lines.join('\r\n'));
  }
  if ((r = m(/^\/api\/events\/(\d+)\/staff\/import$/)) && req.method === 'POST') {
    const id = Number(r[1]); const ev = q.event.get(id); if (!ev) return fail(res, 404, 'ไม่พบงาน');
    const chunks = []; let size = 0;
    for await (const c of req) { size += c.length; if (size > 15e6) return fail(res, 413, 'ไฟล์ใหญ่เกิน 15 MB'); chunks.push(c); }
    const buf = Buffer.concat(chunks);
    const fname = decodeURIComponent(req.headers['x-filename'] || 'file');
    let sheets;
    if (/\.xlsx$/i.test(fname) || (buf[0] === 0x50 && buf[1] === 0x4b)) {
      try { sheets = parseXlsx(buf); } catch (e) { return fail(res, 400, 'อ่านไฟล์ Excel ไม่สำเร็จ: ' + e.message); }
    } else sheets = [{ name: 'CSV', rows: parseCSV(buf.toString('utf8').replace(/^﻿/, '')) }];
    const team = teamIds(ev).includes(url.searchParams.get('team')) ? url.searchParams.get('team') : teamIds(ev)[0];
    db.exec('BEGIN');
    let report;
    try { report = importStaff(id, sheets, team); db.exec('COMMIT'); } catch (e) { db.exec('ROLLBACK'); throw e; }
    return json(res, 200, report);
  }
  if ((r = m(/^\/api\/assignments\/(\d+)$/))) {
    const a = q.assignment.get(Number(r[1])); if (!a) return fail(res, 404, 'ไม่พบรายการ');
    if (req.method === 'PUT') {
      const b = await readJson(req);
      if (b.point_id && !(q.point.get(b.point_id)?.event_id === a.event_id)) return fail(res, 400, 'จุดไม่อยู่ในงานนี้');
      if (b.role !== undefined && !['lead', 'staff'].includes(b.role)) return fail(res, 400, 'บทบาทไม่ถูกต้อง');
      q.updAssign.run(b.point_id === undefined ? a.point_id : (b.point_id || null), b.team ?? a.team, b.role ?? a.role, b.status ?? a.status,
        b.shift_start ?? a.shift_start, b.shift_end ?? a.shift_end, b.note ?? a.note, a.id);
      if (b.name !== undefined || b.phone !== undefined || b.rank !== undefined || b.unit !== undefined) {
        const u = q.user.get(a.user_id);
        q.updUser.run(String(b.name ?? u.name).trim() || u.name, b.rank ?? u.rank, b.unit ?? u.unit, b.phone !== undefined ? normPhone(b.phone) : u.phone, u.email, b.team ?? u.team, u.note, u.id);
      }
      return json(res, 200, q.staff.all(a.event_id).find((s) => s.id === a.id));
    }
    if (req.method === 'DELETE') { q.delAssign.run(a.id); return json(res, 200, { ok: true }); }
  }

  return fail(res, 404, 'not found');
}

function rmPhoto(rel) { if (!rel) return; const f = path.join(PHOTOS, rel); if (f.startsWith(PHOTOS)) fs.unlink(f, () => {}); }
const lmOut = (l) => ({ id: l.id, name: l.name, subtitle: l.subtitle, detail: l.detail, icon: l.icon, color: l.color, lng: l.lng, lat: l.lat,
  photo: l.photo ? `/api/landmarks/${l.id}/photo?v=${encodeURIComponent(l.photo.split('/').pop())}` : null, credit: l.credit, credit_url: l.credit_url, hold: l.hold, play: !!l.play, sort: l.sort });
function lmClean(b, old) {
  const g = (k) => (b[k] !== undefined ? b[k] : old[k]);
  const name = String(g('name') || '').trim().slice(0, 80); if (!name) return 'ใส่ชื่อแลนด์มาร์ก';
  const lng = Number(g('lng')), lat = Number(g('lat')); if (!isFinite(lng) || !isFinite(lat) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return 'พิกัดไม่ถูกต้อง';
  const s = (k, n) => { const v = String(g(k) ?? '').trim().slice(0, n); return v || null; };
  const url = s('credit_url', 300);
  return { name, lng: +lng.toFixed(6), lat: +lat.toFixed(6), subtitle: s('subtitle', 120), detail: s('detail', 2000), icon: String(g('icon') || '📍').trim().slice(0, 8) || '📍',
    color: /^#[0-9a-f]{6}$/i.test(String(g('color') || '')) ? String(g('color')).toLowerCase() : '#7c3aed', credit: s('credit', 160), credit_url: url && /^https?:\/\//.test(url) ? url : null,
    hold: Math.max(2, Math.min(60, parseInt(g('hold'), 10) || 6)), play: g('play') === false || g('play') === 0 ? 0 : 1, sort: parseInt(g('sort'), 10) || 0 };
}
// บัญชีผู้จัดดูข้อมูลอาสาคนนี้ได้ไหม: ผู้ดูแลระบบ · อยู่ในคลังของบริษัท/ทีม · เคยลงงานของบริษัท (หรืองานอาสาที่ผูกเข้างานบริษัท)
// ทีมอาสาเห็นรูปโปรไฟล์อาสาทั้งระบบได้ (ใช้ชวนร่วมงาน) ยกเว้นข้อมูลเงิน (strict)
function canSeeUser(me, uid, strict) {
  if (!me) return false; if (me.role === 'super') return true;
  if (!strict && db.prepare("SELECT 1 FROM orgs WHERE id = ? AND type = 'volunteer'").get(me.org_id)) return true;
  return !!(db.prepare('SELECT 1 FROM org_volunteers WHERE org_id = ? AND user_id = ?').get(me.org_id, uid)
    || db.prepare('SELECT 1 FROM assignments a JOIN events e ON e.id = a.event_id WHERE a.user_id = ? AND (e.org_id = ? OR e.linked_event_id IN (SELECT id FROM events WHERE org_id = ?)) LIMIT 1').get(uid, me.org_id, me.org_id));
}
// อาสาจากทีมอาสาที่ผูกเข้างานนี้: แถวรูปแบบเดียวกับ eventStatus แต่ point_id = จุดในงานหลัก + ext (ดูอย่างเดียว)
function linkedPeople(eventId, day) {
  const out = [];
  for (const ve of db.prepare("SELECT e.id, o.name AS team_name FROM events e LEFT JOIN orgs o ON o.id = e.org_id WHERE e.linked_event_id = ? AND e.kind = 'volunteer'").all(eventId)) {
    const map = Object.fromEntries(db.prepare('SELECT id, linked_point_id FROM points WHERE event_id = ? AND linked_point_id IS NOT NULL').all(ve.id).map((p) => [p.id, p.linked_point_id]));
    for (const row of (day ? q.eventStatusDay.all(day.from, day.to, ve.id) : q.eventStatus.all(ve.id))) if (map[row.point_id]) out.push({ ...row, point_id: map[row.point_id], ext: true, ext_team: ve.team_name || 'ทีมอาสา', ext_event_id: ve.id });
  }
  return out;
}
// ข้อมูลหน้านำเสนอ · viewer = ลิงก์ดู (กรองฝ่าย) · isPublic = หน้าสาธารณะ: ตัดชื่อ/เบอร์ทีมงาน เหลือแค่จุดบริการนักวิ่ง
const PUBLIC_KINDS = ['water', 'medical', 'food', 'baggage', 'finish', 'cheer'];
function presentPayload(id, viewer, isPublic) {
  const ev = fullEvent(id); if (!ev) return null;
  const teamOk = (t) => !viewer || !viewer.teams || viewer.teams.includes(t);
  const plan = calc.compute(ev, Object.fromEntries(q.planParams.all(id).map((x) => [x.key, x.value])));
  const supplyOf = Object.fromEntries(plan.points.map((p) => [p.id, p]));
  const people = q.eventStatus.all(id).concat(linkedPeople(id)).filter((x) => teamOk(x.team) && !['cancelled', 'cancelled_late', 'organizer_cancelled', 'no_show'].includes(x.status));
  const points = ev.points.filter((p) => teamOk(p.team) && (!isPublic || PUBLIC_KINDS.includes(p.kind))).map((p) => {
    const ps = people.filter((x) => x.point_id === p.id);
    return { ...p, supply: supplyOf[p.id] || null, people: isPublic ? [] : ps.map((x) => ({ name: x.name, rank: x.rank, role: x.role, phone: x.phone })), people_count: ps.length };
  });
  const routes = ev.distances.map((d) => ({ id: d.id, name: d.name, km: d.km, runners: d.runners, start_time: d.start_time, color: d.color, route: d.route, guide: d.route && d.route.coords ? turns.analyze(d.route.coords) : null }));
  return { public: !!isPublic, event: { teams: teamsOf(ev), id: ev.id, name: ev.name, date: ev.date, venue: ev.venue, organizer: ev.organizer, checkin_open: ev.checkin_open, checkin_close: ev.checkin_close, center_lng: ev.center_lng, center_lat: ev.center_lat, zoom: ev.zoom, schedule: isPublic ? null : ev.schedule },
    distances: routes, points, landmarks: q.landmarks.all(id).map(lmOut), totals: isPublic ? null : plan.totals, params: isPublic ? null : plan.params, people_total: isPublic ? null : people.length };
}

// ---------- static ----------
function serveStatic(req, res, url) {
  let p = decodeURIComponent(url.pathname);
  if (p === '/') p = '/index.html';
  if (p === '/login') p = '/login.html';
  if (p === '/manual') p = '/manual.html';   // คู่มือ (สาธารณะ)
  if (p === '/v' || p.startsWith('/v/')) p = '/vol.html';   // หน้าอาสาสมัคร (สาธารณะ ตรวจสิทธิ์ใน API)
  if (p === '/sso/runkup') return rk.sso(req, res, url);
  if (p.startsWith('/ems/')) return medic.page(req, res, url);
  if (/^\/j\/\d+\/?$/.test(p)) p = '/crew.html';            // ลงทะเบียนหน้างาน (สาธารณะ)
  if (/^\/crew\/\d+\/?$/.test(p)) p = '/crewadmin.html';     // ผู้จัดตั้งค่า (ตรวจสิทธิ์ใน API)   // เข้าระบบจาก RunKup (token อายุสั้น)
  // /s/<token> = เปิดลิงก์ดูอย่างเดียว → ตั้ง cookie 90 วัน แล้วพาไปหน้าแรกที่ลิงก์อนุญาต
  let r;
  if ((r = p.match(/^\/s\/([A-Za-z0-9_-]{8,})$/))) {
    const l = parseLink(q.linkByToken.get(r[1]));
    if (!l || l.revoked_at) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('ลิงก์นี้ถูกยกเลิกแล้ว หรือไม่ถูกต้อง — ขอลิงก์ใหม่จากผู้จัด'); }
    q.touchLink.run(l.id);
    const token = makeToken({ k: 'view', l: l.id }, 90);
    res.writeHead(302, { Location: `/e/${l.event_id}/${l.pages[0]}`, 'Set-Cookie': `ro_view=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${90 * 86400}${req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : ''}` });
    return res.end();
  }
  const acct = PUBLIC_PAGE(p) ? null : adminOf(req);
  if (!PUBLIC_PAGE(p) && !acct) {
    const v = viewerOf(req);
    if (!(v && VIEWER_PAGE(p, v))) { res.writeHead(302, { Location: '/login?next=' + encodeURIComponent(url.pathname) }); return res.end(); }
  }
  if (acct) {   // งานของบริษัทอื่น → ไม่พบ · หน้าผู้ดูแลเฉพาะ super
    const em = p.match(/^\/e\/(\d+)/); if (em && !acc.canSeeEvent(acct, Number(em[1]))) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('ไม่พบงาน'); }
    if ((p === '/admin' || p === '/admin.html') && acct.role !== 'super') { res.writeHead(302, { Location: '/' }); return res.end(); }
  }
  if (p === '/admin') p = '/admin.html';
  if (p === '/account') p = '/account.html';
  if (p === '/volunteers') p = '/volunteers.html';   // คลังอาสาของบริษัท
  if (/^\/e\/\d+\/team$/.test(p)) p = '/team.html';
  else if (/^\/e\/\d+\/control$/.test(p)) p = '/control.html';
  else if (/^\/e\/\d+\/present$/.test(p) || /^\/p\/[A-Za-z0-9_-]{8,}$/.test(p)) p = '/present.html';   // /p/<token> = นำเสนอแบบสาธารณะ (ฝังเว็บได้)
  else if (/^\/e\/\d+\/plan$/.test(p)) p = '/plan.html';
  else if (/^\/e\/\d+\/print$/.test(p)) p = '/print.html';   // ผังจุดประจำการ A3
  else if (/^\/e\/\d+\/report$/.test(p)) p = '/report.html';   // สรุปหลังจบงาน (พิมพ์ได้)
  else if (/^\/e\/\d+\/pay$/.test(p)) p = '/pay.html';         // จ่ายค่าตอบแทนเงินสดหน้างาน (มือถือ · สิทธิ์ข้อมูลเงิน)
  else if (/^\/e\/\d+\/supply$/.test(p)) p = '/supply.html';   // ติ๊กส่งของถึงจุด (มือถือ)
  else if (/^\/e\/\d+\/packlist$/.test(p)) p = '/packlist.html';   // ใบจัดของ/ใบน้ำแข็ง (พิมพ์)
  else if (/^\/c\/\d+$/.test(p)) p = '/checkin.html';   // หน้ามือถือเจ้าหน้าที่
  else if (p === '/new' && url.searchParams.get('kind') === 'volunteer') p = '/vevent.html';   // สร้างงานอาสา
  else if (/^\/e\/\d+$/.test(p) && (q.event.get(Number(p.slice(3))) || {}).kind === 'volunteer') p = '/vevent.html';   // งานอาสา: หน้าแบบเบา
  else if (p === '/new' || p.startsWith('/e/')) p = '/event.html';   // /new และ /e/<id> ใช้หน้าเดียวกัน
  const file = path.normalize(path.join(PUBLIC, p));
  if (!file.startsWith(PUBLIC)) { res.writeHead(403); return res.end(); }
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('ไม่พบหน้านี้'); }
    const ext = path.extname(file).toLowerCase();
    const range = req.headers.range && (ext === '.mp4' || ext === '.webm') ? String(req.headers.range).match(/^bytes=(\d*)-(\d*)$/) : null;
    if (range) {   // วิดีโอ: ตอบเป็นช่วง ให้เบราว์เซอร์เลื่อนดูได้
      const start = range[1] ? parseInt(range[1], 10) : 0, end = range[2] ? Math.min(parseInt(range[2], 10), st.size - 1) : st.size - 1;
      if (start >= st.size) { res.writeHead(416, { 'Content-Range': `bytes */${st.size}` }); return res.end(); }
      res.writeHead(206, { 'Content-Type': MIME[ext], 'Content-Range': `bytes ${start}-${end}/${st.size}`, 'Accept-Ranges': 'bytes', 'Content-Length': end - start + 1, 'Cache-Control': 'public, max-age=86400' });
      return fs.createReadStream(file, { start, end }).pipe(res);
    }
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Accept-Ranges': 'bytes', 'Content-Length': st.size, 'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=3600' });
    fs.createReadStream(file).pipe(res);
  });
}

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    if (url.pathname.startsWith('/api/')) return await api(req, res, url);
    return serveStatic(req, res, url);
  } catch (e) {
    console.error(e);
    return fail(res, e instanceof SyntaxError ? 400 : 500, e.message);
  }
}).listen(PORT, '127.0.0.1', () => console.log(`RunOps listening on http://127.0.0.1:${PORT}`));
