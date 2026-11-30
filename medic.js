'use strict';
// ระบบแพทย์ฉุกเฉิน (ย้ายจาก EMS Run a separate app มาอยู่ใน RunOps) — ใช้งาน เส้นทาง (distances) และจุด (points) ของ RunOps
// หน้าเว็บ /ems/... · API /api/ems/... · ตาราง med_* (ตั้งค่าแพทย์ต่องาน, ทีมแพทย์, นักวิ่ง, เคส, บันทึกเคส, ตำแหน่งทีม)
// ติดตั้งจาก server.js: const medic = require('./medic')(ctx); medic.api(req,res,url) / medic.page(req,res,url) / medic.fromStaff(...)
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const db = require('./db');
const geo = require('./medgeo');
const { parseXlsx } = require('./xlsx');

db.exec(`CREATE TABLE IF NOT EXISTS med_events (
  event_id INTEGER PRIMARY KEY REFERENCES events(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'draft',          -- draft (ทดสอบ รับแจ้งได้ตลอด) | live | done
  open_time TEXT, close_time TEXT,               -- HH:MM รับแจ้งเหตุ (ว่าง = ใช้เวลาเช็กอินของงาน)
  medic_code TEXT NOT NULL DEFAULT '',
  hotline TEXT, hospital TEXT, hospital_phone TEXT,
  accept_timeout_s INTEGER NOT NULL DEFAULT 60,
  public_note TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
)`);
db.exec(`CREATE TABLE IF NOT EXISTS med_teams (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  code TEXT NOT NULL, name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'foot',             -- foot | moto | ambulance | bike
  phone TEXT, members TEXT,
  base_point_id INTEGER REFERENCES points(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'available',      -- available | dispatched | onscene | transport | offduty
  lng REAL, lat REAL, pos_at TEXT,
  active INTEGER NOT NULL DEFAULT 1, sort INTEGER NOT NULL DEFAULT 0,
  UNIQUE(event_id, code)
)`);
db.exec(`CREATE TABLE IF NOT EXISTS med_team_positions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  team_id INTEGER NOT NULL REFERENCES med_teams(id) ON DELETE CASCADE,
  at TEXT NOT NULL DEFAULT (datetime('now')), lng REAL NOT NULL, lat REAL NOT NULL, accuracy_m REAL
)`);
db.exec('CREATE INDEX IF NOT EXISTS idx_medtp_team ON med_team_positions(team_id, id)');
db.exec(`CREATE TABLE IF NOT EXISTS med_runners (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  bib TEXT NOT NULL, name TEXT, phone TEXT, age INTEGER, gender TEXT, blood TEXT, conditions TEXT,
  emergency_name TEXT, emergency_phone TEXT, distance TEXT, note TEXT,
  UNIQUE(event_id, bib)
)`);
db.exec(`CREATE TABLE IF NOT EXISTS med_cases (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  bib TEXT, runner_id INTEGER REFERENCES med_runners(id) ON DELETE SET NULL,
  for_other INTEGER NOT NULL DEFAULT 0, reporter_phone TEXT, reporter_name TEXT,
  severity INTEGER NOT NULL DEFAULT 2, symptoms_json TEXT NOT NULL DEFAULT '[]', note TEXT,
  lat REAL, lng REAL, accuracy_m REAL, loc_source TEXT,
  km_mark REAL, route_id INTEGER, nearest_point_id INTEGER,
  photo TEXT,
  status TEXT NOT NULL DEFAULT 'new',
  team_id INTEGER REFERENCES med_teams(id) ON DELETE SET NULL,
  source TEXT,                                   -- qr | medic | dashboard | staff
  access_key TEXT, device_id TEXT,
  outcome TEXT, hospital TEXT, treatment TEXT, closed_by TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  assigned_at TEXT, accepted_at TEXT, onscene_at TEXT, transport_at TEXT, closed_at TEXT,
  staff_incident_id INTEGER                      -- เหตุ "บาดเจ็บ" ที่สตาฟแจ้งจากหน้าเช็กอิน
)`);
db.exec('CREATE INDEX IF NOT EXISTS idx_medcase_event ON med_cases(event_id, status)');
db.exec(`CREATE TABLE IF NOT EXISTS med_case_updates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  incident_id INTEGER NOT NULL REFERENCES med_cases(id) ON DELETE CASCADE,
  at TEXT NOT NULL DEFAULT (datetime('now')), by TEXT NOT NULL, kind TEXT NOT NULL, status TEXT, text TEXT
)`);
db.exec('CREATE INDEX IF NOT EXISTS idx_medupd ON med_case_updates(incident_id, id)');
db.exec(`CREATE TABLE IF NOT EXISTS med_devices (id INTEGER PRIMARY KEY AUTOINCREMENT, device_id TEXT NOT NULL, event_id INTEGER NOT NULL, at TEXT NOT NULL DEFAULT (datetime('now')))`);

module.exports = (ctx) => {
  const { json, fail, readJson, makeToken, verifyToken, acc, telegram, ENV, ROOT } = ctx;
  const PUB = path.join(ROOT, 'public', 'ems');
  const PHOTOS = path.join(ROOT, 'data', 'photos', 'ems');
  const BASE_URL = ENV.BASE_URL || 'http://localhost:3110';
  const REPORT_ANYTIME = ENV.REPORT_ANYTIME === '1';
  const AUTO_CLOSE_HOURS = 12;

  const SEVERITY = { 1: 'ฉุกเฉิน', 2: 'เร่งด่วน', 3: 'ทั่วไป' };
  const STATUS_TH = { new: 'รอมอบหมาย', assigned: 'รอทีมรับ', accepted: 'ทีมกำลังไป', onscene: 'ถึงตัวแล้ว', transport: 'กำลังส่ง รพ.', closed: 'ปิดเคส' };
  const OUTCOME_TH = { treated: 'รักษาหน้างาน กลับวิ่ง/กลับบ้านได้', transport: 'ส่งโรงพยาบาล', refused: 'ปฏิเสธการรักษา', not_found: 'หาตัวไม่พบ', false_alarm: 'แจ้งผิด/ไม่มีเหตุ', auto_closed: 'ปิดอัตโนมัติ (ค้างเกินเวลา)' };
  const OUTCOMES = ['treated', 'transport', 'refused', 'not_found', 'false_alarm'];
  const numOrNull = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(+v) ? null : +v);   // null/ว่าง ≠ 0
  const sevOf = (v, d = 2) => ([1, 2, 3].includes(+v) ? +v : d);
  const nowIso = () => new Date().toISOString().slice(0, 19).replace('T', ' ');
  const cleanPhone = (s) => String(s || '').replace(/[^\d+]/g, '').slice(0, 20);
  const thai = (iso) => iso ? new Date(Date.parse(iso.replace(' ', 'T') + 'Z') + 7 * 3600e3).toISOString().slice(0, 16).replace('T', ' ') : '';
  const ip = (req) => (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress || '';
  const rateMap = new Map();
  const rateLimit = (key, max, win) => { const now = Date.now(); const a = (rateMap.get(key) || []).filter((t) => now - t < win); if (a.length >= max) return false; a.push(now); rateMap.set(key, a); return true; };
  const csvEscape = (v) => { const s = v == null ? '' : String(v); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };

  // ---------- งาน RunOps + ตั้งค่าแพทย์ ----------
  const qEv = db.prepare('SELECT * FROM events WHERE id = ?');
  const qMed = db.prepare('SELECT * FROM med_events WHERE event_id = ?');
  function getEv(id) {
    const e = qEv.get(Number(id)); if (!e) return null; const m = qMed.get(e.id);
    if (!m) return null;   // ยังไม่เปิดระบบแพทย์ในงานนี้
    return { id: e.id, slug: String(e.id), name: e.name, date: e.date, venue: e.venue, organizer: e.organizer, org_id: e.org_id, kind: e.kind,
      center_lng: e.center_lng, center_lat: e.center_lat, zoom: e.zoom,
      status: m.status, open_time: m.open_time || e.checkin_open, close_time: m.close_time || e.checkin_close, medic_code: m.medic_code, hotline: m.hotline,
      hospital: m.hospital, hospital_phone: m.hospital_phone, accept_timeout_s: m.accept_timeout_s, public_note: m.public_note };
  }
  // เส้นทาง = distances ของงาน (งานอาสาที่ผูกงานหลัก ใช้เส้นทางงานหลัก)
  const qDist = db.prepare('SELECT id, name, km, color, start_time, route_json, route_km FROM distances WHERE event_id = ? ORDER BY sort, id');
  function routes(ev) {
    return qDist.all(ev.id).map((d) => { let c = null; try { c = JSON.parse(d.route_json || 'null'); c = c && (c.coords || c.vertices); } catch {} return { id: d.id, name: d.name, km: d.km, color: d.color, start_time: d.start_time, route_km: d.route_km, coords: c && c.length > 1 ? c : null }; });
  }
  const KIND_MAP = { medical: 'medic', finish: 'finish', water: 'water', food: 'water' };
  const qPts = db.prepare('SELECT id, code, name, kind, team, lng, lat, km_mark, note FROM points WHERE event_id = ? ORDER BY sort, id');
  const points = (ev) => qPts.all(ev.id).map((p) => ({ ...p, rkind: p.kind, kind: p.team === 'medical' ? 'medic' : (KIND_MAP[p.kind] || 'other') }));
  const qPoint = db.prepare('SELECT * FROM points WHERE id = ?');

  // ---------- queries ----------
  const INC = `SELECT i.*, r.name AS runner_name, r.phone AS runner_phone, r.age, r.gender, r.blood, r.conditions, r.emergency_name, r.emergency_phone, r.distance,
      t.code AS team_code, t.name AS team_name, t.phone AS team_phone, t.kind AS team_kind, d.name AS route_name, p.code AS point_code, p.name AS point_name
      FROM med_cases i LEFT JOIN med_runners r ON r.id=i.runner_id LEFT JOIN med_teams t ON t.id=i.team_id LEFT JOIN distances d ON d.id=i.route_id LEFT JOIN points p ON p.id=i.nearest_point_id`;
  const q = {
    teams: db.prepare(`SELECT t.*, p.code AS base_code, p.name AS base_name, p.lng AS base_lng, p.lat AS base_lat,
      (SELECT id FROM med_cases i WHERE i.team_id=t.id AND i.status NOT IN ('closed','new') ORDER BY i.id DESC LIMIT 1) AS incident_id
      FROM med_teams t LEFT JOIN points p ON p.id=t.base_point_id WHERE t.event_id = ? ORDER BY t.sort, t.code`),
    team: db.prepare(`SELECT t.*, p.lng AS base_lng, p.lat AS base_lat, (SELECT id FROM med_cases i WHERE i.team_id=t.id AND i.status NOT IN ('closed','new') ORDER BY i.id DESC LIMIT 1) AS incident_id FROM med_teams t LEFT JOIN points p ON p.id=t.base_point_id WHERE t.id = ?`),
    insTeam: db.prepare('INSERT INTO med_teams (event_id,code,name,kind,phone,members,base_point_id,sort) VALUES (?,?,?,?,?,?,?,?)'),
    updTeam: db.prepare('UPDATE med_teams SET code=?,name=?,kind=?,phone=?,members=?,base_point_id=?,active=?,sort=? WHERE id=?'),
    delTeam: db.prepare('DELETE FROM med_teams WHERE id = ?'),
    setTeamStatus: db.prepare('UPDATE med_teams SET status=? WHERE id=?'),
    setTeamPos: db.prepare("UPDATE med_teams SET lng=?, lat=?, pos_at=datetime('now') WHERE id=?"),
    insPos: db.prepare('INSERT INTO med_team_positions (team_id,lng,lat,accuracy_m) VALUES (?,?,?,?)'),
    runners: db.prepare('SELECT * FROM med_runners WHERE event_id = ? ORDER BY bib'),
    nRunners: db.prepare('SELECT COUNT(*) AS n FROM med_runners WHERE event_id = ?'),
    runner: db.prepare('SELECT * FROM med_runners WHERE event_id = ? AND bib = ? COLLATE NOCASE'),
    upsertRunner: db.prepare(`INSERT INTO med_runners (event_id,bib,name,phone,age,gender,blood,conditions,emergency_name,emergency_phone,distance,note) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(event_id,bib) DO UPDATE SET name=excluded.name,phone=excluded.phone,age=excluded.age,gender=excluded.gender,blood=excluded.blood,conditions=excluded.conditions,emergency_name=excluded.emergency_name,emergency_phone=excluded.emergency_phone,distance=excluded.distance,note=excluded.note`),
    delRunners: db.prepare('DELETE FROM med_runners WHERE event_id = ?'),
    insIncident: db.prepare(`INSERT INTO med_cases (event_id,bib,runner_id,for_other,reporter_phone,reporter_name,severity,symptoms_json,note,lat,lng,accuracy_m,loc_source,km_mark,route_id,nearest_point_id,source,access_key,device_id,status,team_id)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`),
    incident: db.prepare(INC + ' WHERE i.id = ?'),
    incidents: db.prepare(INC + " WHERE i.event_id = ? ORDER BY i.status = 'closed', i.severity, i.id DESC LIMIT 500"),
    openAssigned: db.prepare("SELECT id FROM med_cases WHERE status = 'assigned'"),
    setPhoto: db.prepare('UPDATE med_cases SET photo=? WHERE id=?'),
    assign: db.prepare("UPDATE med_cases SET team_id=?, status='assigned', assigned_at=datetime('now'), accepted_at=NULL WHERE id=?"),
    unassign: db.prepare("UPDATE med_cases SET team_id=NULL, status='new', assigned_at=NULL WHERE id=?"),
    accept: db.prepare("UPDATE med_cases SET status='accepted', accepted_at=datetime('now') WHERE id=?"),
    onscene: db.prepare("UPDATE med_cases SET status='onscene', onscene_at=datetime('now') WHERE id=?"),
    transport: db.prepare("UPDATE med_cases SET status='transport', transport_at=datetime('now'), hospital=COALESCE(?, hospital) WHERE id=?"),
    close: db.prepare("UPDATE med_cases SET status='closed', closed_at=datetime('now'), outcome=?, hospital=COALESCE(?, hospital), treatment=COALESCE(?, treatment), closed_by=? WHERE id=?"),
    reopen: db.prepare("UPDATE med_cases SET status=CASE WHEN team_id IS NULL THEN 'new' ELSE 'accepted' END, closed_at=NULL, outcome=NULL WHERE id=?"),
    stampMedicOpen: db.prepare("UPDATE med_cases SET assigned_at=datetime('now'), accepted_at=datetime('now'), onscene_at=datetime('now') WHERE id=?"),
    setTreatment: db.prepare('UPDATE med_cases SET treatment=?, hospital=COALESCE(?, hospital) WHERE id=?'),
    setSeverity: db.prepare('UPDATE med_cases SET severity=? WHERE id=?'),
    insUpdate: db.prepare('INSERT INTO med_case_updates (incident_id,by,kind,status,text) VALUES (?,?,?,?,?)'),
    updates: db.prepare('SELECT * FROM med_case_updates WHERE incident_id = ? ORDER BY id'),
    recentDevice: db.prepare("SELECT COUNT(*) AS n FROM med_devices WHERE device_id = ? AND event_id = ? AND at > datetime('now', '-10 minutes')"),
    insDevice: db.prepare('INSERT INTO med_devices (device_id, event_id) VALUES (?,?)'),
    posHistory: db.prepare('SELECT tp.team_id, tp.at, tp.lng, tp.lat FROM med_team_positions tp JOIN med_teams t ON t.id=tp.team_id WHERE t.event_id = ? ORDER BY tp.id'),
    stale: db.prepare("SELECT id, event_id, team_id FROM med_cases WHERE status != 'closed' AND created_at < datetime('now', ?)"),
    teamOpen: db.prepare("SELECT COUNT(*) AS n FROM med_cases WHERE team_id = ? AND status NOT IN ('closed','new')"),
  };

  // ---------- SSE ----------
  const streams = new Map();
  function broadcast(eventId, type, data) { const set = streams.get(eventId); if (!set) return; const msg = `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`; for (const r of set) { try { r.write(msg); } catch { set.delete(r); } } }
  setInterval(() => { for (const set of streams.values()) for (const r of set) { try { r.write(': ping\n\n'); } catch { set.delete(r); } } }, 25e3).unref();
  const tg = (text) => { try { telegram && telegram(text); } catch {} };

  // ---------- ช่วงเวลารับแจ้งเหตุ ----------
  function reportWindow(ev) {
    if (REPORT_ANYTIME || ev.status === 'draft') return { open: true, test: ev.status === 'draft' };
    if (ev.status === 'done') return { open: false, reason: 'งานจบแล้ว' };
    if (!ev.date || !ev.open_time || !ev.close_time) return { open: true };
    const now = Date.now() + 7 * 3600e3, d = (hm) => Date.parse(`${ev.date}T${hm}:00Z`);
    // เผื่อก่อน 1 วัน (งาน 2 วัน เช่น 21K วันเสาร์) ถึงหลังเวลาปิด 2 ชม.
    const open = now >= d(ev.open_time) - 864e5 - 3600e3 && now <= d(ev.close_time) + 2 * 3600e3;
    return { open, reason: open ? '' : (now < d(ev.open_time) ? `เปิดรับแจ้งเหตุวันงาน ${ev.date}` : 'ปิดรับแจ้งเหตุแล้ว') };
  }
  function locate(ev, lng, lat, preferRouteId) {
    const out = { km_mark: null, route_id: null, nearest_point_id: null };
    if (lng == null || lat == null) return out;
    let best = null;
    for (const r of routes(ev).filter((r) => r.coords)) { const k = geo.kmAlong(r.coords, [lng, lat]); if (!k) continue; const score = k.distM - (preferRouteId && r.id === preferRouteId ? 200 : 0); if (!best || score < best.score) best = { score, k, r }; }
    if (best && best.k.distM < 400) { out.km_mark = best.k.km; out.route_id = best.r.id; }
    let bp = null; for (const p of points(ev)) { if (p.lng == null) continue; const d = geo.haversineM([lng, lat], [p.lng, p.lat]); if (!bp || d < bp.d) bp = { d, p }; }
    if (bp) out.nearest_point_id = bp.p.id;
    return out;
  }

  // ---------- มอบหมายอัตโนมัติ ----------
  const timers = new Map(), tried = new Map();
  function teamPos(t) {
    const fresh = t.pos_at && (Date.now() - Date.parse(t.pos_at.replace(' ', 'T') + 'Z')) < 20 * 60e3;
    if (fresh && t.lng != null) return [t.lng, t.lat, 'live'];
    if (t.base_lng != null) return [t.base_lng, t.base_lat, 'base'];
    if (t.lng != null) return [t.lng, t.lat, 'stale'];
    return null;
  }
  function rankTeams(ev, inc, ex) {
    const r = q.teams.all(ev.id).filter((t) => t.active).map((t) => { const pos = teamPos(t); const d = (pos && inc.lng != null) ? geo.haversineM([inc.lng, inc.lat], [pos[0], pos[1]]) : null;
      return { ...t, dist_m: d == null ? null : Math.round(d), pos_kind: pos ? pos[2] : null, busy: t.status !== 'available' || !!t.incident_id, excluded: ex ? ex.has(t.id) : false }; });
    r.sort((a, b) => (a.busy - b.busy) || ((a.dist_m ?? 1e9) - (b.dist_m ?? 1e9)));
    return r;
  }
  function autoAssign(ev, incId) {
    const inc = q.incident.get(incId); if (!inc || inc.status !== 'new') return null;
    const cand = rankTeams(ev, inc, tried.get(incId) || new Set()).find((t) => !t.busy && !t.excluded);
    if (!cand) { q.insUpdate.run(incId, 'system', 'note', null, 'ไม่มีทีมว่าง รอผู้ควบคุมมอบหมายเอง'); broadcast(ev.id, 'incident', q.incident.get(incId)); return null; }
    doAssign(ev, incId, cand.id, 'system', cand.dist_m); return cand;
  }
  function expire(ev, incId, teamId) {
    const cur = q.incident.get(incId); if (!cur || cur.status !== 'assigned' || cur.team_id !== teamId) return;
    const s = tried.get(incId) || new Set(); s.add(teamId); tried.set(incId, s);
    const t = q.team.get(teamId);
    q.insUpdate.run(incId, 'system', 'note', null, `${t ? t.code : 'ทีม'} ไม่รับเรื่องใน ${ev.accept_timeout_s} วินาที ส่งต่อทีมถัดไป`);
    q.unassign.run(incId); q.setTeamStatus.run('available', teamId);
    tg(`⚠️ เคสแพทย์ #${incId} ${t ? t.code : ''} ไม่รับใน ${ev.accept_timeout_s} วิ กำลังส่งต่อ`);
    if (!autoAssign(ev, incId)) broadcast(ev.id, 'incident', q.incident.get(incId));
  }
  function doAssign(ev, incId, teamId, by, distM) {
    const prev = q.incident.get(incId);
    if (prev && prev.team_id && prev.team_id !== teamId && prev.status !== 'closed') q.setTeamStatus.run('available', prev.team_id);
    const team = q.team.get(teamId);
    q.assign.run(teamId, incId); q.setTeamStatus.run('dispatched', teamId);
    q.insUpdate.run(incId, by, 'assign', 'assigned', `มอบหมาย ${team.code} ${team.name}${distM != null ? ` (ห่าง ${distM >= 1000 ? (distM / 1000).toFixed(1) + ' กม.' : distM + ' ม.'})` : ''}${by === 'system' ? ' อัตโนมัติ' : ''}`);
    broadcast(ev.id, 'incident', q.incident.get(incId)); broadcast(ev.id, 'teams', q.teams.all(ev.id));
    clearTimeout(timers.get(incId));
    timers.set(incId, setTimeout(() => expire(getEv(ev.id) || ev, incId, teamId), Math.max(15, ev.accept_timeout_s || 60) * 1000));
  }
  for (const r of q.openAssigned.all()) { const inc = q.incident.get(r.id); const ev = inc && getEv(inc.event_id); if (ev && inc.team_id) timers.set(inc.id, setTimeout(() => expire(ev, inc.id, inc.team_id), (ev.accept_timeout_s || 60) * 1000)); }
  function autoCloseStale() {
    const rows = q.stale.all(`-${AUTO_CLOSE_HOURS * 60} minutes`); const evs = new Set();
    for (const r of rows) { clearTimeout(timers.get(r.id)); q.close.run('auto_closed', null, null, 'system', r.id); q.insUpdate.run(r.id, 'system', 'status', 'closed', `ปิดอัตโนมัติ: เคสค้างเกิน ${AUTO_CLOSE_HOURS} ชั่วโมง`);
      if (r.team_id && !q.teamOpen.get(r.team_id).n) q.setTeamStatus.run('available', r.team_id); broadcast(r.event_id, 'incident', q.incident.get(r.id)); evs.add(r.event_id); }
    for (const e of evs) broadcast(e, 'teams', q.teams.all(e));
  }
  autoCloseStale(); setInterval(autoCloseStale, 5 * 60e3).unref();

  function savePhoto(eventId, incId, dataUrl) {
    const m = String(dataUrl || '').match(/^data:image\/(jpeg|jpg|png|webp);base64,(.+)$/); if (!m) return null;
    const buf = Buffer.from(m[2], 'base64'); if (buf.length > 5e6) return null;
    const dir = path.join(PHOTOS, String(eventId)); fs.mkdirSync(dir, { recursive: true });
    const name = `${incId}.${m[1] === 'png' ? 'png' : m[1] === 'webp' ? 'webp' : 'jpg'}`; fs.writeFileSync(path.join(dir, name), buf); return name;
  }
  function sendFile(res, file) {
    fs.stat(file, (err, st) => { if (err || !st.isFile()) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('ไม่พบไฟล์'); }
      const ext = path.extname(file).toLowerCase(); const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml' };
      res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=300' }); fs.createReadStream(file).pipe(res); });
  }
  function forReporter(inc, ev) {
    const team = inc.team_id ? q.team.get(inc.team_id) : null; const pos = team ? teamPos(team) : null;
    return { id: inc.id, status: inc.status, status_th: STATUS_TH[inc.status], severity: inc.severity, created_at: inc.created_at, assigned_at: inc.assigned_at, accepted_at: inc.accepted_at, onscene_at: inc.onscene_at, closed_at: inc.closed_at,
      team: team ? { code: team.code, name: team.name, kind: team.kind } : null, team_pos: pos ? { lng: pos[0], lat: pos[1], dist_m: inc.lng != null ? Math.round(geo.haversineM([inc.lng, inc.lat], [pos[0], pos[1]])) : null } : null,
      lat: inc.lat, lng: inc.lng, km_mark: inc.km_mark, hotline: ev.hotline, outcome: inc.outcome, outcome_th: OUTCOME_TH[inc.outcome] || null };
  }
  const withSymptoms = (i) => ({ ...i, symptoms: JSON.parse(i.symptoms_json || '[]') });
  function parseCsv(text) {
    const rows = []; let row = [], cell = '', inq = false; const s = String(text).replace(/^﻿/, '');
    for (let i = 0; i < s.length; i++) { const c = s[i];
      if (inq) { if (c === '"') { if (s[i + 1] === '"') { cell += '"'; i++; } else inq = false; } else cell += c; }
      else if (c === '"') inq = true; else if (c === ',' || c === '\t') { row.push(cell); cell = ''; }
      else if (c === '\n' || c === '\r') { if (c === '\r' && s[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; } else cell += c; }
    if (cell || row.length) { row.push(cell); rows.push(row); }
    return rows.filter((r) => r.some((x) => x !== ''));
  }
  // เปิดเคส (ใช้ร่วม: QR / ผู้ควบคุม / สตาฟ)
  function openCase(ev, o) {
    const runner = o.bib ? q.runner.get(ev.id, o.bib) : null;
    const loc = locate(ev, o.lng, o.lat, o.route_id || null); if (o.loc_source === 'km') { loc.km_mark = o.km_mark; loc.route_id = o.route_id; }
    const r = q.insIncident.run(ev.id, o.bib || null, runner ? runner.id : null, o.for_other ? 1 : 0, o.phone || null, o.reporter_name || null, o.sev, JSON.stringify(o.symptoms || []), o.note || null,
      o.lat ?? null, o.lng ?? null, o.accuracy_m ?? null, o.loc_source || 'none', loc.km_mark, loc.route_id, o.point_id || loc.nearest_point_id, o.source, crypto.randomBytes(8).toString('hex'), o.device || null, o.status || 'new', o.team_id || null);
    return { id: Number(r.lastInsertRowid), runner, loc };
  }

  // ---------- สิทธิ์ ----------
  const accOf = (req) => acc.accountOf(req);
  const canDesk = (a, ev) => a && acc.canSeeEvent(a, ev.id) && (acc.can(a, 'medic') || acc.can(a, 'control'));
  const medicOf = (req, url) => { const o = verifyToken(req.headers['x-token'] || url.searchParams.get('token') || ''); return o && o.k === 'medic' ? o : null; };
  const evParam = (s) => getEv(/^\d+$/.test(s) ? Number(s) : (db.prepare('SELECT id FROM events WHERE slug = ?').get(s) || {}).id);

  // ---------- API (/api/ems/...) ----------
  async function api(req, res, url) {
    const p = url.pathname.replace(/^\/api\/ems/, ''), m = req.method; let mm;
    if (p === '/me') { const a = accOf(req); return json(res, 200, { admin: !!a, base_url: BASE_URL }); }

    // หน้าแจ้งเหตุ (QR หลังบิบ) สาธารณะ
    if ((mm = p.match(/^\/r\/([^/]+)$/)) && m === 'GET') {
      const ev = evParam(mm[1]); if (!ev) return fail(res, 404, 'ไม่พบงาน หรือยังไม่เปิดระบบแพทย์');
      const bib = (url.searchParams.get('bib') || '').trim(); const runner = bib ? q.runner.get(ev.id, bib) : null;
      return json(res, 200, { event: { id: ev.id, slug: ev.slug, name: ev.name, date: ev.date, venue: ev.venue, hotline: ev.hotline, public_note: ev.public_note, status: ev.status, center: ev.center_lng != null ? [ev.center_lng, ev.center_lat] : null, zoom: ev.zoom },
        window: reportWindow(ev), routes: routes(ev), points: points(ev).filter((pt) => ['medic', 'water', 'finish'].includes(pt.kind)).map((pt) => ({ id: pt.id, code: pt.code, name: pt.name, kind: pt.kind, lng: pt.lng, lat: pt.lat, km_mark: pt.km_mark })),
        runner: runner ? { bib: runner.bib, name: runner.name, distance: runner.distance } : (bib ? { bib, unknown: true } : null) });
    }
    if ((mm = p.match(/^\/r\/([^/]+)\/report$/)) && m === 'POST') {
      const ev = evParam(mm[1]); if (!ev) return fail(res, 404, 'ไม่พบงาน');
      const w = reportWindow(ev); if (!w.open) return fail(res, 403, w.reason || 'ปิดรับแจ้งเหตุ');
      if (!rateLimit('rep:' + ip(req), 10, 10 * 60e3)) return fail(res, 429, 'แจ้งถี่เกินไป โทรสายด่วนแทน');
      const b = await readJson(req, 8e6); const device = String(b.device_id || '').slice(0, 64);
      if (device && q.recentDevice.get(device, ev.id).n >= 3) return fail(res, 429, 'เครื่องนี้แจ้งไปแล้วหลายครั้ง โทรสายด่วนแทน');
      const phone = cleanPhone(b.reporter_phone); if (phone.length < 9) return fail(res, 400, 'กรอกเบอร์โทรให้ครบ ทีมแพทย์จะโทรกลับเบอร์นี้');
      const bib = String(b.bib || '').trim().slice(0, 20); const sev = sevOf(b.severity);
      const symptoms = Array.isArray(b.symptoms) ? b.symptoms.map((s) => String(s).slice(0, 40)).slice(0, 10) : [];
      let lat = numOrNull(b.lat), lng = numOrNull(b.lng);
      let src = lat != null ? (b.loc_source === 'map' ? 'map' : 'gps') : 'none';
      const kmGiven = numOrNull(b.km_mark), routeId = +b.route_id || null;
      if (lat == null && kmGiven != null && routeId) { const r = routes(ev).find((x) => x.id === routeId); if (r && r.coords) { const pt = geo.pointAtKm(r.coords, kmGiven); if (pt) { lng = pt[0]; lat = pt[1]; src = 'km'; } } }
      const { id, runner, loc } = openCase(ev, { bib, for_other: b.for_other, phone, reporter_name: String(b.reporter_name || '').slice(0, 80), sev, symptoms, note: String(b.note || '').slice(0, 500), lat, lng, accuracy_m: Number.isFinite(+b.accuracy_m) ? Math.round(+b.accuracy_m) : null, loc_source: src, km_mark: kmGiven, route_id: routeId, source: 'qr', device });
      if (device) q.insDevice.run(device, ev.id);
      if (b.photo) { const name = savePhoto(ev.id, id, b.photo); if (name) q.setPhoto.run(name, id); }
      q.insUpdate.run(id, 'reporter', 'status', 'new', `แจ้งเหตุ${bib ? ' BIB ' + bib : ''} · ${SEVERITY[sev]} · ${symptoms.join(', ') || 'ไม่ระบุอาการ'}`);
      broadcast(ev.id, 'incident', q.incident.get(id));
      tg(`🚨 ${SEVERITY[sev]} #${id}${bib ? ' BIB ' + bib : ''}${runner ? ' ' + runner.name : ''}\n${symptoms.join(', ')}\n📞 ${phone}${loc.km_mark != null ? `\n📍 กม. ${loc.km_mark}` : ''}${lat != null ? `\n🗺 https://www.google.com/maps?q=${lat},${lng}` : ''}\n🖥 ${BASE_URL}/ems/d/${ev.id}`);
      const team = autoAssign(ev, id); const inc = q.incident.get(id);
      return json(res, 200, { id, key: inc.access_key, team: team ? { code: team.code, name: team.name, dist_m: team.dist_m } : null, incident: forReporter(inc, ev) });
    }
    if ((mm = p.match(/^\/r\/([^/]+)\/incident\/(\d+)$/))) {
      const ev = evParam(mm[1]); const inc = q.incident.get(+mm[2]);
      if (!ev || !inc || inc.event_id !== ev.id || inc.access_key !== url.searchParams.get('k')) return fail(res, 404, 'ไม่พบรายการ');
      if (m === 'GET') return json(res, 200, { incident: forReporter(inc, ev), updates: q.updates.all(inc.id).filter((u) => u.kind !== 'vitals').map((u) => ({ at: u.at, text: u.text, status: u.status, by: u.by })) });
      if (m === 'POST') { const b = await readJson(req);
        if (b.cancel && inc.status !== 'closed') q.insUpdate.run(inc.id, 'reporter', 'note', null, 'ผู้แจ้งบอกว่าไม่เป็นไรแล้ว (รอทีมยืนยัน)');
        else if (b.text) q.insUpdate.run(inc.id, 'reporter', 'note', null, String(b.text).slice(0, 300));
        broadcast(ev.id, 'incident', q.incident.get(inc.id)); return json(res, 200, { ok: true }); }
    }

    // แอปทีมแพทย์
    if ((mm = p.match(/^\/m\/([^/]+)\/teams$/)) && m === 'GET') {
      const ev = evParam(mm[1]); if (!ev) return fail(res, 404, 'ไม่พบงาน');
      return json(res, 200, { event: { name: ev.name, date: ev.date, hotline: ev.hotline }, teams: q.teams.all(ev.id).filter((t) => t.active).map((t) => ({ id: t.id, code: t.code, name: t.name, kind: t.kind, status: t.status })) });
    }
    if ((mm = p.match(/^\/m\/([^/]+)\/login$/)) && m === 'POST') {
      const ev = evParam(mm[1]); if (!ev) return fail(res, 404, 'ไม่พบงาน');
      if (!rateLimit('mlogin:' + ip(req), 15, 10 * 60e3)) return fail(res, 429, 'ลองผิดหลายครั้ง');
      const b = await readJson(req); const team = q.team.get(+b.team_id);
      if (!ev.medic_code || String(b.code || '').trim() !== ev.medic_code) return fail(res, 401, 'รหัสทีมแพทย์ไม่ถูกต้อง');
      if (!team || team.event_id !== ev.id) return fail(res, 400, 'เลือกทีม');
      if (team.status === 'offduty') { q.setTeamStatus.run('available', team.id); broadcast(ev.id, 'teams', q.teams.all(ev.id)); }
      return json(res, 200, { token: makeToken({ k: 'medic', e: ev.id, t: team.id }, 2), team: q.team.get(team.id) });
    }
    if (p.startsWith('/m/') && !/\/(teams|login)$/.test(p)) {
      const me = medicOf(req, url); if (!me) return fail(res, 401, 'ต้องเข้าสู่ระบบทีมแพทย์');
      const ev = getEv(me.e), team = q.team.get(me.t); if (!ev || !team) return fail(res, 401, 'ทีมถูกลบแล้ว');
      const by = team.code;
      if (p === '/m/state' && m === 'GET') {
        const all = q.incidents.all(ev.id).map((i) => ({ ...withSymptoms(i), mine: i.team_id === team.id }));
        return json(res, 200, { event: { id: ev.id, slug: ev.slug, name: ev.name, hotline: ev.hotline, hospital: ev.hospital, hospital_phone: ev.hospital_phone, center: ev.center_lng != null ? [ev.center_lng, ev.center_lat] : null, zoom: ev.zoom },
          team: q.team.get(team.id), teams: q.teams.all(ev.id).filter((t) => t.active), routes: routes(ev), points: points(ev), incidents: all.filter((i) => i.status !== 'closed' || i.mine).slice(0, 60), server_time: nowIso() });
      }
      if (p === '/m/pos' && m === 'POST') { const b = await readJson(req); if (numOrNull(b.lng) == null || numOrNull(b.lat) == null) return fail(res, 400, 'พิกัดไม่ถูกต้อง');
        q.setTeamPos.run(+b.lng, +b.lat, team.id); q.insPos.run(team.id, +b.lng, +b.lat, Number.isFinite(+b.accuracy_m) ? Math.round(+b.accuracy_m) : null); broadcast(ev.id, 'teams', q.teams.all(ev.id)); return json(res, 200, { ok: true }); }
      if (p === '/m/status' && m === 'POST') { const b = await readJson(req); if (!['available', 'offduty'].includes(b.status)) return fail(res, 400, 'สถานะไม่ถูกต้อง');
        if (team.incident_id && b.status === 'offduty') return fail(res, 400, 'ปิดเคสที่ถืออยู่ก่อน'); q.setTeamStatus.run(b.status, team.id); broadcast(ev.id, 'teams', q.teams.all(ev.id)); return json(res, 200, { ok: true }); }
      if (p === '/m/report' && m === 'POST') {
        const b = await readJson(req); const bib = String(b.bib || '').trim().slice(0, 20); const sev = sevOf(b.severity); const symptoms = Array.isArray(b.symptoms) ? b.symptoms.slice(0, 10) : [];
        const lat = numOrNull(b.lat), lng = numOrNull(b.lng);
        const { id } = openCase(ev, { bib, phone: team.phone, reporter_name: team.code, sev, symptoms, note: String(b.note || '').slice(0, 500), lat, lng, loc_source: lat != null ? 'gps' : 'none', source: 'medic', status: 'onscene', team_id: team.id });
        q.stampMedicOpen.run(id); q.setTeamStatus.run('onscene', team.id);
        q.insUpdate.run(id, by, 'status', 'onscene', `${team.code} เปิดเคสหน้างาน${bib ? ' BIB ' + bib : ''} · ${SEVERITY[sev]} · ${symptoms.join(', ')}`);
        broadcast(ev.id, 'incident', q.incident.get(id)); broadcast(ev.id, 'teams', q.teams.all(ev.id)); tg(`🩺 ${team.code} เปิดเคสหน้างาน #${id}${bib ? ' BIB ' + bib : ''} · ${SEVERITY[sev]}`);
        return json(res, 200, { id });
      }
      if ((mm = p.match(/^\/m\/incidents\/(\d+)\/(accept|onscene|transport|close|note|vitals|decline)$/)) && m === 'POST') {
        const inc = q.incident.get(+mm[1]); if (!inc || inc.event_id !== ev.id) return fail(res, 404, 'ไม่พบเคส');
        const b = await readJson(req); const act = mm[2];
        if (act === 'accept') {
          if (inc.status === 'closed') return fail(res, 400, 'เคสปิดแล้ว');
          if (inc.team_id && inc.team_id !== team.id && !['new', 'assigned'].includes(inc.status)) return fail(res, 409, `เคสนี้ ${inc.team_code} ถืออยู่`);
          if (inc.team_id !== team.id) { if (inc.team_id) q.setTeamStatus.run('available', inc.team_id); q.assign.run(team.id, inc.id); }
          clearTimeout(timers.get(inc.id)); q.accept.run(inc.id); q.setTeamStatus.run('dispatched', team.id); q.insUpdate.run(inc.id, by, 'status', 'accepted', `${team.code} รับเรื่อง กำลังไป`);
        } else {
          if (inc.team_id !== team.id) return fail(res, 403, 'ไม่ใช่เคสของทีมนี้');
          if (act === 'decline') { clearTimeout(timers.get(inc.id)); q.unassign.run(inc.id); q.setTeamStatus.run('available', team.id); const s = tried.get(inc.id) || new Set(); s.add(team.id); tried.set(inc.id, s); q.insUpdate.run(inc.id, by, 'note', null, `${team.code} รับไม่ได้: ${String(b.reason || '').slice(0, 120) || 'ไม่ระบุ'}`); autoAssign(ev, inc.id); }
          if (act === 'onscene') { q.onscene.run(inc.id); q.setTeamStatus.run('onscene', team.id); q.insUpdate.run(inc.id, by, 'status', 'onscene', `${team.code} ถึงตัวผู้บาดเจ็บ`); }
          if (act === 'transport') { q.transport.run(String(b.hospital || '').slice(0, 120) || null, inc.id); q.setTeamStatus.run('transport', team.id); q.insUpdate.run(inc.id, by, 'status', 'transport', `นำส่ง ${b.hospital || ev.hospital || 'โรงพยาบาล'}`); }
          if (act === 'close') { const outcome = OUTCOMES.includes(b.outcome) ? b.outcome : 'treated'; q.close.run(outcome, String(b.hospital || '').slice(0, 120) || null, String(b.treatment || '').slice(0, 2000) || null, by, inc.id); q.setTeamStatus.run('available', team.id); q.insUpdate.run(inc.id, by, 'status', 'closed', `ปิดเคส: ${OUTCOME_TH[outcome]}${b.treatment ? ' · ' + String(b.treatment).slice(0, 200) : ''}`); }
          if (act === 'note') q.insUpdate.run(inc.id, by, 'note', null, String(b.text || '').slice(0, 500));
          if (act === 'vitals') { q.insUpdate.run(inc.id, by, 'vitals', null, String(b.text || '').slice(0, 300)); if (b.severity) q.setSeverity.run(sevOf(b.severity, inc.severity), inc.id); if (b.treatment != null) q.setTreatment.run(String(b.treatment).slice(0, 2000), null, inc.id); }
        }
        const cur = q.incident.get(inc.id); broadcast(ev.id, 'incident', cur); broadcast(ev.id, 'teams', q.teams.all(ev.id));
        if (act === 'accept') tg(`✅ ${team.code} รับเคสแพทย์ #${inc.id}`); if (act === 'close') tg(`🏁 ปิดเคสแพทย์ #${inc.id} โดย ${team.code}: ${OUTCOME_TH[cur.outcome] || ''}`);
        return json(res, 200, { ok: true, incident: withSymptoms(cur) });
      }
      if ((mm = p.match(/^\/m\/incidents\/(\d+)\/photo$/))) { const inc = q.incident.get(+mm[1]); if (!inc || inc.event_id !== ev.id || !inc.photo) return fail(res, 404, 'ไม่มีรูป'); return sendFile(res, path.join(PHOTOS, String(ev.id), inc.photo)); }
      return fail(res, 404, 'ไม่พบ API');
    }

    // SSE (ผู้ควบคุม หรือทีมแพทย์)
    if ((mm = p.match(/^\/stream\/([^/]+)$/))) {
      const ev = evParam(mm[1]); if (!ev) return fail(res, 404, 'ไม่พบงาน');
      const me = medicOf(req, url); if (!canDesk(accOf(req), ev) && !(me && me.e === ev.id)) return fail(res, 401, 'ต้องเข้าสู่ระบบ');
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' }); res.write('retry: 3000\n\n');
      if (!streams.has(ev.id)) streams.set(ev.id, new Set()); streams.get(ev.id).add(res); req.on('close', () => streams.get(ev.id)?.delete(res)); return;
    }

    // ---- ผู้ควบคุม / ตั้งค่า (บัญชี RunOps: เห็นงาน + สิทธิ์ ศูนย์แพทย์ หรือ คุมวันงาน) ----
    const a = accOf(req); if (!a) return fail(res, 401, 'กรุณาเข้าสู่ระบบ');
    // เปิด/ตั้งค่าระบบแพทย์ของงาน
    if ((mm = p.match(/^\/events\/(\d+)\/setup$/))) {
      const e = qEv.get(+mm[1]); if (!e || !acc.canSeeEvent(a, e.id)) return fail(res, 404, 'ไม่พบงาน');
      if (!acc.can(a, 'medic') && !acc.can(a, 'plan.edit')) return fail(res, 403, 'ไม่มีสิทธิ์ตั้งค่าระบบแพทย์');
      if (m === 'GET') { const ev = getEv(e.id); return json(res, 200, { enabled: !!ev, event: ev || { id: e.id, name: e.name, date: e.date }, teams: ev ? q.teams.all(e.id) : [], points: qPts.all(e.id), n_runners: q.nRunners.get(e.id).n, base_url: BASE_URL }); }
      if (m === 'PUT') {
        const b = await readJson(req); const cur = qMed.get(e.id);
        if (!cur) db.prepare('INSERT INTO med_events (event_id, medic_code) VALUES (?, ?)').run(e.id, String(Math.floor(1000 + Math.random() * 9000)));
        const c = qMed.get(e.id);
        db.prepare('UPDATE med_events SET status=?, open_time=?, close_time=?, medic_code=?, hotline=?, hospital=?, hospital_phone=?, accept_timeout_s=?, public_note=? WHERE event_id=?').run(
          ['draft', 'live', 'done'].includes(b.status) ? b.status : c.status, b.open_time !== undefined ? (b.open_time || null) : c.open_time, b.close_time !== undefined ? (b.close_time || null) : c.close_time,
          b.medic_code !== undefined ? String(b.medic_code || '').trim().slice(0, 12) || c.medic_code : c.medic_code, b.hotline ?? c.hotline, b.hospital ?? c.hospital, b.hospital_phone ?? c.hospital_phone,
          Math.max(15, parseInt(b.accept_timeout_s ?? c.accept_timeout_s, 10) || 60), b.public_note ?? c.public_note, e.id);
        return json(res, 200, { ok: true, event: getEv(e.id) });
      }
    }
    if ((mm = p.match(/^\/events\/(\d+)\/teams-from-points$/)) && m === 'POST') {   // สร้างทีมแพทย์จากจุดฝ่ายแพทย์ของงาน
      const ev = getEv(+mm[1]); if (!ev || !canDesk(a, ev)) return fail(res, 404, 'ไม่พบงาน');
      const have = new Set(q.teams.all(ev.id).map((t) => t.base_point_id)); let n = 0, i = q.teams.all(ev.id).length;
      for (const pt of qPts.all(ev.id).filter((x) => x.team === 'medical' || x.kind === 'medical')) { if (have.has(pt.id)) continue; i++;
        let code = 'M' + i; while (q.teams.all(ev.id).some((t) => t.code === code)) code = 'M' + (++i);
        q.insTeam.run(ev.id, code, pt.name, /รถ|ambul/i.test(pt.name + ' ' + (pt.note || '')) ? 'ambulance' : 'foot', null, null, pt.id, i); n++; }
      broadcast(ev.id, 'teams', q.teams.all(ev.id)); return json(res, 200, { created: n, teams: q.teams.all(ev.id) });
    }
    if ((mm = p.match(/^\/events\/(\d+)/))) { const ev = getEv(+mm[1]); if (!ev) return fail(res, 404, 'ยังไม่เปิดระบบแพทย์ในงานนี้'); if (!canDesk(a, ev)) return fail(res, 403, 'บัญชีนี้ไม่มีสิทธิ์ศูนย์แพทย์'); }
    if ((mm = p.match(/^\/events\/(\d+)$/)) && m === 'GET') { const ev = getEv(+mm[1]); return json(res, 200, { event: ev, routes: routes(ev), points: points(ev), teams: q.teams.all(ev.id), n_runners: q.nRunners.get(ev.id).n, base_url: BASE_URL }); }
    if ((mm = p.match(/^\/events\/(\d+)\/teams$/)) && m === 'PUT') {
      const ev = getEv(+mm[1]); const b = await readJson(req); const keep = [];
      (b.teams || []).forEach((t, i) => { const code = String(t.code || 'M' + (i + 1)).trim().toUpperCase().slice(0, 8); const base = t.base_point_id && (qPoint.get(+t.base_point_id) || {}).event_id === ev.id ? +t.base_point_id : null;
        if (t.id && (q.team.get(t.id) || {}).event_id === ev.id) { q.updTeam.run(code, t.name || code, t.kind || 'foot', t.phone || null, t.members || null, base, t.active === false ? 0 : 1, i, t.id); keep.push(t.id); }
        else keep.push(Number(q.insTeam.run(ev.id, code, t.name || code, t.kind || 'foot', t.phone || null, t.members || null, base, i).lastInsertRowid)); });
      for (const t of q.teams.all(ev.id)) if (!keep.includes(t.id)) q.delTeam.run(t.id);
      broadcast(ev.id, 'teams', q.teams.all(ev.id)); return json(res, 200, q.teams.all(ev.id));
    }
    if ((mm = p.match(/^\/events\/(\d+)\/runners$/))) {
      const ev = getEv(+mm[1]);
      if (m === 'GET') return json(res, 200, q.runners.all(ev.id));
      if (m === 'DELETE') { q.delRunners.run(ev.id); return json(res, 200, { ok: true }); }
      if (m === 'POST') {
        const b = await readJson(req, 40e6); let rows = [];
        if (b.xlsx) { const sheets = parseXlsx(Buffer.from(b.xlsx, 'base64')); rows = (sheets[0] && sheets[0].rows) || []; } else if (b.csv) rows = parseCsv(b.csv);
        if (rows.length < 2) return fail(res, 400, 'ไม่มีข้อมูล (แถวแรกต้องเป็นหัวคอลัมน์)');
        const head = rows[0].map((h) => String(h || '').trim().toLowerCase()); const col = (names) => head.findIndex((h) => names.some((n) => h === n || h.includes(n)));
        const C = { bib: col(['bib', 'บิบ', 'เบอร์วิ่ง', 'หมายเลข']), name: col(['name', 'ชื่อ']), phone: col(['phone', 'tel', 'โทร', 'mobile']), age: col(['age', 'อายุ']), gender: col(['gender', 'sex', 'เพศ']), blood: col(['blood', 'เลือด']), conditions: col(['condition', 'disease', 'โรค', 'medical', 'allerg', 'แพ้']), ename: col(['emergency_name', 'emergency contact', 'ผู้ติดต่อ', 'ญาติ']), ephone: col(['emergency_phone', 'emergency tel', 'เบอร์ฉุกเฉิน', 'เบอร์ญาติ', 'เบอร์ผู้ติดต่อ']), distance: col(['distance', 'ระยะ', 'category', 'race']) };
        if (C.ephone >= 0 && C.ephone === C.phone) C.phone = head.findIndex((h, i) => i !== C.ephone && ['phone', 'tel', 'โทร', 'mobile'].some((n) => h.includes(n)));
        if (C.ename >= 0 && C.ename === C.name) C.name = head.findIndex((h, i) => i !== C.ename && ['name', 'ชื่อ'].some((n) => h.includes(n)));
        if (C.bib < 0) return fail(res, 400, 'ไม่พบคอลัมน์ BIB (หัวคอลัมน์ต้องมีคำว่า bib หรือ บิบ)');
        const g = (r, i) => (i >= 0 && r[i] != null ? String(r[i]).trim() : '') || null; let n = 0; db.exec('BEGIN');
        try { for (const r of rows.slice(1)) { const bib = g(r, C.bib); if (!bib) continue; q.upsertRunner.run(ev.id, bib, g(r, C.name), cleanPhone(g(r, C.phone)) || null, parseInt(g(r, C.age)) || null, g(r, C.gender), g(r, C.blood), g(r, C.conditions), g(r, C.ename), cleanPhone(g(r, C.ephone)) || null, g(r, C.distance), null); n++; } db.exec('COMMIT'); } catch (e) { db.exec('ROLLBACK'); return fail(res, 400, e.message); }
        return json(res, 200, { imported: n });
      }
    }
    if ((mm = p.match(/^\/events\/(\d+)\/live$/)) && m === 'GET') { const ev = getEv(+mm[1]); return json(res, 200, { event: ev, window: reportWindow(ev), routes: routes(ev), points: points(ev), teams: q.teams.all(ev.id), incidents: q.incidents.all(ev.id).map(withSymptoms), server_time: nowIso() }); }
    if ((mm = p.match(/^\/events\/(\d+)\/incidents$/)) && m === 'POST') {
      const ev = getEv(+mm[1]); const b = await readJson(req); const bib = String(b.bib || '').trim().slice(0, 20); const sev = sevOf(b.severity);
      let lat = numOrNull(b.lat), lng = numOrNull(b.lng), src = lat != null ? 'map' : 'none';
      if (lat == null && numOrNull(b.km_mark) != null && b.route_id) { const r = routes(ev).find((x) => x.id === +b.route_id); if (r && r.coords) { const pt = geo.pointAtKm(r.coords, +b.km_mark); if (pt) { lng = pt[0]; lat = pt[1]; src = 'km'; } } }
      const symptoms = Array.isArray(b.symptoms) ? b.symptoms.slice(0, 10) : [];
      const { id } = openCase(ev, { bib, phone: cleanPhone(b.reporter_phone), reporter_name: String(b.reporter_name || '').slice(0, 80), sev, symptoms, note: String(b.note || '').slice(0, 500), lat, lng, loc_source: src, km_mark: +b.km_mark, route_id: +b.route_id || null, source: 'dashboard' });
      q.insUpdate.run(id, 'dashboard', 'status', 'new', `ผู้ควบคุมเปิดเคส${bib ? ' BIB ' + bib : ''} · ${SEVERITY[sev]} · ${symptoms.join(', ')}`);
      broadcast(ev.id, 'incident', q.incident.get(id)); if (b.auto !== false) autoAssign(ev, id);
      return json(res, 200, { id, incident: withSymptoms(q.incident.get(id)) });
    }
    if ((mm = p.match(/^\/events\/(\d+)\/summary$/)) && m === 'GET') return json(res, 200, summary(getEv(+mm[1])));
    if ((mm = p.match(/^\/events\/(\d+)\/export\.csv$/)) && m === 'GET') {
      const ev = getEv(+mm[1]); const head = ['เคส', 'เวลาแจ้ง', 'ระดับ', 'สถานะ', 'BIB', 'ชื่อ', 'ระยะ', 'อาการ', 'หมายเหตุ', 'กม.', 'ละติจูด', 'ลองจิจูด', 'ทีม', 'มอบหมาย', 'รับเรื่อง', 'ถึงตัว', 'ส่ง รพ.', 'ปิดเคส', 'ผล', 'โรงพยาบาล', 'การรักษา', 'เบอร์ผู้แจ้ง', 'ช่องทาง'];
      const rows = q.incidents.all(ev.id).map((i) => [i.id, thai(i.created_at), SEVERITY[i.severity], STATUS_TH[i.status], i.bib, i.runner_name, i.distance, JSON.parse(i.symptoms_json || '[]').join(' / '), i.note, i.km_mark, i.lat, i.lng, i.team_code, thai(i.assigned_at), thai(i.accepted_at), thai(i.onscene_at), thai(i.transport_at), thai(i.closed_at), OUTCOME_TH[i.outcome] || '', i.hospital, i.treatment, i.reporter_phone, i.source]);
      res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="medic-${ev.id}.csv"` });
      return res.end('﻿' + [head, ...rows].map((r) => r.map(csvEscape).join(',')).join('\r\n'));
    }
    if ((mm = p.match(/^\/events\/(\d+)\/positions$/)) && m === 'GET') return json(res, 200, q.posHistory.all(+mm[1]));
    // เคส
    if ((mm = p.match(/^\/incidents\/(\d+)/))) { const inc = q.incident.get(+mm[1]); const ev = inc && getEv(inc.event_id); if (!ev || !canDesk(a, ev)) return fail(res, 404, 'ไม่พบเคส'); }
    if ((mm = p.match(/^\/incidents\/(\d+)$/)) && m === 'GET') { const inc = q.incident.get(+mm[1]); return json(res, 200, { incident: withSymptoms(inc), updates: q.updates.all(inc.id), candidates: rankTeams(getEv(inc.event_id), inc, tried.get(inc.id)) }); }
    if ((mm = p.match(/^\/incidents\/(\d+)\/photo$/))) { const inc = q.incident.get(+mm[1]); if (!inc.photo) return fail(res, 404, 'ไม่มีรูป'); return sendFile(res, path.join(PHOTOS, String(inc.event_id), inc.photo)); }
    if ((mm = p.match(/^\/incidents\/(\d+)\/(assign|status|note|close|reopen|severity)$/)) && m === 'POST') {
      const inc = q.incident.get(+mm[1]); const ev = getEv(inc.event_id); const b = await readJson(req); const act = mm[2]; const by = 'ศูนย์แพทย์';
      if (act === 'assign') { const t = q.team.get(+b.team_id); if (!t || t.event_id !== ev.id) return fail(res, 400, 'เลือกทีม'); if (inc.status === 'closed') return fail(res, 400, 'เคสปิดแล้ว'); doAssign(ev, inc.id, t.id, by, null); }
      if (act === 'status') { const s = b.status; if (!['accepted', 'onscene', 'transport'].includes(s)) return fail(res, 400, 'สถานะไม่ถูกต้อง'); if (!inc.team_id) return fail(res, 400, 'มอบหมายทีมก่อน');
        clearTimeout(timers.get(inc.id)); if (s === 'accepted') q.accept.run(inc.id); if (s === 'onscene') q.onscene.run(inc.id); if (s === 'transport') q.transport.run(String(b.hospital || '').slice(0, 120) || null, inc.id);
        q.setTeamStatus.run(s === 'accepted' ? 'dispatched' : s, inc.team_id); q.insUpdate.run(inc.id, by, 'status', s, `ผู้ควบคุมบันทึก: ${STATUS_TH[s]}`); }
      if (act === 'note') q.insUpdate.run(inc.id, by, 'note', null, String(b.text || '').slice(0, 500));
      if (act === 'severity') { const s = sevOf(b.severity, inc.severity); q.setSeverity.run(s, inc.id); q.insUpdate.run(inc.id, by, 'note', null, `เปลี่ยนระดับเป็น ${SEVERITY[s]}`); }
      if (act === 'close') { clearTimeout(timers.get(inc.id)); const outcome = OUTCOMES.includes(b.outcome) ? b.outcome : 'treated'; q.close.run(outcome, String(b.hospital || '').slice(0, 120) || null, String(b.treatment || '').slice(0, 2000) || null, by, inc.id); if (inc.team_id) q.setTeamStatus.run('available', inc.team_id); q.insUpdate.run(inc.id, by, 'status', 'closed', `ปิดเคส: ${OUTCOME_TH[outcome]}${b.treatment ? ' · ' + String(b.treatment).slice(0, 200) : ''}`); }
      if (act === 'reopen') { q.reopen.run(inc.id); if (inc.team_id) q.setTeamStatus.run('dispatched', inc.team_id); q.insUpdate.run(inc.id, by, 'status', 'reopen', 'เปิดเคสใหม่'); }
      const cur = q.incident.get(inc.id); broadcast(ev.id, 'incident', cur); broadcast(ev.id, 'teams', q.teams.all(ev.id));
      return json(res, 200, { ok: true, incident: withSymptoms(cur) });
    }
    return fail(res, 404, 'ไม่พบ API');
  }

  function summary(ev) {
    const inc = q.incidents.all(ev.id).map(withSymptoms);
    const secs = (a, b) => a && b ? (Date.parse(b.replace(' ', 'T') + 'Z') - Date.parse(a.replace(' ', 'T') + 'Z')) / 1000 : null;
    const avg = (arr) => { const v = arr.filter((x) => x != null); return v.length ? Math.round(v.reduce((s, x) => s + x, 0) / v.length) : null; };
    const med = (arr) => { const v = arr.filter((x) => x != null).sort((a, b) => a - b); return v.length ? v[Math.floor(v.length / 2)] : null; };
    const count = (fn) => inc.reduce((o, i) => { const k = fn(i); if (k != null) o[k] = (o[k] || 0) + 1; return o; }, {});
    const tA = inc.map((i) => secs(i.created_at, i.accepted_at)), tS = inc.map((i) => secs(i.created_at, i.onscene_at)), tC = inc.map((i) => secs(i.created_at, i.closed_at));
    const sc = {}; for (const i of inc) for (const s of i.symptoms) sc[s] = (sc[s] || 0) + 1;
    const teams = q.teams.all(ev.id).map((t) => { const mine = inc.filter((i) => i.team_id === t.id); return { code: t.code, name: t.name, kind: t.kind, n: mine.length, avg_accept: avg(mine.map((i) => secs(i.assigned_at, i.accepted_at))), avg_scene: avg(mine.map((i) => secs(i.created_at, i.onscene_at))) }; });
    return { event: ev, total: inc.length, open: inc.filter((i) => i.status !== 'closed').length, by_severity: count((i) => i.severity), by_status: count((i) => i.status), by_outcome: count((i) => i.outcome), by_source: count((i) => i.source), by_distance: count((i) => i.distance || 'ไม่ทราบ'),
      by_hour: count((i) => thai(i.created_at).slice(11, 13) + ':00'), by_km: count((i) => i.km_mark != null ? Math.floor(i.km_mark) : null), symptoms: Object.entries(sc).sort((a, b) => b[1] - a[1]), teams,
      time: { accept_avg: avg(tA), accept_med: med(tA), scene_avg: avg(tS), scene_med: med(tS), close_avg: avg(tC) },
      transports: inc.filter((i) => i.outcome === 'transport' || i.status === 'transport').map((i) => ({ id: i.id, bib: i.bib, name: i.runner_name, hospital: i.hospital, at: i.transport_at })),
      incidents: inc.map((i) => ({ id: i.id, created_at: i.created_at, severity: i.severity, status: i.status, bib: i.bib, name: i.runner_name, symptoms: i.symptoms, km_mark: i.km_mark, lat: i.lat, lng: i.lng, team_code: i.team_code, outcome: i.outcome, t_accept: secs(i.created_at, i.accepted_at), t_scene: secs(i.created_at, i.onscene_at), t_close: secs(i.created_at, i.closed_at), hospital: i.hospital, treatment: i.treatment })) };
  }

  // ---------- เหตุ "บาดเจ็บ" จากสตาฟ (หน้าเช็กอิน RunOps) → เคสแพทย์ + ส่งทีมใกล้สุด ----------
  function fromStaff(eventId, o) {
    let ev = getEv(eventId);
    if (!ev) { const e = qEv.get(eventId); if (e && e.linked_event_id) ev = getEv(e.linked_event_id); }   // งานอาสาที่ผูกงานหลัก → ส่งเข้าศูนย์แพทย์ของงานหลัก
    if (!ev) return null;
    const pt = o.point_id ? qPoint.get(o.point_id) : null;
    const pointId = pt && pt.event_id === ev.id ? pt.id : (pt && pt.linked_point_id) || null;
    let lat = numOrNull(o.lat), lng = numOrNull(o.lng), src = lat != null ? 'gps' : 'none';
    if (lat == null && pt && pt.lat != null) { lat = pt.lat; lng = pt.lng; src = 'map'; }
    const { id } = openCase(ev, { phone: cleanPhone(o.phone), reporter_name: String(o.reporter || 'สตาฟ').slice(0, 80), sev: 2, symptoms: ['สตาฟแจ้ง: บาดเจ็บ'], note: String(o.note || '').slice(0, 500), lat, lng, loc_source: src, source: 'staff', point_id: pointId });
    db.prepare('UPDATE med_cases SET staff_incident_id = ? WHERE id = ?').run(o.incident_id || null, id);
    if (o.photo) { try { const src2 = path.join(ROOT, 'data', 'photos', o.photo); const dir = path.join(PHOTOS, String(ev.id)); fs.mkdirSync(dir, { recursive: true }); const name = `${id}${path.extname(o.photo) || '.jpg'}`; fs.copyFileSync(src2, path.join(dir, name)); q.setPhoto.run(name, id); } catch {} }
    q.insUpdate.run(id, 'staff', 'status', 'new', `สตาฟแจ้งจากจุด ${pt ? (pt.code || pt.name) : '-'}${o.reporter ? ' · ' + o.reporter : ''}${o.note ? ' · ' + String(o.note).slice(0, 120) : ''}`);
    broadcast(ev.id, 'incident', q.incident.get(id));
    autoAssign(ev, id);
    return id;
  }

  // ---------- หน้าเว็บ /ems/... ----------
  const PAGES = [[/^\/ems\/r\/[^/]+(\/[^/]+)?$/, 'report.html', false], [/^\/ems\/t\/[^/]+\/\d+$/, 'track.html', false], [/^\/ems\/m\/[^/]+$/, 'medic.html', false],
    [/^\/ems\/d\/[^/]+$/, 'dashboard.html', true], [/^\/ems\/d\/[^/]+\/report$/, 'summary.html', true], [/^\/ems\/admin\/\d+$/, 'setup.html', true], [/^\/ems\/admin\/\d+\/qr$/, 'qr.html', true]];
  function page(req, res, url) {
    const p = url.pathname; if (!p.startsWith('/ems/')) return false;
    for (const [re, file, needAcc] of PAGES) if (re.test(p)) { if (needAcc && !accOf(req)) { res.writeHead(302, { Location: '/login?next=' + encodeURIComponent(p) }); res.end(); return true; } sendFile(res, path.join(PUB, file)); return true; }
    const f = path.normalize(path.join(PUB, p.slice(5))); if (!f.startsWith(PUB)) { res.writeHead(403); res.end(); return true; }
    sendFile(res, f); return true;
  }
  const enabled = (eventId) => !!qMed.get(eventId);
  return { api, page, fromStaff, enabled };
};
