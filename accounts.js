'use strict';
// บัญชีผู้ใช้หลังบ้าน (หลายบริษัทผู้จัด) แบบสิทธิ์ย่อย:
//   super  = ผู้ดูแลระบบ (ไม่มีบริษัท) ทำได้ทุกอย่างทุกบริษัท
//   owner  = เจ้าของบริษัท ทำได้ทุกอย่างในบริษัท + จัดการทีมและบทบาท
//   member = สมาชิกบริษัท สิทธิ์ = รวมสิทธิ์ของทุกบทบาทที่ได้รับ (หนึ่งคนมีได้หลายบทบาท)
// บทบาทของแต่ละบริษัท (org_roles) เจ้าของตั้งชื่อ/ติ๊กสิทธิ์/เพิ่มใหม่ได้เอง · ทุกคนในบริษัทดูข้อมูลงานได้เสมอ
// ติดตั้งจาก server.js: const acc = require('./accounts')({ json, fail, readJson, makeToken, verifyToken, cookies, ENV })
const crypto = require('crypto');
const db = require('./db');

// สิทธิ์ย่อยที่ติ๊กให้บทบาทได้ (ลำดับ = ลำดับในตาราง)
const PERMS = [
  ['events.create', 'สร้างงานใหม่', 'นับรวมในโควตางานของบริษัท'],
  ['plan.edit', 'แก้แผนงาน', 'ข้อมูลงาน เส้นทาง จุดประจำการ แลนด์มาร์ก ฝ่าย กำหนดการ ของใช้ ลิงก์แชร์'],
  ['events.delete', 'ลบงาน', 'ลบงานทั้งงาน (กู้คืนไม่ได้)'],
  ['team.manage', 'จัดทีมงานในงาน', 'เพิ่ม/นำเข้ารายชื่อ ลงจุด อนุมัติใบสมัคร ให้คะแนน'],
  ['pool.view', 'ดูคลังอาสาสมัคร', 'รายชื่อและประวัติอาสาทุกงานของบริษัท'],
  ['pool.manage', 'จัดการคลังอาสาสมัคร', 'อนุมัติ/ไม่รับอาสาเข้าคลัง แท็ก หมายเหตุ'],
  ['control', 'คุมวันงาน', 'ยืนยันเช็กอิน เช็กอิน/เช็กเอาต์แทน รับแจ้งเหตุ ติ๊กส่งของ'],
  ['medic', 'ศูนย์แพทย์', 'ดูและสั่งทีมแพทย์ เคสบาดเจ็บ ข้อมูลสุขภาพนักวิ่ง (หน้า 🚑 ศูนย์แพทย์)'],
  ['money', 'ข้อมูลเงิน', 'บัญชีธนาคารอาสา ค่าตอบแทน สลิป ไฟล์โอนเงิน'],
];
const PERM_KEYS = PERMS.map((p) => p[0]);
const SCOPE = 'scope.volunteer';
const GRANT_KEYS = PERM_KEYS.filter((k) => k !== SCOPE);   // สิทธิ์แบบให้ (เจ้าของได้ครบ) · SCOPE เป็นข้อจำกัด ไม่ใช่สิทธิ์
const DEFAULT_ROLES = [
  ['planner', 'ทีมวางแผน', ['events.create', 'plan.edit', 'team.manage', 'pool.view']],
  ['volmgr', 'ผู้ดูแลอาสาสมัคร', ['team.manage', 'pool.view', 'pool.manage', 'control']],
  ['controller', 'ผู้ควบคุมวันงาน', ['control']],
];
// บทบาทเริ่มต้นของทีมอาสา (หน่วยแยกจากบริษัทผู้จัด)
const TEAM_ROLES = [
  ['volstaff', 'ผู้ช่วยดูแลอาสา', ['events.create', 'plan.edit', 'team.manage', 'pool.view', 'pool.manage', 'control']],
  ['volcheck', 'ผู้ดูแลจุดเช็กอิน', ['control', 'pool.view']],
];
const rolesFor = (type) => type === 'volunteer' ? TEAM_ROLES : DEFAULT_ROLES;
const hashPw = (pw) => { const salt = crypto.randomBytes(16); return salt.toString('hex') + ':' + crypto.scryptSync(String(pw), salt, 64).toString('hex'); };
function checkPw(pw, stored) {
  if (!stored || !stored.includes(':')) return false;
  const [s, h] = stored.split(':'); const d = crypto.scryptSync(String(pw || ''), Buffer.from(s, 'hex'), 64), k = Buffer.from(h, 'hex');
  return d.length === k.length && crypto.timingSafeEqual(d, k);
}
const pwTag = (hash) => crypto.createHash('sha256').update(String(hash)).digest('base64url').slice(0, 10);   // เปลี่ยนรหัส = token เก่าใช้ไม่ได้
const USERNAME = /^[a-z0-9][a-z0-9._-]{2,31}$/;
const jparse = (s, d) => { try { const v = JSON.parse(s); return v ?? d; } catch { return d; } };

// ---------- ตาราง/คอลัมน์ + ย้ายข้อมูลเดิม (บทบาทเดี่ยว planner/volmgr/controller → member + roles[]) ----------
db.exec(`CREATE TABLE IF NOT EXISTS org_roles (
  org_id INTEGER NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  key TEXT NOT NULL, name TEXT NOT NULL, perms TEXT NOT NULL DEFAULT '[]', sort INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (org_id, key)
)`);
if (!db.prepare('PRAGMA table_info(accounts)').all().some((c) => c.name === 'roles')) db.exec('ALTER TABLE accounts ADD COLUMN roles TEXT');
{
  const insR = db.prepare('INSERT OR IGNORE INTO org_roles (org_id, key, name, perms, sort) VALUES (?,?,?,?,?)');
  for (const o of db.prepare('SELECT id, type FROM orgs').all()) rolesFor(o.type).forEach(([k, n, p], i) => insR.run(o.id, k, n, JSON.stringify(p), i));
  // เลิกใช้: บทบาท 'ฝ่ายอาสาสมัคร' ในบริษัท + สิทธิ์ 'เห็นเฉพาะงานอาสา' (แทนด้วยทีมอาสาแยกหน่วย)
  db.exec("DELETE FROM org_roles WHERE key = 'volteam' AND NOT EXISTS (SELECT 1 FROM accounts a, json_each(a.roles) j WHERE a.org_id = org_roles.org_id AND j.value = 'volteam')");
  db.exec("UPDATE org_roles SET perms = (SELECT json_group_array(value) FROM json_each(org_roles.perms) WHERE value != 'scope.volunteer') WHERE perms LIKE '%scope.volunteer%'");
  db.exec("UPDATE accounts SET roles = json_array(role), role = 'member' WHERE role IN ('planner','volmgr','controller')");
  // can_money เดิม (สิทธิ์เงินรายคน) → ยังให้ผลอยู่ (ดู permsOf)
}

const q = {
  acct: db.prepare('SELECT * FROM accounts WHERE id = ?'),
  acctByName: db.prepare('SELECT * FROM accounts WHERE username = ? COLLATE NOCASE'),
  countAcct: db.prepare('SELECT COUNT(*) n FROM accounts'),
  org: db.prepare('SELECT * FROM orgs WHERE id = ?'),
  orgs: db.prepare(`SELECT o.*, (SELECT COUNT(*) FROM events e WHERE e.org_id = o.id AND e.kind = 'full' AND COALESCE(e.source, '') != 'runkup') AS used, (SELECT COUNT(*) FROM events e WHERE e.org_id = o.id AND e.kind = 'volunteer') AS n_vol,
      (SELECT COUNT(*) FROM accounts a WHERE a.org_id = o.id) AS n_users FROM orgs o ORDER BY o.id`),
  insOrg: db.prepare('INSERT INTO orgs (name, tax_id, event_quota, type) VALUES (?,?,?,?)'),
  updOrg: db.prepare('UPDATE orgs SET name=?, tax_id=?, event_quota=?, active=? WHERE id=?'),
  orgUsed: db.prepare("SELECT COUNT(*) n FROM events WHERE org_id = ? AND kind = 'full' AND COALESCE(source, '') != 'runkup'"),   // โควตานับเฉพาะงานเต็ม (งานจาก RunKup ไม่นับ — ADR-0004 ฝั่ง RunKup)
  orgUsers: db.prepare("SELECT id, org_id, username, name, role, roles, active, can_money, last_login, created_at FROM accounts WHERE org_id IS ? ORDER BY role = 'owner' DESC, username"),
  insAcct: db.prepare('INSERT INTO accounts (org_id, username, name, role, roles, password_hash) VALUES (?,?,?,?,?,?)'),
  updAcct: db.prepare('UPDATE accounts SET name=?, role=?, roles=?, active=? WHERE id=?'),
  setPw: db.prepare('UPDATE accounts SET password_hash=? WHERE id=?'),
  touch: db.prepare("UPDATE accounts SET last_login = datetime('now') WHERE id = ?"),
  orgEvents: db.prepare('SELECT id, name, date, status, org_id, kind, linked_event_id FROM events ORDER BY date DESC, id DESC'),
  setEventOrg: db.prepare('UPDATE events SET org_id = ? WHERE id = ?'),
  roles: db.prepare('SELECT key, name, perms, sort FROM org_roles WHERE org_id = ? ORDER BY sort, rowid'),
  role: db.prepare('SELECT * FROM org_roles WHERE org_id = ? AND key = ?'),
  insRole: db.prepare('INSERT INTO org_roles (org_id, key, name, perms, sort) VALUES (?,?,?,?,?)'),
  updRole: db.prepare('UPDATE org_roles SET name = ?, perms = ? WHERE org_id = ? AND key = ?'),
  delRole: db.prepare('DELETE FROM org_roles WHERE org_id = ? AND key = ?'),
  insDefRole: db.prepare('INSERT OR IGNORE INTO org_roles (org_id, key, name, perms, sort) VALUES (?,?,?,?,?)'),
  // หา event ของทรัพยากรใน path (ใช้ตรวจว่าเป็นงานของบริษัทตัวเองไหม)
  evOfPoint: db.prepare('SELECT event_id FROM points WHERE id = ?'),
  evOfDist: db.prepare('SELECT event_id FROM distances WHERE id = ?'),
  evOfLm: db.prepare('SELECT event_id FROM landmarks WHERE id = ?'),
  evOfDel: db.prepare('SELECT event_id FROM deliveries WHERE id = ?'),
  evOfInc: db.prepare('SELECT event_id FROM incidents WHERE id = ?'),
  evOfAsg: db.prepare('SELECT event_id FROM assignments WHERE id = ?'),
  evOfCk: db.prepare('SELECT a.event_id FROM checkins c JOIN assignments a ON a.id = c.assignment_id WHERE c.id = ?'),
  evOfLink: db.prepare('SELECT event_id FROM share_links WHERE id = ?'),
  eventOrg: db.prepare('SELECT org_id, kind FROM events WHERE id = ?'),
};
const ensureRoles = (orgId) => { const o = q.org.get(orgId); rolesFor(o && o.type).forEach(([k, n, p], i) => q.insDefRole.run(orgId, k, n, JSON.stringify(p), i)); };
const rolesOf = (orgId) => q.roles.all(orgId).map((r) => ({ key: r.key, name: r.name, perms: jparse(r.perms, []).filter((p) => PERM_KEYS.includes(p)) }));
// สิทธิ์จริงของบัญชี = รวมทุกบทบาท (+ can_money เดิม)
function permsOf(acct) {
  if (acct.role === 'super' || acct.role === 'owner') return new Set(GRANT_KEYS);
  const keys = jparse(acct.roles, []); const set = new Set();
  if (acct.org_id) for (const r of rolesOf(acct.org_id)) if (keys.includes(r.key)) r.perms.forEach((p) => { if (p !== SCOPE) set.add(p); });
  if (acct.can_money) set.add('money');
  return set;
}
// ขอบเขตการเห็นงาน: 'volunteer' เมื่อ "ทุก" บทบาทของคนนั้นติ๊กเห็นเฉพาะงานอาสา · เจ้าของ/ผู้ดูแล = 'all'
function scopeOf(acct) {
  if (acct.role === 'super' || acct.role === 'owner' || !acct.org_id) return 'all';
  const keys = jparse(acct.roles, []); const mine = rolesOf(acct.org_id).filter((r) => keys.includes(r.key));
  return mine.length && mine.every((r) => r.perms.includes(SCOPE)) ? 'volunteer' : 'all';
}

module.exports = (ctx) => {
  const { json, fail, readJson, makeToken, verifyToken, cookies } = ctx;
  const secure = (req) => req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';

  // บัญชีจาก cookie ro_admin · ระบบยังไม่มีบัญชีเลย (ก่อนสร้าง admin) → ใช้รหัสเดิมใน .env เป็น super ชั่วคราว
  function accountOf(req) {
    const t = verifyToken(cookies(req).ro_admin || ''); if (!t || t.k !== 'admin') return null;
    if (!Number.isInteger(t.a)) return null;   // คุกกี้แบบเก่า (รหัสเดียวก่อนมีบัญชี) → ให้เข้าระบบใหม่
    if (t.a === 0) return q.countAcct.get().n === 0 ? { id: 0, username: 'admin', name: 'ผู้ดูแลระบบ (รหัสเดิม)', role: 'super', org_id: null, org: null, legacy: true, perms: new Set(GRANT_KEYS), scope: 'all' } : null;
    const a = q.acct.get(t.a); if (!a || !a.active || t.h !== pwTag(a.password_hash)) return null;
    const org = a.org_id ? q.org.get(a.org_id) : null;
    if (a.role !== 'super' && (!org || !org.active)) return null;
    return { id: a.id, username: a.username, name: a.name, role: a.role, roles: jparse(a.roles, []), org_id: a.org_id, org, perms: permsOf(a), scope: scopeOf(a) };
  }
  const cookieFor = (req, a) => `ro_admin=${makeToken({ k: 'admin', a: a.id, h: a.id === 0 ? '' : pwTag(a.password_hash) }, 7)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${7 * 86400}${secure(req)}`;
  const can = (a, perm) => !!a && (a.role === 'super' || a.role === 'owner' || (a.perms && a.perms.has(perm)));

  // ---------- เข้าสู่ระบบ ----------
  const attempts = new Map();
  async function login(req, res, legacyVerify) {
    const ip = req.socket.remoteAddress || '?'; const la = attempts.get(ip) || { n: 0, until: 0 };
    if (la.until > Date.now()) return fail(res, 429, 'ผิดหลายครั้ง รอ 10 นาทีแล้วลองใหม่');
    const b = await readJson(req); const username = String(b.username || '').trim().toLowerCase();
    let a = null;
    if (q.countAcct.get().n === 0) { if (legacyVerify(b.password)) a = { id: 0 }; }   // ยังไม่มีบัญชี: รหัสเดิม
    else { const x = username ? q.acctByName.get(username) : null; if (x && x.active && checkPw(b.password, x.password_hash)) { const org = x.org_id ? q.org.get(x.org_id) : null; if (x.role === 'super' || (org && org.active)) a = x; } }
    if (!a) { la.n++; if (la.n >= 5) { la.n = 0; la.until = Date.now() + 10 * 60e3; } attempts.set(ip, la); return fail(res, 401, 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง'); }
    attempts.delete(ip); if (a.id) q.touch.run(a.id);
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Set-Cookie': cookieFor(req, a) });
    return res.end(JSON.stringify({ ok: true }));
  }

  // ---------- ตรวจสิทธิ์ทุกคำขอหลังบ้าน ----------
  function eventIdOf(path) {
    let r;
    if ((r = path.match(/^\/api\/events\/(\d+)/))) return Number(r[1]);
    if ((r = path.match(/^\/api\/(points|distances|landmarks|deliveries|incidents|assignments|checkins|links)\/(\d+)/))) {
      const st = { points: q.evOfPoint, distances: q.evOfDist, landmarks: q.evOfLm, deliveries: q.evOfDel, incidents: q.evOfInc, assignments: q.evOfAsg, checkins: q.evOfCk, links: q.evOfLink }[r[1]];
      const row = st.get(Number(r[2])); return row ? row.event_id : null;
    }
    return null;
  }
  const canSeeEvent = (a, eventId) => { if (!a) return false; if (a.role === 'super') return true; const e = q.eventOrg.get(eventId); if (!e) return true; return e.org_id === a.org_id && (a.scope !== 'volunteer' || e.kind === 'volunteer'); };
  const MONEY = /^\/api\/(assignments\/\d+\/(pay|slip)|events\/\d+\/payout\.csv)$/;
  const CONTROL = [/^\/api\/checkins\/\d+\/confirm$/, /^\/api\/assignments\/\d+\/(manual-checkin|manual-checkout|undo-checkout|unbind)$/, /^\/api\/incidents\/\d+\/(accept|close|reopen)$/, /^\/api\/deliveries\/\d+$/, /^\/api\/events\/\d+\/stock\/\d+\/(ack|refill)$/];
  const TEAM = [/^\/api\/events\/\d+\/staff(\/import|\/from-pool)?$/, /^\/api\/assignments\/\d+(\/(approve|reject|status|score))?$/];
  const DENY = { 'events.create': 'สร้างงาน', 'plan.edit': 'แก้แผนงาน', 'events.delete': 'ลบงาน', 'team.manage': 'จัดทีมงาน', 'pool.view': 'ดูคลังอาสาสมัคร', 'pool.manage': 'จัดการคลังอาสาสมัคร', control: 'คุมวันงาน', money: 'ดูข้อมูลเงิน' };
  const need = (a, perm) => can(a, perm) ? null : { code: 403, msg: `บัญชีนี้ไม่มีสิทธิ์${DENY[perm]} (เจ้าของบริษัทเพิ่มสิทธิ์ได้ที่หน้าบัญชี › บทบาท)` };
  // คืน null = ผ่าน · {code,msg} = ไม่ผ่าน
  function guard(a, method, path) {
    if (path.startsWith('/api/account/')) return null;
    if (path.startsWith('/api/admin/')) return a.role === 'super' ? null : { code: 403, msg: 'เฉพาะผู้ดูแลระบบ' };
    if (path.startsWith('/api/org/volunteers')) return need(a, method === 'GET' ? 'pool.view' : 'pool.manage') && (method === 'GET' ? need(a, 'pool.manage') : need(a, 'pool.manage'));
    if (path.startsWith('/api/org/')) return a.role === 'super' || a.role === 'owner' ? null : { code: 403, msg: 'เฉพาะเจ้าของบริษัท' };
    const eid = eventIdOf(path);
    if (eid != null && !canSeeEvent(a, eid)) return { code: 404, msg: 'ไม่พบงาน' };
    if (MONEY.test(path)) return need(a, 'money');
    if (method === 'GET') return null;   // ทุกคนในบริษัทดูข้อมูลงานได้
    if (path === '/api/events' && method === 'POST') return need(a, 'events.create');
    if (method === 'DELETE' && /^\/api\/events\/\d+$/.test(path)) return need(a, 'events.delete');
    if (CONTROL.some((re) => re.test(path))) return need(a, 'control');
    if (TEAM.some((re) => re.test(path))) return need(a, 'team.manage');
    return need(a, 'plan.edit');
  }
  const seesMoney = (a) => can(a, 'money');

  // ---------- โควตางาน ----------
  function orgForNewEvent(a, b) {
    if (a.role === 'super') { const org = q.org.get(Number(b.org_id)); if (!org) return { error: 'เลือกบริษัทก่อนสร้างงาน (เข้าบริษัทจากหน้าแรก แล้วกดสร้างงานในบริษัทนั้น)' };
      const kind = org.type === 'volunteer' ? 'volunteer' : 'full'; const used = q.orgUsed.get(org.id).n;
      return { org_id: org.id, kind, warn: kind === 'full' && used >= org.event_quota ? `เกินโควตา: บริษัทนี้ใช้ ${used + 1}/${org.event_quota} งาน` : null }; }
    const org = q.org.get(a.org_id);
    if (org.type === 'volunteer') return { org_id: a.org_id, kind: 'volunteer' };   // ทีมอาสา: สร้างได้เฉพาะงานอาสา ไม่นับโควตา
    if (b.kind === 'volunteer') return { error: 'งานอาสาสร้างโดยทีมอาสา แล้วผูกเข้างานนี้ด้วยรหัสเชิญ' };
    const used = q.orgUsed.get(a.org_id).n;
    if (used >= org.event_quota) return { error: `บริษัทนี้สร้างได้ ${org.event_quota} งาน ใช้ครบแล้ว ติดต่อผู้ดูแลระบบเพื่อเพิ่มโควตา` };
    return { org_id: a.org_id, kind: 'full' };
  }
  const roleNames = (orgId, keys) => { const all = orgId ? rolesOf(orgId) : []; return keys.map((k) => (all.find((r) => r.key === k) || {}).name).filter(Boolean); };
  const roleLabel = (a) => a.role === 'super' ? 'ผู้ดูแลระบบ' : a.role === 'owner' ? ((q.org.get(a.org_id) || {}).type === 'volunteer' ? 'หัวหน้าทีมอาสา' : 'เจ้าของบริษัท') : roleNames(a.org_id, a.roles || []).join(' · ') || 'ยังไม่มีบทบาท';
  const meInfo = (a) => { const org = a.org_id ? q.org.get(a.org_id) : null;
    return { id: a.id, username: a.username, name: a.name, role: a.role, role_th: roleLabel(a), roles: a.roles || [], perms: [...(a.perms || [])], scope: a.scope || 'all', legacy: !!a.legacy, can_money: seesMoney(a),
      org: org && { id: org.id, name: org.name, type: org.type, tax_id: org.tax_id, quota: org.event_quota, used: q.orgUsed.get(org.id).n } }; };

  // ---------- จัดการผู้ใช้/บทบาท (เจ้าของบริษัท: บริษัทตัวเอง · ผู้ดูแล: ?org=<id>) ----------
  function cleanUser(b, isNew, orgId) {
    const out = {};
    if (isNew) { out.username = String(b.username || '').trim().toLowerCase(); if (!USERNAME.test(out.username)) return 'ชื่อผู้ใช้ 3–32 ตัว a-z 0-9 . _ - (ขึ้นต้นด้วยตัวอักษรหรือตัวเลข)'; if (q.acctByName.get(out.username)) return 'ชื่อผู้ใช้นี้มีแล้ว'; }
    out.name = String(b.name || '').trim().slice(0, 80) || null;
    out.role = b.owner ? 'owner' : 'member';
    const valid = rolesOf(orgId).map((r) => r.key);
    out.roles = [...new Set((Array.isArray(b.roles) ? b.roles : []).map(String))].filter((k) => valid.includes(k));
    if (out.role === 'member' && !out.roles.length) return 'เลือกอย่างน้อย 1 บทบาท (หรือติ๊กเป็นเจ้าของบริษัท)';
    if (b.password !== undefined && b.password !== '') { if (String(b.password).length < 8) return 'รหัสผ่านอย่างน้อย 8 ตัว'; out.password = String(b.password); }
    else if (isNew) return 'ตั้งรหัสผ่าน (อย่างน้อย 8 ตัว)';
    out.active = b.active === false || b.active === 0 ? 0 : 1;
    return out;
  }
  const ownersLeft = (orgId, exceptId) => q.orgUsers.all(orgId).filter((u) => u.role === 'owner' && u.active && u.id !== exceptId).length;
  const userOut = (u) => ({ id: u.id, username: u.username, name: u.name, owner: u.role === 'owner', role: u.role, roles: jparse(u.roles, []), active: !!u.active, last_login: u.last_login, created_at: u.created_at });

  async function api(req, res, url, a) {
    const p = url.pathname; let r;
    if (p === '/api/account/me') return json(res, 200, meInfo(a));
    if (p === '/api/account/password' && req.method === 'POST') {
      if (!a.id) return fail(res, 400, 'สร้างบัญชีผู้ดูแลก่อน');
      const b = await readJson(req); const x = q.acct.get(a.id);
      if (!checkPw(b.current, x.password_hash)) return fail(res, 400, 'รหัสผ่านเดิมไม่ถูกต้อง');
      if (String(b.password || '').length < 8) return fail(res, 400, 'รหัสผ่านใหม่อย่างน้อย 8 ตัว');
      const h = hashPw(b.password); q.setPw.run(h, a.id);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Set-Cookie': cookieFor(req, { id: a.id, password_hash: h }) });
      return res.end('{"ok":true}');
    }
    const orgIdOf = () => a.role === 'super' ? (Number(url.searchParams.get('org')) || null) : a.org_id;
    if (p.startsWith('/api/org/') && !p.startsWith('/api/org/volunteers')) {
      const orgId = orgIdOf(); const org = orgId ? q.org.get(orgId) : null; if (!org) return fail(res, 400, 'เลือกบริษัท');
      ensureRoles(orgId);
      // ----- บทบาท -----
      if (p === '/api/org/roles' && req.method === 'GET') {
        const users = q.orgUsers.all(orgId).map(userOut);
        return json(res, 200, { org: { id: org.id, name: org.name, type: org.type, tax_id: org.tax_id, quota: org.event_quota, used: q.orgUsed.get(org.id).n }, perms: PERMS.map(([key, name, desc]) => ({ key, name, desc })),
          roles: rolesOf(orgId).map((x) => ({ ...x, n_users: users.filter((u) => u.roles.includes(x.key)).length })) });
      }
      const cleanRole = (b) => { const name = String(b.name || '').trim().slice(0, 40); if (!name) return 'ใส่ชื่อบทบาท'; return { name, perms: [...new Set((Array.isArray(b.perms) ? b.perms : []).filter((x) => PERM_KEYS.includes(x)))] }; };
      if (p === '/api/org/roles' && req.method === 'POST') {
        const v = cleanRole(await readJson(req)); if (typeof v === 'string') return fail(res, 400, v);
        const key = 'r' + crypto.randomBytes(4).toString('hex'); q.insRole.run(orgId, key, v.name, JSON.stringify(v.perms), 100);
        return json(res, 201, { key });
      }
      if ((r = p.match(/^\/api\/org\/roles\/([a-z0-9]+)$/))) {
        if (!q.role.get(orgId, r[1])) return fail(res, 404, 'ไม่พบบทบาท');
        if (req.method === 'PUT') { const v = cleanRole(await readJson(req)); if (typeof v === 'string') return fail(res, 400, v); q.updRole.run(v.name, JSON.stringify(v.perms), orgId, r[1]); return json(res, 200, { ok: true }); }
        if (req.method === 'DELETE') {
          if (q.orgUsers.all(orgId).some((u) => jparse(u.roles, []).includes(r[1]))) return fail(res, 400, 'ยังมีคนใช้บทบาทนี้ เอาบทบาทออกจากทุกคนก่อน');
          q.delRole.run(orgId, r[1]); return json(res, 200, { ok: true });
        }
      }
      // ----- ผู้ใช้ -----
      if (p === '/api/org/users' && req.method === 'GET') return json(res, 200, q.orgUsers.all(orgId).map(userOut));
      if (p === '/api/org/users' && req.method === 'POST') {
        const v = cleanUser(await readJson(req), true, orgId); if (typeof v === 'string') return fail(res, 400, v);
        const id = Number(q.insAcct.run(orgId, v.username, v.name, v.role, JSON.stringify(v.roles), hashPw(v.password)).lastInsertRowid);
        return json(res, 201, { id });
      }
      if ((r = p.match(/^\/api\/org\/users\/(\d+)$/)) && req.method === 'PUT') {
        const x = q.acct.get(Number(r[1])); if (!x || x.org_id !== orgId) return fail(res, 404, 'ไม่พบผู้ใช้');
        const b = await readJson(req);
        const v = cleanUser({ name: x.name, owner: x.role === 'owner', roles: jparse(x.roles, []), active: x.active, ...b }, false, orgId); if (typeof v === 'string') return fail(res, 400, v);
        if (x.role === 'owner' && (v.role !== 'owner' || !v.active) && ownersLeft(orgId, x.id) === 0) return fail(res, 400, 'บริษัทต้องมีเจ้าของอย่างน้อย 1 คน');
        if (x.id === a.id && (!v.active || v.role !== x.role)) return fail(res, 400, 'แก้สถานะเจ้าของ/ปิดบัญชีของตัวเองไม่ได้');
        q.updAcct.run(v.name, v.role, JSON.stringify(v.roles), v.active, x.id);
        if (v.password) q.setPw.run(hashPw(v.password), x.id);
        return json(res, 200, { ok: true });
      }
      return null;
    }
    // ---------- ผู้ดูแลระบบ ----------
    if (p === '/api/admin/orgs' && req.method === 'GET') return json(res, 200, { orgs: q.orgs.all(), events: q.orgEvents.all() });
    if (p === '/api/admin/orgs' && req.method === 'POST') {
      const b = await readJson(req); const name = String(b.name || '').trim().slice(0, 120); if (!name) return fail(res, 400, 'ใส่ชื่อบริษัท');
      const id = Number(q.insOrg.run(name, String(b.tax_id || '').replace(/\D/g, '').slice(0, 13) || null, b.type === 'volunteer' ? 0 : Math.max(0, parseInt(b.event_quota, 10) || 5), b.type === 'volunteer' ? 'volunteer' : 'organizer').lastInsertRowid);
      ensureRoles(id); return json(res, 201, { id });
    }
    if ((r = p.match(/^\/api\/admin\/orgs\/(\d+)$/)) && req.method === 'PUT') {
      const o = q.org.get(Number(r[1])); if (!o) return fail(res, 404, 'ไม่พบบริษัท');
      const b = await readJson(req);
      q.updOrg.run(String(b.name ?? o.name).trim().slice(0, 120) || o.name, b.tax_id !== undefined ? (String(b.tax_id).replace(/\D/g, '').slice(0, 13) || null) : o.tax_id,
        b.event_quota !== undefined ? Math.max(0, parseInt(b.event_quota, 10) || 0) : o.event_quota, b.active !== undefined ? (b.active ? 1 : 0) : o.active, o.id);
      return json(res, 200, { ok: true });
    }
    if ((r = p.match(/^\/api\/admin\/events\/(\d+)\/org$/)) && req.method === 'PUT') {
      const b = await readJson(req); if (!q.org.get(Number(b.org_id))) return fail(res, 404, 'ไม่พบบริษัท');
      q.setEventOrg.run(Number(b.org_id), Number(r[1])); return json(res, 200, { ok: true });
    }
    return null;   // ไม่ใช่ route ของโมดูลนี้
  }

  return { accountOf, login, guard, canSeeEvent, seesMoney, can, orgForNewEvent, meInfo, api, hashPw };
};
module.exports.hashPw = hashPw;
module.exports.pwTag = pwTag;
module.exports.ensureRoles = ensureRoles;
