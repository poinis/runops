'use strict';
// ตั้งบัญชีแรกของระบบหลายบริษัท (รันครั้งเดียว ซ้ำได้: มีแล้วข้าม)
//   echo '{"admin":{"username":"admin","password":"..."},"org":{"name":"...","tax_id":"...","quota":5},"owner":{"username":"owner","password":"..."}}' | node scripts/seed-accounts.js
// รหัสผ่านรับทาง stdin เท่านั้น (ไม่อยู่ใน repo/ไฟล์/ประวัติคำสั่ง) · งานที่ยังไม่มีบริษัทจะย้ายเข้าบริษัทนี้ทั้งหมด
const db = require('../db');
const { hashPw } = require('../accounts');

let raw = ''; process.stdin.on('data', (c) => { raw += c; }).on('end', () => {
  const cfg = JSON.parse(raw);
  db.exec('BEGIN');
  try {
    const get = (u) => db.prepare('SELECT id FROM accounts WHERE username = ? COLLATE NOCASE').get(u);
    if (cfg.admin && !get(cfg.admin.username)) { db.prepare("INSERT INTO accounts (org_id, username, name, role, password_hash) VALUES (NULL, ?, 'ผู้ดูแลระบบ', 'super', ?)").run(cfg.admin.username, hashPw(cfg.admin.password)); console.log('สร้างผู้ดูแลระบบ', cfg.admin.username); }
    else if (cfg.admin) console.log('มีผู้ดูแลระบบแล้ว', cfg.admin.username);
    let org = db.prepare('SELECT * FROM orgs WHERE tax_id = ? OR name = ?').get(cfg.org.tax_id || '-', cfg.org.name);
    if (!org) { const id = Number(db.prepare('INSERT INTO orgs (name, tax_id, event_quota) VALUES (?,?,?)').run(cfg.org.name, cfg.org.tax_id || null, cfg.org.quota ?? 5).lastInsertRowid); org = db.prepare('SELECT * FROM orgs WHERE id = ?').get(id); console.log('สร้างบริษัท', org.name, 'โควตา', org.event_quota, 'งาน'); }
    else console.log('มีบริษัทแล้ว', org.name);
    if (cfg.owner && !get(cfg.owner.username)) { db.prepare("INSERT INTO accounts (org_id, username, name, role, password_hash) VALUES (?, ?, ?, 'owner', ?)").run(org.id, cfg.owner.username, cfg.owner.name || cfg.org.name, hashPw(cfg.owner.password)); console.log('สร้างเจ้าของบริษัท', cfg.owner.username); }
    else if (cfg.owner) console.log('มีผู้ใช้แล้ว', cfg.owner.username);
    const moved = db.prepare('UPDATE events SET org_id = ? WHERE org_id IS NULL').run(org.id).changes;
    console.log('ย้ายงานที่ยังไม่มีบริษัทเข้า', org.name, moved, 'งาน');
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  for (const e of db.prepare('SELECT e.id, e.name, o.name org FROM events e LEFT JOIN orgs o ON o.id = e.org_id ORDER BY e.id').all()) console.log('  #' + e.id, e.name, '→', e.org || '(ไม่มีบริษัท)');
});
