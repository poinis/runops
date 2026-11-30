'use strict';
// คลังอาสาสมัครของบริษัท: อาสาคนเดียวใช้ได้ทุกงานของบริษัท · อนุมัติเข้าคลังครั้งเดียว · แท็ก/หมายเหตุ/ประวัติทุกงาน
// สถานะ: pending (สมัครงานเองครั้งแรก รออนุมัติ) | approved | rejected (ไม่รับ → สมัครงานของบริษัทนี้ไม่ได้)
const db = require('./db');

const q = {
  // ดึงอาสาจากงานของบริษัทเข้าคลัง (ซ้ำได้ ไม่ทับของเดิม): ผู้จัดเพิ่ม/นำเข้า หรือเคยได้รับยืนยัน = อนุมัติแล้ว · สมัครเองแล้วยังรอ = pending
  sync: db.prepare(`INSERT OR IGNORE INTO org_volunteers (org_id, user_id, status, source, approved_at)
    SELECT e.org_id, a.user_id,
      CASE WHEN MAX(a.source != 'self' OR a.status IN ('confirmed','checked_in','done','no_show')) = 1 THEN 'approved' ELSE 'pending' END,
      CASE WHEN MAX(a.source = 'self') = 1 THEN 'apply' ELSE 'import' END,
      CASE WHEN MAX(a.source != 'self' OR a.status IN ('confirmed','checked_in','done','no_show')) = 1 THEN datetime('now') END
    FROM assignments a JOIN events e ON e.id = a.event_id
    WHERE e.org_id = ? AND a.team = 'volunteer' GROUP BY e.org_id, a.user_id`),
  list: db.prepare(`SELECT ov.user_id AS id, ov.status, ov.tags, ov.note, ov.source, ov.created_at, ov.approved_at,
      u.name, u.phone, u.email, u.nid_last4, u.birth_year, u.shirt_size, u.emergency_name, u.emergency_phone, CASE WHEN u.avatar IS NOT NULL THEN '/api/users/' || u.id || '/avatar?' || u.avatar ELSE u.line_picture END AS avatar_url, u.line_user_id IS NOT NULL AS line_linked, u.line_friend,
      u.bank_name, u.bank_account, u.bank_holder, u.bank_qr IS NOT NULL AS has_bank_qr,
      (SELECT COUNT(*) FROM assignments a JOIN events e ON e.id = a.event_id WHERE e.org_id = ov.org_id AND a.user_id = ov.user_id AND a.status NOT IN ('cancelled','organizer_cancelled')) AS n_events,
      (SELECT COUNT(*) FROM assignments a JOIN events e ON e.id = a.event_id WHERE e.org_id = ov.org_id AND a.user_id = ov.user_id AND (a.status IN ('checked_in','done') OR EXISTS (SELECT 1 FROM checkins c WHERE c.assignment_id = a.id))) AS n_came,
      (SELECT COUNT(*) FROM assignments a JOIN events e ON e.id = a.event_id WHERE e.org_id = ov.org_id AND a.user_id = ov.user_id AND a.status IN ('no_show','cancelled_late')) AS n_bad,
      (SELECT ROUND(AVG(a.score), 1) FROM assignments a JOIN events e ON e.id = a.event_id WHERE e.org_id = ov.org_id AND a.user_id = ov.user_id AND a.score IS NOT NULL) AS avg_score,
      (SELECT COALESCE(SUM(a.pay_amount), 0) FROM assignments a JOIN events e ON e.id = a.event_id WHERE e.org_id = ov.org_id AND a.user_id = ov.user_id AND a.paid_at IS NOT NULL) AS paid_total,
      (SELECT MAX(e.date) FROM assignments a JOIN events e ON e.id = a.event_id WHERE e.org_id = ov.org_id AND a.user_id = ov.user_id) AS last_date
    FROM org_volunteers ov JOIN users u ON u.id = ov.user_id WHERE ov.org_id = ? ORDER BY ov.status = 'pending' DESC, u.name`),
  history: db.prepare(`SELECT a.id, a.event_id, e.name AS event_name, e.date, a.status, a.score, a.score_note, a.pay_amount, a.paid_at, p.code AS point_code, p.name AS point_name,
      (SELECT MIN(at) FROM checkins c WHERE c.assignment_id = a.id) AS checked_at,
      (SELECT checkout_at FROM checkins c WHERE c.assignment_id = a.id ORDER BY c.id DESC LIMIT 1) AS checkout_at
    FROM assignments a JOIN events e ON e.id = a.event_id LEFT JOIN points p ON p.id = a.point_id
    WHERE e.org_id = ? AND a.user_id = ? ORDER BY e.date DESC, a.id DESC`),
  get: db.prepare('SELECT * FROM org_volunteers WHERE org_id = ? AND user_id = ?'),
  ins: db.prepare("INSERT OR IGNORE INTO org_volunteers (org_id, user_id, status, source, approved_at) VALUES (?,?,?,?, CASE WHEN ? = 'approved' THEN datetime('now') END)"),
  setStatus: db.prepare("UPDATE org_volunteers SET status = ?, approved_at = CASE WHEN ? = 'approved' THEN COALESCE(approved_at, datetime('now')) ELSE approved_at END, approved_by = COALESCE(?, approved_by) WHERE org_id = ? AND user_id = ?"),
  setInfo: db.prepare('UPDATE org_volunteers SET tags = ?, note = ? WHERE org_id = ? AND user_id = ?'),
  eventOrg: db.prepare('SELECT org_id FROM events WHERE id = ?'),
  // ---------- ผู้ดูแลระบบ: อาสาทั้งระบบ (สมัครเอง หรือเคยลงงานในฝ่ายอาสา) ----------
  all: db.prepare(`SELECT u.id, u.name, u.phone, u.email, u.nid_last4, u.birth_year, u.shirt_size, u.emergency_name, u.emergency_phone,
      CASE WHEN u.avatar IS NOT NULL THEN '/api/users/' || u.id || '/avatar?' || u.avatar ELSE u.line_picture END AS avatar_url, u.line_user_id IS NOT NULL AS line_linked, u.line_name, u.line_friend, u.consent_version, u.nid_hash IS NOT NULL AS registered, u.consent_at, u.last_login,
      u.bank_name, u.bank_account, u.bank_holder, u.bank_qr IS NOT NULL AS has_bank_qr,
      (SELECT MIN(created_at) FROM assignments a WHERE a.user_id = u.id) AS first_seen,
      (SELECT COUNT(*) FROM assignments a WHERE a.user_id = u.id AND a.status NOT IN ('cancelled','organizer_cancelled')) AS n_events,
      (SELECT COUNT(*) FROM assignments a WHERE a.user_id = u.id AND (a.status IN ('checked_in','done') OR EXISTS (SELECT 1 FROM checkins c WHERE c.assignment_id = a.id))) AS n_came,
      (SELECT COUNT(*) FROM assignments a WHERE a.user_id = u.id AND a.status IN ('no_show','cancelled_late')) AS n_bad,
      (SELECT ROUND(AVG(a.score), 1) FROM assignments a WHERE a.user_id = u.id AND a.score IS NOT NULL) AS avg_score,
      (SELECT MAX(e.date) FROM assignments a JOIN events e ON e.id = a.event_id WHERE a.user_id = u.id) AS last_date,
      (SELECT group_concat(o.id || ':' || ov.status || ':' || o.name, '|') FROM org_volunteers ov JOIN orgs o ON o.id = ov.org_id WHERE ov.user_id = u.id) AS orgs
    FROM users u WHERE u.nid_hash IS NOT NULL OR EXISTS (SELECT 1 FROM assignments a WHERE a.user_id = u.id AND a.team = 'volunteer') ORDER BY u.id DESC`),
  allHistory: db.prepare(`SELECT a.id, a.event_id, e.name AS event_name, e.date, o.name AS org_name, a.status, a.score, a.score_note, a.pay_amount, a.paid_at, p.code AS point_code, p.name AS point_name,
      (SELECT MIN(at) FROM checkins c WHERE c.assignment_id = a.id) AS checked_at,
      (SELECT checkout_at FROM checkins c WHERE c.assignment_id = a.id ORDER BY c.id DESC LIMIT 1) AS checkout_at
    FROM assignments a JOIN events e ON e.id = a.event_id LEFT JOIN orgs o ON o.id = e.org_id LEFT JOIN points p ON p.id = a.point_id
    WHERE a.user_id = ? ORDER BY e.date DESC, a.id DESC`),
  syncAll: db.prepare('SELECT id FROM orgs'),
};

const orgOfEvent = (eventId) => (q.eventOrg.get(eventId) || {}).org_id || null;
const statusIn = (orgId, userId) => { const r = orgId ? q.get.get(orgId, userId) : null; return r ? r.status : null; };
// เพิ่มเข้าคลัง (ถ้ายังไม่มี) · approved=true เมื่อผู้จัดเป็นคนเพิ่ม/อนุมัติ
function ensure(eventId, userId, approved) {
  const org = orgOfEvent(eventId); if (!org) return;
  const st = approved ? 'approved' : 'pending';
  q.ins.run(org, userId, st, approved ? 'import' : 'apply', st);
  if (approved && statusIn(org, userId) === 'pending') q.setStatus.run('approved', 'approved', null, org, userId);
}
const cleanTags = (s) => String(s || '').split(/[,\n]/).map((t) => t.trim()).filter(Boolean).slice(0, 12).map((t) => t.slice(0, 30)).join(', ') || null;

// ผู้ดูแลระบบเพิ่มอาสาเข้าคลังของบริษัท (อนุมัติเลย)
function addToOrg(orgId, userId) { q.ins.run(orgId, userId, 'approved', 'import', 'approved'); if (statusIn(orgId, userId) !== 'approved') q.setStatus.run('approved', 'approved', null, orgId, userId); }
module.exports = { q, orgOfEvent, statusIn, ensure, cleanTags, addToOrg,
  allList: () => { for (const o of q.syncAll.all()) q.sync.run(o.id); return q.all.all().map((r) => ({ ...r, orgs: (r.orgs || '').split('|').filter(Boolean).map((x) => { const [id, status, ...n] = x.split(':'); return { id: Number(id), status, name: n.join(':') }; }) })); },
  allHistory: (userId) => q.allHistory.all(userId),
  sync: (orgId) => { if (orgId) q.sync.run(orgId); },
  list: (orgId, money) => { q.sync.run(orgId); const rows = q.list.all(orgId); if (!money) for (const r of rows) { delete r.bank_name; delete r.bank_account; delete r.bank_holder; delete r.has_bank_qr; delete r.paid_total; } return rows; },
  history: (orgId, userId, money) => q.history.all(orgId, userId).map((r) => { if (!money) { delete r.pay_amount; delete r.paid_at; } return r; }),
  setStatus: (orgId, userId, status, by) => q.setStatus.run(status, status, by || null, orgId, userId).changes,
  setInfo: (orgId, userId, tags, note) => q.setInfo.run(cleanTags(tags), String(note || '').trim().slice(0, 500) || null, orgId, userId).changes,
};
