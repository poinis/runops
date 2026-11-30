// เชื่อม RunKup (runkup.com) → RunOps — ดู ADR-0004 ใน repo RunKup
// 1) POST /api/integrations/runkup/sync  (server-to-server, body เซ็น HMAC ด้วย RUNKUP_SHARED_SECRET)
//    upsert บริษัท (1 ผู้สร้างงานใน RunKup = 1 บริษัท) + งาน (ext_ref runkup:<eventId>) + ระยะ + เส้นทาง (ใส่ครั้งเดียว ไม่ทับของที่แก้แล้ว)
// 2) GET /sso/runkup?t=<token>  (token อายุสั้น เซ็นด้วย secret เดียวกัน, nonce ใช้ครั้งเดียว)
//    สร้าง/ใช้บัญชีที่ผูก runkup:<runnerId>:<orgId> → organizer = owner, staff = member+controller → ตั้ง cookie แล้วพาเข้างาน
// งานจาก RunKup (events.source='runkup') ไม่นับโควตาบริษัท
const crypto = require('crypto');
const db = require('./db');
const { hashPw, pwTag, ensureRoles } = require('./accounts');

// คอลัมน์ source/ext_ref อยู่ใน db.js (ต้องมีก่อน accounts.js เตรียมคำสั่ง SQL)

const q = {
  orgByRef: db.prepare('SELECT * FROM orgs WHERE ext_ref = ?'),
  insOrg: db.prepare("INSERT INTO orgs (name, event_quota, type, ext_ref) VALUES (?, 0, 'organizer', ?)"),
  evByRef: db.prepare('SELECT * FROM events WHERE ext_ref = ?'),
  slugTaken: db.prepare('SELECT 1 FROM events WHERE slug = ?'),
  insEvent: db.prepare(`INSERT INTO events (slug, name, date, venue, organizer, checkin_open, checkin_close, center_lng, center_lat, zoom, org_id, kind, source, ext_ref)
    VALUES (?,?,?,?,?,?,?,?,?,?,?, 'full', 'runkup', ?)`),
  updEvent: db.prepare("UPDATE events SET name = ?, date = ?, venue = ?, organizer = ?, center_lng = COALESCE(center_lng, ?), center_lat = COALESCE(center_lat, ?), updated_at = datetime('now') WHERE id = ?"),
  dists: db.prepare('SELECT * FROM distances WHERE event_id = ? ORDER BY sort, id'),
  insDist: db.prepare('INSERT INTO distances (event_id, name, km, runners, start_time, color, sort) VALUES (?,?,?,?,?,?,?)'),
  updDist: db.prepare('UPDATE distances SET km = ?, runners = ?, start_time = COALESCE(start_time, ?) WHERE id = ?'),
  setRoute: db.prepare('UPDATE distances SET route_json = ?, route_km = ? WHERE id = ?'),
  acctByRef: db.prepare('SELECT * FROM accounts WHERE ext_ref = ?'),
  userTaken: db.prepare('SELECT 1 FROM accounts WHERE username = ? COLLATE NOCASE'),
  insAcct: db.prepare('INSERT INTO accounts (org_id, username, name, role, roles, password_hash, ext_ref) VALUES (?,?,?,?,?,?,?)'),
  setRole: db.prepare('UPDATE accounts SET role = ?, roles = ?, name = COALESCE(?, name) WHERE id = ?'),
  touch: db.prepare("UPDATE accounts SET last_login = datetime('now') WHERE id = ?"),
};

const COLORS = ['#e4572e', '#1e4fb8', '#17a398', '#f2a541', '#7b2d8b', '#3a3a3a'];
const slugify = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9ก-๙\s-]/g, '').trim().replace(/[\s_]+/g, '-').replace(/-+/g, '-').slice(0, 60);
function lineKm(c) {
  let d = 0; const R = 6371, r = Math.PI / 180;
  for (let i = 1; i < c.length; i++) { const [x1, y1] = c[i - 1], [x2, y2] = c[i]; const a = Math.sin(((y2 - y1) * r) / 2) ** 2 + Math.cos(y1 * r) * Math.cos(y2 * r) * Math.sin(((x2 - x1) * r) / 2) ** 2; d += 2 * R * Math.asin(Math.sqrt(a)); }
  return Math.round(d * 100) / 100;
}
const hhmm = (s) => (/^\d{2}:\d{2}$/.test(String(s || '')) ? String(s) : null);
const shift = (t, min) => { if (!t) return null; const [h, m] = t.split(':').map(Number); const x = Math.min(Math.max(h * 60 + m + min, 0), 23 * 60 + 59); return `${String(Math.floor(x / 60)).padStart(2, '0')}:${String(x % 60).padStart(2, '0')}`; };

module.exports = (ctx) => {
  const { json, fail, makeToken, ENV } = ctx;
  const SECRET = () => ENV.RUNKUP_SHARED_SECRET || process.env.RUNKUP_SHARED_SECRET || '';
  const hmac = (s) => crypto.createHmac('sha256', SECRET()).update(s).digest('hex');
  const same = (a, b) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

  async function readRaw(req, limit = 5e6) {
    let size = 0; const chunks = [];
    for await (const c of req) { size += c.length; if (size > limit) throw new Error('payload too large'); chunks.push(c); }
    return Buffer.concat(chunks).toString('utf8');
  }

  // ---------- 1) ซิงก์งาน ----------
  function upsert(b) {
    const ev = b.event || {}, org = b.organizer || {};
    if (!Number.isInteger(ev.id) || !String(ev.title || '').trim() || !Number.isInteger(org.runnerId)) throw Object.assign(new Error('ข้อมูลงานไม่ครบ'), { code: 400 });
    const orgRef = `runkup:${org.runnerId}`;
    let o = q.orgByRef.get(orgRef);
    let orgCreated = false;
    if (!o) {
      const id = Number(q.insOrg.run(String(org.orgName || org.name || 'ผู้จัดจาก RunKup').slice(0, 120), orgRef).lastInsertRowid);
      ensureRoles(id); o = { id }; orgCreated = true;
    }
    const ref = `runkup:${ev.id}`;
    const venue = [ev.venue, ev.province].filter(Boolean).join(', ').slice(0, 200) || null;
    const organizer = String(org.orgName || org.name || '').slice(0, 120) || null;
    const start = hhmm(ev.startTime);
    const route = b.route && Array.isArray(b.route.coords) && b.route.coords.length > 1 ? b.route.coords.filter((p) => Array.isArray(p) && p.length >= 2 && Number.isFinite(p[0]) && Number.isFinite(p[1])).map((p) => [p[0], p[1]]) : null;
    const center = route ? [(Math.min(...route.map((p) => p[0])) + Math.max(...route.map((p) => p[0]))) / 2, (Math.min(...route.map((p) => p[1])) + Math.max(...route.map((p) => p[1]))) / 2] : Number.isFinite(ev.lng) && Number.isFinite(ev.lat) ? [ev.lng, ev.lat] : [null, null];

    let e = q.evByRef.get(ref);
    let created = false;
    if (!e) {
      let slug = slugify(ev.title) || 'runkup'; const base = slug; let n = 2;
      while (q.slugTaken.get(slug)) slug = `${base}-${n++}`;
      const id = Number(q.insEvent.run(slug, String(ev.title).slice(0, 200), ev.date || null, venue, organizer, shift(start, -120), shift(start, 300), center[0], center[1], center[0] != null ? 14 : null, o.id, ref).lastInsertRowid);
      e = { id }; created = true;
    } else {
      q.updEvent.run(String(ev.title).slice(0, 200), ev.date || null, venue, organizer, center[0], center[1], e.id);
    }

    // ระยะ: ตามชื่อ (label) — มีแล้วอัปเดตระยะ/จำนวนนักวิ่ง ไม่มีก็เพิ่ม (ไม่ลบของที่ผู้จัดเพิ่มเองใน RunOps)
    const list = Array.isArray(b.distances) ? b.distances : [];
    let have = q.dists.all(e.id);
    list.forEach((d, i) => {
      const name = String(d.label || '').trim().slice(0, 40); if (!name) return;
      const km = Number(d.km) || null, runners = Math.max(0, Math.round(Number(d.runners) || 0)), st = hhmm(d.startTime) || start;
      const cur = have.find((x) => x.name === name);
      if (cur) q.updDist.run(km, runners, st, cur.id);
      else q.insDist.run(e.id, name, km, runners, st, COLORS[(have.length + i) % COLORS.length], have.length + i);
    });
    have = q.dists.all(e.id);

    // เส้นทาง: RunKup มีเส้นเดียวต่องาน → ใส่ให้ระยะที่ยาวใกล้เคียงสุด เฉพาะเมื่อระยะนั้นยังไม่มีเส้น
    let routeTo = null;
    if (route && have.length) {
      const total = (Number(b.route.distanceM) || lineKm(route) * 1000) * (Number(b.route.laps) || 1) / 1000;
      const target = have.reduce((best, d) => (best === null || Math.abs((d.km || 0) - total) < Math.abs((best.km || 0) - total) ? d : best), null);
      if (target && !target.route_json) {
        q.setRoute.run(JSON.stringify({ vertices: route, coords: route, snapped: false, source: 'runkup' }), lineKm(route), target.id);
        routeTo = target.name;
      }
    }
    return { eventId: e.id, orgId: o.id, created, orgCreated, routeTo };
  }

  async function api(req, res, url) {
    if (!SECRET()) return fail(res, 503, 'ยังไม่ได้ตั้ง RUNKUP_SHARED_SECRET');
    if (url.pathname !== '/api/integrations/runkup/sync' || req.method !== 'POST') return fail(res, 404, 'ไม่พบ');
    const raw = await readRaw(req);
    const ts = String(req.headers['x-runkup-timestamp'] || '');
    const sig = String(req.headers['x-runkup-signature'] || '');
    if (!/^\d{10,14}$/.test(ts) || Math.abs(Date.now() - Number(ts)) > 5 * 60_000) return fail(res, 401, 'timestamp ไม่ถูกต้อง');
    if (!same(sig, hmac(`${ts}.${raw}`))) return fail(res, 401, 'ลายเซ็นไม่ถูกต้อง');
    let b; try { b = JSON.parse(raw); } catch { return fail(res, 400, 'JSON ไม่ถูกต้อง'); }
    try { return json(res, 200, upsert(b)); } catch (e) { return fail(res, e.code || 500, e.message); }
  }

  // ---------- 2) SSO ----------
  const used = new Map();   // nonce → exp (กันใช้ token ซ้ำ)
  function page(res, code, msg) { res.writeHead(code, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><body style="font-family:system-ui;padding:2rem;max-width:32rem;margin:auto"><h1 style="font-size:1.3rem">เข้า RunOps ไม่สำเร็จ</h1><p>${msg}</p><p><a href="https://runkup.com">กลับไป RunKup</a></p>`); }

  function sso(req, res, url) {
    if (!SECRET()) return page(res, 503, 'ระบบยังไม่ได้เปิดการเชื่อม RunKup');
    const t = String(url.searchParams.get('t') || ''); const i = t.lastIndexOf('.');
    if (i < 0 || !same(t.slice(i + 1), hmac(t.slice(0, i)))) return page(res, 401, 'ลิงก์ไม่ถูกต้อง กดปุ่มห้องควบคุมใน RunKup อีกครั้ง');
    let p; try { p = JSON.parse(Buffer.from(t.slice(0, i), 'base64url').toString()); } catch { return page(res, 400, 'ลิงก์ไม่ถูกต้อง'); }
    const now = Date.now();
    for (const [k, exp] of used) if (exp < now) used.delete(k);
    if (!(p.exp > now)) return page(res, 401, 'ลิงก์หมดอายุ กดปุ่มห้องควบคุมใน RunKup อีกครั้ง');
    if (!p.nonce || used.has(p.nonce)) return page(res, 401, 'ลิงก์นี้ถูกใช้ไปแล้ว กดปุ่มห้องควบคุมใน RunKup อีกครั้ง');
    used.set(p.nonce, p.exp);
    if (!Number.isInteger(p.sub) || !Number.isInteger(p.ev) || !['organizer', 'staff'].includes(p.role)) return page(res, 400, 'ข้อมูลไม่ครบ');

    const ev = q.evByRef.get(`runkup:${p.ev}`);
    if (!ev || !ev.org_id) return page(res, 404, 'ยังไม่มีงานนี้ใน RunOps ให้ผู้จัดกดเปิดห้องควบคุมจาก RunKup ก่อน');
    const ref = `runkup:${p.sub}:${ev.org_id}`;
    const role = p.role === 'organizer' ? 'owner' : 'member';
    const roles = JSON.stringify(p.role === 'organizer' ? [] : ['controller']);
    const name = String(p.name || '').slice(0, 80) || null;
    let a = q.acctByRef.get(ref);
    if (!a) {
      let u = `rk${p.sub}-${ev.org_id}`; let n = 2; while (q.userTaken.get(u)) u = `rk${p.sub}-${ev.org_id}-${n++}`;
      const id = Number(q.insAcct.run(ev.org_id, u, name, role, roles, hashPw(crypto.randomBytes(24).toString('hex')), ref).lastInsertRowid);
      a = q.acctByRef.get(ref); void id;
    } else {
      if (!a.active) return page(res, 403, 'บัญชีนี้ถูกปิดใน RunOps ติดต่อเจ้าของบริษัทในระบบ RunOps');
      if (a.role !== role || (a.roles || '[]') !== roles) { q.setRole.run(role, roles, name, a.id); a = q.acctByRef.get(ref); }
    }
    q.touch.run(a.id);
    const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
    const cookie = `ro_admin=${makeToken({ k: 'admin', a: a.id, h: pwTag(a.password_hash) }, 7)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${7 * 86400}${secure}`;
    res.writeHead(302, { Location: p.role === 'organizer' ? `/e/${ev.id}` : `/e/${ev.id}/control`, 'Set-Cookie': cookie });
    return res.end();
  }

  return { api, sso, upsert };
};
