// เช็กเอาต์แทนคนที่ยังค้างเช็กอินอยู่ตอนจบงาน (ผู้ใช้สั่ง) + บันทึกว่าใครลืมเช็กเอาต์
// ใช้: node scripts/forgot-checkout.js <eventId> [--dry] [--ids=876,...]
// - ทำเหมือนปุ่ม "เช็กเอาต์แทน" ในหน้าผู้ควบคุม: checkout_result='manual' + assignment → done
// - เวลาเช็กเอาต์ = ตอนรันสคริปต์ · หมายเหตุใน checkout_note ว่า "ลืมเช็กเอาต์"
// - รันซ้ำได้: คนที่เช็กเอาต์แล้วไม่ถูกทำซ้ำ
const { DatabaseSync } = require('node:sqlite');
const path = require('path');
const args = process.argv.slice(2);
const eventId = Number(args.find((a) => /^\d+$/.test(a)));
const DRY = args.includes('--dry');
const idsArg = (args.find((a) => a.startsWith('--ids=')) || '').slice(6);
const onlyIds = idsArg ? new Set(idsArg.split(',').map(Number)) : null;
if (!eventId) { console.error('ใช้: node scripts/forgot-checkout.js <eventId> [--dry] [--ids=..]'); process.exit(1); }

const db = new DatabaseSync(path.join(__dirname, '..', 'data', 'runops.db'));
const ev = db.prepare('SELECT id, name, date, status FROM events WHERE id = ?').get(eventId);
if (!ev) { console.error('ไม่พบงาน', eventId); process.exit(1); }

const th = new Date(Date.now() + 7 * 3600e3);
const stamp = `${th.getUTCDate()}/${th.getUTCMonth() + 1} ${String(th.getUTCHours()).padStart(2, '0')}:${String(th.getUTCMinutes()).padStart(2, '0')}`;
const NOTE = `ลืมเช็กเอาต์ · ผู้ควบคุมเช็กเอาต์แทน ${stamp}`;

// เช็กอินล่าสุดของแต่ละคนที่ยังไม่เช็กเอาต์
const rows = db.prepare(`SELECT a.id AS aid, c.id AS cid, u.name, u.phone, p.code, time(c.at, '+7 hours') AS t_in
  FROM assignments a JOIN users u ON u.id = a.user_id
  JOIN checkins c ON c.id = (SELECT id FROM checkins WHERE assignment_id = a.id ORDER BY id DESC LIMIT 1)
  LEFT JOIN points p ON p.id = c.point_id
  WHERE a.event_id = ? AND c.checkout_at IS NULL
  ORDER BY p.code, u.name`).all(eventId).filter((r) => !onlyIds || onlyIds.has(r.aid));

console.log(`${ev.name} (${ev.date}, ${ev.status})${DRY ? ' — DRY RUN ไม่บันทึก' : ''}`);
console.log(`จะเช็กเอาต์แทน ${rows.length} คน:`);
for (const r of rows) console.log(`  #${r.aid} ${r.code || '-'}  ${r.name}  ${r.phone || ''}  (เช็กอิน ${r.t_in})`);

const out = db.prepare("UPDATE checkins SET checkout_at = datetime('now'), checkout_result = 'manual', checkout_note = ? WHERE id = ? AND checkout_at IS NULL");
const done = db.prepare("UPDATE assignments SET status = 'done' WHERE id = ?");
db.exec('BEGIN');
try {
  for (const r of rows) { out.run(NOTE, r.cid); done.run(r.aid); }
  if (DRY) { db.exec('ROLLBACK'); console.log('ROLLBACK (dry)'); }
  else { db.exec('COMMIT'); console.log(`บันทึกแล้ว ${rows.length} คน · หมายเหตุ: "${NOTE}"`); }
} catch (e) { db.exec('ROLLBACK'); throw e; }
