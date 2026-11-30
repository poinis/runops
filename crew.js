'use strict';
const MAX_MOVES = 3;   // เด็กย้ายจุดเองได้กี่ครั้ง (ผู้จัด/หัวหน้าย้ายให้ไม่นับ)
// ลงทะเบียนหน้างาน (walk-up) — เด็กจุดน้ำไม่ได้สมัครล่วงหน้า: สแกน QR ที่โต๊ะ → เข้าด้วย LINE (OA ของงาน) → กรอก มหาวิทยาลัย/บัญชี/QR → เลือกจุด → ยืนยันทันที
// หน้า /j/<eventId> (อาสา) · /crew/<eventId> (ผู้จัดตั้งค่า) · API /api/crew/...
// LINE แยกต่องาน: crew_events.line_profile = P → ENV LINE_<P>_LOGIN_ID / LINE_<P>_LOGIN_SECRET / LINE_<P>_OA_ID (channel ใต้ provider 3210 → userId เดียวกับ OA 3210)
// มหาวิทยาลัย เก็บใน users.unit (หน้าทีมงาน/CSV โชว์อยู่แล้ว) · หัวหน้าจุด = assignments.role 'lead' (ใส่รหัสหัวหน้าของงาน)
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const db = require('./db');
const pool = require('./pool');

db.exec(`CREATE TABLE IF NOT EXISTS crew_events (
  event_id INTEGER PRIMARY KEY REFERENCES events(id) ON DELETE CASCADE,
  open INTEGER NOT NULL DEFAULT 1,
  line_profile TEXT,             -- เช่น EV2 (ว่าง = ใช้ LINE หลัก)
  universities TEXT,             -- รายชื่อให้เลือก บรรทัดละชื่อ
  lead_code TEXT,                -- รหัสหัวหน้าจุด
  note TEXT,                     -- ข้อความถึงเด็ก (เวลารายงานตัว ค่าตอบแทน ฯลฯ)
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
)`);

// โหมดไม่เลือกจุด (free_mode): สมัครแล้วยังไม่มีจุด → ถึงหน้างานกดเช็กอิน ระบบเรียงจุดใกล้สุดด้วย GPS ให้เด็กเลือกเอง · เช็กอินจุดใหม่ = เช็กเอาต์จุดเดิมอัตโนมัติ
// groups = ประเภทอาสาให้เลือกตอนสมัคร บรรทัดละ "ชื่อ|คำอธิบาย" · ck_from = วันแรกที่เช็กอินได้ (YYYY-MM-DD, ว่าง = 2 วันก่อนวันงาน)
// kys = มีตัวเลือก กยส. ตอนสมัคร (บางงานใช้ · งานใหม่ = 0) · ask_unit 0 = ไม่ถามมหาวิทยาลัย/หน่วยงาน (ทุกประเภท) · staff_label = ชื่อประเภทหลัก (ว่าง = Staff ปกติ) · ประเภท route (ทีมเส้นทาง) โชว์เมื่อมีจุด team route · phone_login 0 = ซ่อนลงทะเบียนด้วยเบอร์ (ใช้ LINE อย่างเดียว; ถ้า LINE ไม่พร้อม เปิดเบอร์ให้อัตโนมัติ)
for (const [c, t] of [['free_mode', 'INTEGER NOT NULL DEFAULT 0'], ['groups', 'TEXT'], ['ck_from', 'TEXT'], ['kys', 'INTEGER NOT NULL DEFAULT 1'], ['phone_login', 'INTEGER NOT NULL DEFAULT 1'], ['ask_unit', 'INTEGER NOT NULL DEFAULT 1'], ['staff_label', 'TEXT'], ['medic_on', 'INTEGER NOT NULL DEFAULT 1'], ['route_on', 'INTEGER NOT NULL DEFAULT 1']])
  if (!db.prepare('PRAGMA table_info(crew_events)').all().some((x) => x.name === c)) db.exec(`ALTER TABLE crew_events ADD COLUMN ${c} ${t}`);
if (!db.prepare('PRAGMA table_info(assignments)').all().some((x) => x.name === 'crew_group')) db.exec('ALTER TABLE assignments ADD COLUMN crew_group TEXT');

module.exports = (ctx) => {
  const { json, fail, readJson, makeToken, verifyToken, cookies, ENV, normPhone, savePhoto, acc, ROOT } = ctx;
  const E = (k) => ENV[k] || process.env[k] || '';
  const BASE = () => E('BASE_URL') || 'http://localhost:3110';
  const LINE_FAKE = E('LINE_FAKE') === '1';
  const secure = (req) => req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
  const redirect = (res, loc, set = []) => { res.writeHead(302, { Location: loc, 'Set-Cookie': set, 'Cache-Control': 'no-store' }); res.end(); };
  const volCookie = (req, uid) => `ro_vol=${makeToken({ k: 'vol', u: uid }, 30)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${30 * 86400}${secure(req)}`;
  const PHOTOS = path.join(ROOT, 'data', 'photos');

  const q = {
    ev: db.prepare('SELECT * FROM events WHERE id = ?'),
    cfg: db.prepare('SELECT * FROM crew_events WHERE event_id = ?'),
    user: db.prepare('SELECT * FROM users WHERE id = ?'),
    byLine: db.prepare('SELECT * FROM users WHERE line_user_id = ?'),
    byPhone: db.prepare('SELECT * FROM users WHERE phone = ? ORDER BY id LIMIT 1'),
    insUser: db.prepare("INSERT INTO users (name, phone, team, line_user_id, line_name, line_picture, line_friend, line_linked_at) VALUES (?,?,'volunteer',?,?,?,?,datetime('now'))"),
    updLine: db.prepare('UPDATE users SET line_name=?, line_picture=?, line_friend=COALESCE(?, line_friend) WHERE id=?'),
    points: db.prepare(`SELECT p.id, p.code, p.name, p.kind, p.km_mark, p.need_count, p.lng, p.lat, p.shift_start, p.shift_end, p.note,
        (SELECT COUNT(*) FROM assignments a WHERE a.point_id = p.id AND a.status IN ('confirmed','checked_in','done')) AS taken
      FROM points p WHERE p.event_id = ? AND p.open_volunteer = 1 ORDER BY p.km_mark IS NULL, p.km_mark, p.sort, p.id`),
    mine: db.prepare("SELECT a.*, p.code AS point_code, p.name AS point_name, p.lng, p.lat, p.km_mark FROM assignments a LEFT JOIN points p ON p.id = a.point_id WHERE a.event_id = ? AND a.user_id = ? AND a.status NOT IN ('cancelled','cancelled_late','organizer_cancelled') ORDER BY a.id DESC LIMIT 1"),
    insAssign: db.prepare("INSERT INTO assignments (event_id, user_id, point_id, team, role, status, source, applied_at, approved_at) VALUES (?,?,?,'volunteer','staff','confirmed','walkup',datetime('now'),datetime('now'))"),
    setPoint: db.prepare('UPDATE assignments SET point_id = ? WHERE id = ?'),
    setRole: db.prepare('UPDATE assignments SET role = ? WHERE id = ?'),
    people: db.prepare(`SELECT a.id, a.status, a.role, a.crew_type, u.name, u.phone, u.unit, CASE WHEN u.avatar IS NOT NULL THEN '/api/users/' || u.id || '/avatar?' || u.avatar ELSE u.line_picture END AS avatar_url,
        (SELECT MIN(at) FROM checkins c WHERE c.assignment_id = a.id) AS checked_at, (SELECT checkout_at FROM checkins c WHERE c.assignment_id = a.id ORDER BY c.id DESC LIMIT 1) AS checkout_at
      FROM assignments a JOIN users u ON u.id = a.user_id WHERE a.event_id = ? AND a.point_id = ? AND a.status NOT IN ('cancelled','cancelled_late','organizer_cancelled') ORDER BY a.role = 'lead' DESC, u.name`),
    assignment: db.prepare('SELECT * FROM assignments WHERE id = ?'),
    lastCk: db.prepare('SELECT * FROM checkins WHERE assignment_id = ? ORDER BY id DESC LIMIT 1'),
    insCk: db.prepare("INSERT INTO checkins (assignment_id, point_id, result, within_radius, by_assignment_id) VALUES (?, ?, 'manual', 1, ?)"),
    setStatus: db.prepare('UPDATE assignments SET status = ? WHERE id = ?'),
    setCheckout: db.prepare("UPDATE checkins SET checkout_at = datetime('now'), checkout_result = 'manual', checkout_note = ? WHERE id = ?"),
    undoCheckout: db.prepare('UPDATE checkins SET checkout_at = NULL, checkout_result = NULL, checkout_note = NULL WHERE id = ?'),
    // โหมดไม่เลือกจุด
    // จุดที่เช็กอินได้ตามฝ่ายของคน: อาสา = จุด team volunteer · ทีมแพทย์ (crew_type medic → assignments.team medical) = จุด team medical
    freePoints: db.prepare("SELECT id, code, name, kind, team, km_mark, lng, lat FROM points WHERE event_id = ? AND team = ? AND lat IS NOT NULL ORDER BY km_mark IS NULL, km_mark, sort, id"),
    anyPoint: db.prepare('SELECT id, code, name, kind, team, km_mark, lng, lat FROM points WHERE event_id = ? AND id = ? AND lat IS NOT NULL'),
    openCk: db.prepare('SELECT c.*, p.code, p.name FROM checkins c LEFT JOIN points p ON p.id = c.point_id WHERE c.assignment_id = ? AND c.checkout_at IS NULL ORDER BY c.id DESC LIMIT 1'),
    history: db.prepare('SELECT c.id, c.at, c.checkout_at, c.checkout_result, c.distance_m, c.by_assignment_id, p.code, p.name FROM checkins c LEFT JOIN points p ON p.id = c.point_id WHERE c.assignment_id = ? ORDER BY c.id DESC LIMIT 12'),
    insFreeCk: db.prepare('INSERT INTO checkins (assignment_id, point_id, lat, lng, accuracy_m, distance_m, within_radius, result, device_id, by_assignment_id) VALUES (?,?,?,?,?,?,?,?,?,?)'),
    closeCk: db.prepare("UPDATE checkins SET checkout_at = datetime('now'), checkout_lat = ?, checkout_lng = ?, checkout_result = ?, checkout_note = ? WHERE id = ?"),
    setPhoto: db.prepare('UPDATE checkins SET photo = ? WHERE id = ?'),
    hereNow: db.prepare(`SELECT a.id, a.role, a.crew_type, a.crew_group, u.name, u.phone, u.unit, CASE WHEN u.avatar IS NOT NULL THEN '/api/users/' || u.id || '/avatar?' || u.avatar ELSE u.line_picture END AS avatar_url, c.at AS checked_at
      FROM checkins c JOIN assignments a ON a.id = c.assignment_id JOIN users u ON u.id = a.user_id WHERE a.event_id = ? AND c.point_id = ? AND c.checkout_at IS NULL ORDER BY a.role = 'lead' DESC, u.name`),
    search: db.prepare(`SELECT a.id, a.role, a.crew_type, a.crew_group, u.name, u.phone, u.unit, CASE WHEN u.avatar IS NOT NULL THEN '/api/users/' || u.id || '/avatar?' || u.avatar ELSE u.line_picture END AS avatar_url,
        (SELECT p.code FROM checkins c JOIN points p ON p.id = c.point_id WHERE c.assignment_id = a.id AND c.checkout_at IS NULL ORDER BY c.id DESC LIMIT 1) AS here_code
      FROM assignments a JOIN users u ON u.id = a.user_id WHERE a.event_id = ? AND a.source = 'walkup' AND a.status NOT IN ('cancelled','cancelled_late','organizer_cancelled')
        AND (u.name LIKE ? OR u.phone LIKE ?) ORDER BY u.name LIMIT 20`),
  };
  const groupsOf = (cfg) => String((cfg && cfg.groups) || '').split('\n').map((l) => l.trim()).filter(Boolean).map((l) => { const [name, desc] = l.split('|'); return { name: name.trim(), desc: (desc || '').trim() }; });
  // ช่วงเช็กอินโหมดไม่เลือกจุด (เวลาไทย): ck_from 00:00 ถึงวันงาน checkin_close · งานร่าง = ทดสอบได้ตลอด
  function freeWindow(ev, cfg) {
    if (ev.status === 'draft') return { open: true, testing: true };
    if (!ev.date) return { open: true };
    const from = cfg.ck_from || new Date(Date.parse(ev.date + 'T00:00:00Z') - 2 * 864e5).toISOString().slice(0, 10), to = ev.checkin_close || '23:59';
    const now = Date.now() + 7 * 3600e3, open = now >= Date.parse(`${from}T00:00:00Z`) && now <= Date.parse(`${ev.date}T${to.padStart(5, '0')}:00Z`);
    return { open, from, to_date: ev.date, to };
  }
  const distM = (a, b) => { const R = 6371000, r = Math.PI / 180, dLat = (b[1] - a[1]) * r, dLng = (b[0] - a[0]) * r; const x = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * r) * Math.cos(b[1] * r) * Math.sin(dLng / 2) ** 2; return Math.round(2 * R * Math.asin(Math.sqrt(x))); };
  // เช็กอินที่จุด (เด็กเอง หรือหัวหน้าแทน): ปิดจุดเดิมที่ยังเปิดอยู่ก่อน → บันทึกจุดใหม่ (ไม่มีสถานะนอกจุด แค่เก็บระยะ)
  function freeCheckin(a, pt, o = {}) {
    const prev = q.openCk.get(a.id);
    const dist = Number.isFinite(o.lat) && Number.isFinite(o.lng) ? distM([o.lng, o.lat], [pt.lng, pt.lat]) : null;
    db.exec('BEGIN');
    try {
      if (prev) q.closeCk.run(o.lat ?? null, o.lng ?? null, 'moved', `ย้ายไป ${pt.code || pt.name}`, prev.id);
      const id = Number(q.insFreeCk.run(a.id, pt.id, o.lat ?? null, o.lng ?? null, o.acc ?? null, dist, dist != null && dist <= 150 ? 1 : 0, o.by ? 'manual' : 'ok', o.device || null, o.by || null).lastInsertRowid);
      q.setPoint.run(pt.id, a.id); q.setStatus.run('checked_in', a.id);
      db.exec('COMMIT');
      if (o.photo) { const rel = savePhoto(o.photo, a.event_id, id); if (rel) q.setPhoto.run(rel, id); }
      return { id, distance_m: dist, moved_from: prev ? (prev.code || prev.name) : null };
    } catch (e) { db.exec('ROLLBACK'); throw e; }
  }
  const lineCfg = (cfg) => { const P = cfg && cfg.line_profile ? cfg.line_profile.toUpperCase() : '';
    const id = P ? E(`LINE_${P}_LOGIN_ID`) : E('LINE_LOGIN_CHANNEL_ID'), secret = P ? E(`LINE_${P}_LOGIN_SECRET`) : E('LINE_LOGIN_CHANNEL_SECRET'), oa = P ? E(`LINE_${P}_OA_ID`) : (E('LINE_OA_ID') || '@022qzouf');
    return { id, secret, oa, on: !!(id && secret) }; };
  const me = (req) => { const t = verifyToken(cookies(req).ro_vol || ''); return t && t.k === 'vol' ? q.user.get(t.u) : null; };
  const unis = (cfg) => String((cfg && cfg.universities) || '').split('\n').map((s) => s.trim()).filter(Boolean);
  function saveUserFile(uid, col, dir, dataUrl) {
    const old = q.user.get(uid)[col]; const rel = savePhoto(dataUrl, dir, `u${uid}-${Date.now()}`); if (!rel) throw new Error('รูปไม่ถูกต้อง (ใช้ JPG/PNG)');
    db.prepare(`UPDATE users SET ${col} = ? WHERE id = ?`).run(rel, uid);
    if (old && old !== rel) { try { fs.unlinkSync(path.join(PHOTOS, old)); } catch {} }
  }
  async function lineProfile(L, code) {
    if (LINE_FAKE && code.startsWith('fake:')) { const [, sub, name] = code.split(':'); return { sub, name: decodeURIComponent(name || 'ทดสอบ LINE'), picture: null, friend: 1 }; }
    const tok = await fetch('https://api.line.me/oauth2/v2.1/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: BASE() + '/api/crew/line/callback', client_id: L.id, client_secret: L.secret }) }).then((r) => r.json());
    if (!tok.id_token) throw new Error('LINE token: ' + (tok.error_description || tok.error || 'ไม่ได้รับ id_token'));
    const idt = await fetch('https://api.line.me/oauth2/v2.1/verify', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ id_token: tok.id_token, client_id: L.id }) }).then((r) => r.json());
    if (!idt.sub) throw new Error('LINE verify: ' + (idt.error_description || idt.error || 'ไม่ผ่าน'));
    let friend = null; try { const f = await fetch('https://api.line.me/friendship/v1/status', { headers: { Authorization: 'Bearer ' + tok.access_token } }).then((r) => r.json()); if (typeof f.friendFlag === 'boolean') friend = f.friendFlag ? 1 : 0; } catch {}
    return { sub: idt.sub, name: String(idt.name || '').slice(0, 100), picture: String(idt.picture || '').slice(0, 500) || null, friend };
  }
  const teamOf = (a) => a && (a.team === 'medical' || a.team === 'route') ? a.team : 'volunteer';
  const ctTeam = (t) => (t === 'medic' ? 'medical' : t === 'route' ? 'route' : 'volunteer');   // crew_type → ฝ่าย (assignments.team)
  const typeLabel = (cfg, t) => ({ staff: cfg.staff_label || 'Staff ปกติ', kys: 'กยส.', route: 'ทีมเส้นทาง', medic: 'ทีมแพทย์' })[t];
  function state(ev, cfg, u) {
    const a = u ? q.mine.get(ev.id, u.id) : null; const L = lineCfg(cfg);
    const out = { event: { id: ev.id, name: ev.name, date: ev.date, venue: ev.venue, checkin_open: ev.checkin_open, checkin_close: ev.checkin_close, status: ev.status },
      open: !!cfg.open, note: cfg.note, universities: unis(cfg), has_lead_code: !!cfg.lead_code,
      line: { enabled: L.on, oa: L.oa, add_url: L.oa ? `https://line.me/R/ti/p/${encodeURIComponent(L.oa)}` : null },
      free: !!cfg.free_mode, kys: cfg.kys === 1, phone_login: cfg.phone_login !== 0 || !L.on, groups: groupsOf(cfg), window: cfg.free_mode ? freeWindow(ev, cfg) : null,
      points: cfg.free_mode ? q.freePoints.all(ev.id, teamOf(a)) : q.points.all(ev.id), me: null, assignment: null, team: null,
      has_medic: !!cfg.free_mode && cfg.medic_on !== 0 && q.freePoints.all(ev.id, 'medical').length > 0,   // medic_on/route_on 0 = ปิดประเภทนี้ตอนสมัคร (จุดยังอยู่บนแผนที่)
      has_route: !!cfg.free_mode && cfg.route_on !== 0 && q.freePoints.all(ev.id, 'route').length > 0, ask_unit: cfg.ask_unit !== 0, staff_label: cfg.staff_label || 'Staff ปกติ' };   // มีจุดฝ่ายแพทย์ → ฟอร์มสมัครมีตัวเลือก "ทีมแพทย์"
    if (u) out.me = { id: u.id, name: u.name, phone: u.phone, university: u.unit, bank_name: u.bank_name, bank_account: u.bank_account, bank_holder: u.bank_holder, line_linked: !!u.line_user_id, line_name: u.line_name,
      avatar_url: u.avatar ? '/api/v/me/avatar?' + u.avatar : (u.line_picture || null), has_avatar: !!u.avatar, bank_qr_url: u.bank_qr ? '/api/v/me/bank-qr?' + u.bank_qr : null, consent: !!u.consent_at };
    if (a) { const ck = q.lastCk.get(a.id);
      out.assignment = { id: a.id, point_id: a.point_id, point_code: a.point_code, point_name: a.point_name, lng: a.lng, lat: a.lat, km_mark: a.km_mark, status: a.status, role: a.role, crew_type: a.crew_type, moves_left: Math.max(0, MAX_MOVES - (a.self_moves || 0)), checked_in: !!ck, checked_out: !!(ck && ck.checkout_at), paid_at: a.paid_at, pay_method: a.pay_method, pay_amount: a.paid_at ? a.pay_amount : null };
      out.assignment.crew_group = a.crew_group; out.assignment.team = teamOf(a);
      out.assignment.can_incident = !cfg.free_mode || a.role === 'lead' || a.team === 'medical';   // โหมดไม่เลือกจุด: แจ้งเหตุได้เฉพาะหัวหน้าจุดและทีมแพทย์
      if (cfg.free_mode) { const oc = q.openCk.get(a.id);
        Object.assign(out.assignment, { checked_in: !!oc, checked_out: !!(ck && ck.checkout_at), here: oc ? { point_id: oc.point_id, code: oc.code, name: oc.name, at: oc.at, distance_m: oc.distance_m } : null, history: q.history.all(a.id) });
        if (a.role === 'lead') out.team = oc ? q.hereNow.all(ev.id, oc.point_id) : []; }
      else if (a.role === 'lead' && a.point_id) out.team = q.people.all(ev.id, a.point_id); }
    return out;
  }

  async function api(req, res, url) {
    const p = url.pathname, m = req.method; let r;
    // ---- LINE callback (state จำงานไว้ในคุกกี้) ----
    if (p === '/api/crew/line/callback' && m === 'GET') {
      const st = verifyToken(cookies(req).ro_cstate || ''); const clear = 'ro_cstate=; Path=/api/crew; Max-Age=0';
      if (!st || st.k !== 'cstate' || st.s !== url.searchParams.get('state')) return redirect(res, '/', [clear]);
      const ev = q.ev.get(st.e), cfg = ev && q.cfg.get(ev.id); if (!cfg) return redirect(res, '/', [clear]);
      if (url.searchParams.get('error') || !url.searchParams.get('code')) return redirect(res, `/j/${ev.id}?line=cancel`, [clear]);
      let lp; try { lp = await lineProfile(lineCfg(cfg), url.searchParams.get('code')); } catch (e) { console.error('crew LINE:', e.message); return redirect(res, `/j/${ev.id}?line=error`, [clear]); }
      let u = q.byLine.get(lp.sub);
      if (u) q.updLine.run(lp.name, lp.picture, lp.friend, u.id);
      else { const cur = me(req);
        if (cur && !cur.line_user_id) { db.prepare("UPDATE users SET line_user_id=?, line_name=?, line_picture=?, line_friend=?, line_linked_at=datetime('now') WHERE id=?").run(lp.sub, lp.name, lp.picture, lp.friend, cur.id); u = q.user.get(cur.id); }
        else u = q.user.get(Number(q.insUser.run(lp.name || 'อาสา', null, lp.sub, lp.name, lp.picture, lp.friend).lastInsertRowid)); }
      return redirect(res, `/j/${ev.id}`, [clear, volCookie(req, u.id)]);
    }
    if (!(r = p.match(/^\/api\/crew\/(\d+)(\/.*)?$/))) return fail(res, 404, 'ไม่พบ');
    const ev = q.ev.get(Number(r[1])); if (!ev) return fail(res, 404, 'ไม่พบงาน');
    const sub = r[2] || '';
    // ---- ตั้งค่า (ผู้จัด) ----
    if (sub === '/setup') {
      const a = acc.accountOf(req); if (!a || !acc.canSeeEvent(a, ev.id)) return fail(res, 401, 'กรุณาเข้าสู่ระบบผู้จัด');
      if (m === 'GET') { const cfg = q.cfg.get(ev.id); const pts = q.points.all(ev.id);
        return json(res, 200, { event: { id: ev.id, name: ev.name, date: ev.date }, enabled: !!cfg, cfg: cfg || null, profiles: Object.keys({ ...process.env, ...ENV }).map((k) => (k.match(/^LINE_([A-Z0-9]+)_LOGIN_ID$/) || [])[1]).filter(Boolean),
          line: lineCfg(cfg) .on, points: pts, joined: db.prepare("SELECT COUNT(*) AS n FROM assignments WHERE event_id = ? AND source = 'walkup' AND status NOT IN ('cancelled','cancelled_late','organizer_cancelled')").get(ev.id).n,
          types: Object.fromEntries(db.prepare("SELECT COALESCE(crew_type, '') t, COUNT(*) n FROM assignments WHERE event_id = ? AND source = 'walkup' AND status NOT IN ('cancelled','cancelled_late','organizer_cancelled') GROUP BY t").all(ev.id).map((r) => [r.t, r.n])),
          groups: Object.fromEntries(db.prepare("SELECT COALESCE(crew_group, '') g, COUNT(*) n FROM assignments WHERE event_id = ? AND source = 'walkup' AND status NOT IN ('cancelled','cancelled_late','organizer_cancelled') GROUP BY g").all(ev.id).map((r) => [r.g, r.n])) }); }
      if (m === 'PUT') { if (!acc.can(a, 'team.manage') && !acc.can(a, 'plan.edit')) return fail(res, 403, 'ไม่มีสิทธิ์');
        const b = await readJson(req); if (!q.cfg.get(ev.id)) db.prepare('INSERT INTO crew_events (event_id, lead_code, kys) VALUES (?, ?, 0)').run(ev.id, String(Math.floor(1000 + Math.random() * 9000)));
        const c = q.cfg.get(ev.id);
        if (b.kys !== undefined) db.prepare('UPDATE crew_events SET kys=? WHERE event_id=?').run(b.kys ? 1 : 0, ev.id);
        if (b.phone_login !== undefined) db.prepare('UPDATE crew_events SET phone_login=? WHERE event_id=?').run(b.phone_login ? 1 : 0, ev.id);
        if (b.ask_unit !== undefined) db.prepare('UPDATE crew_events SET ask_unit=? WHERE event_id=?').run(b.ask_unit ? 1 : 0, ev.id);
        if (b.medic_on !== undefined) db.prepare('UPDATE crew_events SET medic_on=? WHERE event_id=?').run(b.medic_on ? 1 : 0, ev.id);
        if (b.route_on !== undefined) db.prepare('UPDATE crew_events SET route_on=? WHERE event_id=?').run(b.route_on ? 1 : 0, ev.id);
        if (b.staff_label !== undefined) db.prepare('UPDATE crew_events SET staff_label=? WHERE event_id=?').run(String(b.staff_label || '').trim().slice(0, 40) || null, ev.id);
        db.prepare('UPDATE crew_events SET free_mode=?, groups=?, ck_from=? WHERE event_id=?').run(b.free_mode === undefined ? c.free_mode : (b.free_mode ? 1 : 0), b.groups !== undefined ? String(b.groups || '').slice(0, 2000) : c.groups,
          b.ck_from !== undefined ? (/^\d{4}-\d{2}-\d{2}$/.test(b.ck_from) ? b.ck_from : null) : c.ck_from, ev.id);
        db.prepare('UPDATE crew_events SET open=?, line_profile=?, universities=?, lead_code=?, note=? WHERE event_id=?').run(b.open === undefined ? c.open : (b.open ? 1 : 0),
          b.line_profile !== undefined ? (String(b.line_profile || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '') || null) : c.line_profile,
          b.universities !== undefined ? String(b.universities || '').slice(0, 5000) : c.universities, b.lead_code !== undefined ? (String(b.lead_code || '').trim().slice(0, 12) || null) : c.lead_code,
          b.note !== undefined ? String(b.note || '').slice(0, 1000) : c.note, ev.id);
        return json(res, 200, { ok: true }); }
    }
    const cfg = q.cfg.get(ev.id); if (!cfg) return fail(res, 404, 'งานนี้ยังไม่เปิดลงทะเบียนหน้างาน');
    if (sub === '' && m === 'GET') return json(res, 200, state(ev, cfg, me(req)));
    if (sub === '/line/start' && m === 'GET') {
      const L = lineCfg(cfg); if (!L.on) return redirect(res, `/j/${ev.id}?line=off`);
      const s = crypto.randomBytes(12).toString('base64url');
      const q2 = new URLSearchParams({ response_type: 'code', client_id: L.id, redirect_uri: BASE() + '/api/crew/line/callback', state: s, scope: 'profile openid', bot_prompt: 'aggressive', nonce: crypto.randomBytes(8).toString('hex') });
      const loc = LINE_FAKE ? `/api/crew/line/callback?state=${s}&code=${encodeURIComponent('fake:' + (url.searchParams.get('sub') || 'U' + crypto.randomBytes(6).toString('hex')) + ':' + (url.searchParams.get('name') || 'น้องทดสอบ'))}` : 'https://access.line.me/oauth2/v2.1/authorize?' + q2;
      return redirect(res, loc, [`ro_cstate=${makeToken({ k: 'cstate', s, e: ev.id }, 1 / 96)}; Path=/api/crew; HttpOnly; SameSite=Lax; Max-Age=900${secure(req)}`]);
    }
    // ไม่มี LINE: ลงทะเบียนด้วยชื่อ + เบอร์ (สร้างบัญชีใหม่เท่านั้น — เบอร์ที่มีบัญชีแล้วต้องเข้าด้วย LINE หรือติดต่อโต๊ะลงทะเบียน)
    if (sub === '/phone' && m === 'POST') {
      if (cfg.phone_login === 0 && lineCfg(cfg).on) return fail(res, 403, 'งานนี้ลงทะเบียนด้วย LINE เท่านั้น');
      const b = await readJson(req); const name = String(b.name || '').trim().slice(0, 100), phone = normPhone(b.phone);
      if (name.length < 3) return fail(res, 400, 'กรอกชื่อ-นามสกุล'); if (!phone || phone.length < 9) return fail(res, 400, 'กรอกเบอร์โทรให้ครบ');
      if (q.byPhone.get(phone)) return fail(res, 409, 'เบอร์นี้มีบัญชีแล้ว กดเข้าด้วย LINE หรือติดต่อโต๊ะลงทะเบียน');
      const id = Number(q.insUser.run(name, phone, null, null, null, null).lastInsertRowid);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Set-Cookie': volCookie(req, id) }); return res.end(JSON.stringify({ ok: true }));
    }
    const u = me(req); if (!u) return fail(res, 401, 'ลงทะเบียนด้วย LINE ก่อน');
    if (sub === '/join' && m === 'POST') {
      if (!cfg.open) return fail(res, 403, 'ปิดลงทะเบียนแล้ว ติดต่อโต๊ะลงทะเบียน');
      const b = await readJson(req, 12e6);
      const name = String(b.name || '').trim().slice(0, 100), phone = normPhone(b.phone), uni = String(b.university || '').trim().slice(0, 120);
      if (name.length < 3) return fail(res, 400, 'กรอกชื่อ-นามสกุล'); if (!phone || phone.length < 9) return fail(res, 400, 'กรอกเบอร์โทรให้ครบ');
      const medicOk = !!cfg.free_mode && cfg.medic_on !== 0 && q.freePoints.all(ev.id, 'medical').length > 0;
      const routeOk = !!cfg.free_mode && cfg.route_on !== 0 && q.freePoints.all(ev.id, 'route').length > 0;
      const types = ['staff'].concat(cfg.kys === 1 ? ['kys'] : [], routeOk ? ['route'] : [], medicOk ? ['medic'] : []);
      const ctype = types.includes(b.crew_type) ? b.crew_type : (types.length === 1 ? 'staff' : null); if (!ctype) return fail(res, 400, 'เลือกประเภท: ' + types.map((t) => typeLabel(cfg, t)).join(' / '));
      if (!uni && cfg.ask_unit !== 0) return fail(res, 400, ctype === 'medic' ? 'กรอกหน่วยงาน / โรงพยาบาล' : 'เลือกมหาวิทยาลัย');
      if (!b.consent && !u.consent_at) return fail(res, 400, 'กรุณายอมรับการเก็บข้อมูล');
      const groups = groupsOf(cfg), group = groups.length ? (groups.find((g) => g.name === b.crew_group) || {}).name : null;
      if (groups.length && !group) return fail(res, 400, 'เลือกประเภทอาสาสมัคร');
      let cur = q.mine.get(ev.id, u.id);
      if (cfg.free_mode) {   // ไม่เลือกจุด: บันทึกข้อมูล + ประเภท แล้วไปเลือกจุดตอนเช็กอินที่หน้างาน
        db.exec('BEGIN');
        try {
          // รายชื่อที่ผู้จัดนำเข้าไว้ก่อน (พร้อมตำแหน่ง): เบอร์ตรง + บัญชีนั้นยังไม่ผูก LINE → ย้ายตำแหน่งนั้นมาเป็นของบัญชีนี้
          if (!cur && phone) {
            const pre = db.prepare("SELECT a.id FROM assignments a JOIN users x ON x.id = a.user_id WHERE a.event_id = ? AND x.phone = ? AND x.id <> ? AND x.line_user_id IS NULL AND a.status NOT IN ('cancelled','cancelled_late','organizer_cancelled') ORDER BY a.id LIMIT 1").get(ev.id, phone, u.id);
            if (pre) { db.prepare('UPDATE assignments SET user_id = ? WHERE id = ?').run(u.id, pre.id); cur = q.mine.get(ev.id, u.id); }
          }
          db.prepare("UPDATE users SET name=?, phone=?, unit=COALESCE(NULLIF(?, ''), unit), bank_name=COALESCE(?, bank_name), bank_account=COALESCE(?, bank_account), bank_holder=COALESCE(?, bank_holder), consent_at=COALESCE(consent_at, datetime('now')), consent_version=COALESCE(consent_version, '2026-11-02') WHERE id=?")
            .run(name, phone, uni, String(b.bank_name || '').trim().slice(0, 60) || null, String(b.bank_account || '').replace(/[^0-9-]/g, '').slice(0, 30) || null, String(b.bank_holder || '').trim().slice(0, 100) || null, u.id);
          const aid = cur ? cur.id : Number(q.insAssign.run(ev.id, u.id, null).lastInsertRowid);
          if (cur && q.openCk.get(cur.id) && teamOf(cur) !== ctTeam(ctype)) { db.exec('ROLLBACK'); return fail(res, 409, 'เช็กเอาต์ก่อน จึงเปลี่ยนประเภทได้'); }
          db.prepare('UPDATE assignments SET crew_type = ?, crew_group = ?, team = ? WHERE id = ?').run(ctype, group, ctTeam(ctype), aid);
          db.exec('COMMIT');
        } catch (e) { db.exec('ROLLBACK'); throw e; }
        try { if (b.avatar) saveUserFile(u.id, 'avatar', 'avatars', b.avatar); if (b.bank_qr) saveUserFile(u.id, 'bank_qr', 'bankqr', b.bank_qr); } catch (e) { return fail(res, 400, e.message); }
        try { pool.ensure(ev.id, u.id, true); } catch {}
        return json(res, 200, state(ev, cfg, q.user.get(u.id)));
      }
      const pt = q.points.all(ev.id).find((x) => x.id === Number(b.point_id)); if (!pt) return fail(res, 400, 'เลือกจุดน้ำ');
      const moving = !!(cur && cur.point_id !== pt.id);
      if (moving && q.lastCk.get(cur.id)) return fail(res, 409, 'เช็กอินแล้ว ย้ายจุดไม่ได้ ให้หัวหน้าจุดหรือผู้ควบคุมย้ายให้');
      if (moving && (cur.self_moves || 0) >= MAX_MOVES) return fail(res, 409, `ย้ายจุดเองครบ ${MAX_MOVES} ครั้งแล้ว ติดต่อหัวหน้าจุดหรือโต๊ะลงทะเบียนให้ย้ายให้`);
      if ((!cur || cur.point_id !== pt.id) && pt.taken >= pt.need_count) return fail(res, 409, `จุด ${pt.code} คนครบแล้ว เลือกจุดอื่น`);
      db.exec('BEGIN');
      try {
        db.prepare("UPDATE users SET name=?, phone=?, unit=COALESCE(NULLIF(?, ''), unit), bank_name=COALESCE(?, bank_name), bank_account=COALESCE(?, bank_account), bank_holder=COALESCE(?, bank_holder), consent_at=COALESCE(consent_at, datetime('now')), consent_version=COALESCE(consent_version, '2026-11-02') WHERE id=?")
          .run(name, phone, uni, String(b.bank_name || '').trim().slice(0, 60) || null, String(b.bank_account || '').replace(/[^0-9-]/g, '').slice(0, 30) || null, String(b.bank_holder || '').trim().slice(0, 100) || null, u.id);
        const aid = cur ? (q.setPoint.run(pt.id, cur.id), cur.id) : Number(q.insAssign.run(ev.id, u.id, pt.id).lastInsertRowid);
        if (moving) db.prepare('UPDATE assignments SET self_moves = self_moves + 1 WHERE id = ?').run(aid);
        db.prepare('UPDATE assignments SET crew_type = ? WHERE id = ?').run(ctype, aid);
        db.exec('COMMIT');
      } catch (e) { db.exec('ROLLBACK'); throw e; }
      try { if (b.avatar) saveUserFile(u.id, 'avatar', 'avatars', b.avatar); if (b.bank_qr) saveUserFile(u.id, 'bank_qr', 'bankqr', b.bank_qr); } catch (e) { return fail(res, 400, e.message); }
      try { pool.ensure(ev.id, u.id, true); } catch {}
      return json(res, 200, state(ev, cfg, q.user.get(u.id)));
    }
    if (sub === '/lead' && m === 'POST') {
      const b = await readJson(req); const a = q.mine.get(ev.id, u.id); if (!a || (!a.point_id && !cfg.free_mode)) return fail(res, 400, 'ลงทะเบียนเลือกจุดก่อน');
      if (!cfg.lead_code || String(b.code || '').trim() !== cfg.lead_code) return fail(res, 403, 'รหัสหัวหน้าจุดไม่ถูกต้อง');
      q.setRole.run('lead', a.id); return json(res, 200, state(ev, cfg, u));
    }
    // ---- โหมดไม่เลือกจุด: เช็กอิน/เช็กเอาต์ของเด็กเอง ----
    if (cfg.free_mode && sub === '/checkin' && m === 'POST') {
      const a = q.mine.get(ev.id, u.id); if (!a) return fail(res, 400, 'ลงทะเบียนก่อน');
      const w = freeWindow(ev, cfg); if (!w.open) return fail(res, 403, `เช็กอินได้ตั้งแต่ ${w.from} ถึง ${w.to_date} ${w.to} น.`);
      const b = await readJson(req, 8e6);
      const pt = q.freePoints.all(ev.id, teamOf(a)).find((x) => x.id === Number(b.point_id)); if (!pt) return fail(res, 400, 'เลือกจุด');
      const oc = q.openCk.get(a.id); if (oc && oc.point_id === pt.id) return fail(res, 400, `เช็กอินจุด ${pt.code} อยู่แล้ว`);
      const lat = Number(b.lat), lng = Number(b.lng);
      const r2 = freeCheckin(a, pt, { lat: Number.isFinite(lat) && b.lat != null ? lat : undefined, lng: Number.isFinite(lng) && b.lng != null ? lng : undefined, acc: Number(b.accuracy) || null, device: String(b.device || '').slice(0, 64), photo: b.photo });
      return json(res, 200, { ...state(ev, cfg, u), result: { point: pt.code, ...r2 } });
    }
    if (cfg.free_mode && sub === '/checkout' && m === 'POST') {
      const a = q.mine.get(ev.id, u.id); const oc = a && q.openCk.get(a.id); if (!oc) return fail(res, 400, 'ยังไม่ได้เช็กอิน');
      const b = await readJson(req); const lat = Number(b.lat), lng = Number(b.lng);
      q.closeCk.run(b.lat != null && Number.isFinite(lat) ? lat : null, b.lng != null && Number.isFinite(lng) ? lng : null, 'ok', null, oc.id); q.setStatus.run('done', a.id);
      return json(res, 200, state(ev, cfg, u));
    }
    // ---- หัวหน้าจุด (โหมดไม่เลือกจุด): ค้นชื่อเด็กทั้งงาน → เช็กอินแทนที่จุดที่หัวหน้าอยู่ ----
    if (cfg.free_mode && sub === '/lead/search' && m === 'GET') {
      const mineA = q.mine.get(ev.id, u.id); if (!mineA || mineA.role !== 'lead') return fail(res, 403, 'เฉพาะหัวหน้าจุด');
      const s2 = String(url.searchParams.get('q') || '').trim(); if (s2.length < 2) return json(res, 200, []);
      return json(res, 200, q.search.all(ev.id, `%${s2}%`, `%${s2.replace(/\D/g, '') || s2}%`));
    }
    if (cfg.free_mode && (r = sub.match(/^\/lead\/(\d+)\/(checkin|checkout)$/)) && m === 'POST') {
      const mineA = q.mine.get(ev.id, u.id); if (!mineA || mineA.role !== 'lead') return fail(res, 403, 'เฉพาะหัวหน้าจุด');
      const a = q.assignment.get(Number(r[1])); if (!a || a.event_id !== ev.id) return fail(res, 404, 'ไม่พบรายชื่อ');
      if (r[2] === 'checkin') { const here = q.openCk.get(mineA.id); if (!here) return fail(res, 400, 'หัวหน้าต้องเช็กอินจุดของตัวเองก่อน');
        const pt = q.anyPoint.get(ev.id, here.point_id); if (!pt) return fail(res, 400, 'ไม่พบจุด');
        if (pt.team !== teamOf(a)) return fail(res, 400, pt.team === 'medical' ? 'จุดนี้เป็นจุดทีมแพทย์ เช็กอินแทนได้เฉพาะทีมแพทย์' : 'คนนี้เป็นทีมแพทย์ เช็กอินได้เฉพาะจุดทีมแพทย์');
        const oc = q.openCk.get(a.id); if (oc && oc.point_id === pt.id) return fail(res, 400, 'เช็กอินจุดนี้อยู่แล้ว');
        freeCheckin(a, pt, { by: mineA.id }); }
      else { const oc = q.openCk.get(a.id); if (!oc) return fail(res, 400, 'ยังไม่ได้เช็กอิน'); q.closeCk.run(null, null, 'manual', 'หัวหน้า ' + u.name, oc.id); q.setStatus.run('done', a.id); }
      return json(res, 200, state(ev, cfg, u));
    }
    // ---- หัวหน้าจุด: เช็กอิน/เช็กเอาต์แทน คนในจุดตัวเอง ----
    if ((r = sub.match(/^\/lead\/(\d+)\/(checkin|checkout|undo)$/)) && m === 'POST') {
      const mineA = q.mine.get(ev.id, u.id); if (!mineA || mineA.role !== 'lead') return fail(res, 403, 'เฉพาะหัวหน้าจุด');
      const a = q.assignment.get(Number(r[1])); if (!a || a.event_id !== ev.id || a.point_id !== mineA.point_id) return fail(res, 404, 'ไม่ใช่คนในจุดของคุณ');
      const ck = q.lastCk.get(a.id); const by = 'หัวหน้า ' + u.name;
      if (r[2] === 'checkin') { if (ck) return fail(res, 400, 'เช็กอินแล้ว'); q.insCk.run(a.id, a.point_id, mineA.id); q.setStatus.run('checked_in', a.id); }
      if (r[2] === 'checkout') { if (!ck) return fail(res, 400, 'ยังไม่ได้เช็กอิน'); if (ck.checkout_at) return fail(res, 400, 'เช็กเอาต์แล้ว'); q.setCheckout.run(by, ck.id); q.setStatus.run('done', a.id); }
      if (r[2] === 'undo') { if (!ck || !ck.checkout_at) return fail(res, 400, 'ยังไม่ได้เช็กเอาต์'); q.undoCheckout.run(ck.id); q.setStatus.run('checked_in', a.id); }
      return json(res, 200, state(ev, cfg, u));
    }
    return fail(res, 404, 'ไม่พบ');
  }
  return { api };
};
