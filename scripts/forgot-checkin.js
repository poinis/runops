// เช็กอินแทน "คนที่ลงทะเบียนผ่าน LINE แล้วแต่ลืมกดเช็กอิน" (ผู้ใช้สั่ง) + บันทึกว่าใครลืม
// ใช้: node scripts/forgot-checkin.js <eventId> [--dry] [--ids=814,856,...]
// - เลือกเฉพาะ assignment status=confirmed, ผูก LINE แล้ว (ลงทะเบียนจริง), มีจุดแล้ว, ยังไม่มีเช็กอินเลย
// - คนที่ยังไม่มีจุด → ข้ามและรายงาน (ไม่เดาจุดให้)
// - บันทึกเหมือนปุ่ม "เช็กอินแทน" ในหน้าผู้ควบคุม (result='manual') + ต่อท้าย assignments.note ว่า "ลืมเช็กอิน"
// - รันซ้ำได้: คนที่มีเช็กอินแล้วจะไม่ถูกทำซ้ำ
const { DatabaseSync } = require('node:sqlite');
const path = require('path');
const args = process.argv.slice(2);
const eventId = Number(args.find((a) => /^\d+$/.test(a)));
const DRY = args.includes('--dry');
const idsArg = (args.find((a) => a.startsWith('--ids=')) || '').slice(6);
const onlyIds = idsArg ? new Set(idsArg.split(',').map(Number)) : null;
if (!eventId) { console.error('ใช้: node scripts/forgot-checkin.js <eventId> [--dry] [--ids=..]'); process.exit(1); }

const db = new DatabaseSync(path.join(__dirname, '..', 'data', 'runops.db'));
const ev = db.prepare('SELECT id, name, date, status FROM events WHERE id = ?').get(eventId);
if (!ev) { console.error('ไม่พบงาน', eventId); process.exit(1); }

const th = new Date(Date.now() + 7 * 3600e3);
const stamp = `${th.getUTCDate()}/${th.getUTCMonth() + 1} ${String(th.getUTCHours()).padStart(2, '0')}:${String(th.getUTCMinutes()).padStart(2, '0')}`;
const NOTE = `ลืมเช็กอิน · ผู้ควบคุมเช็กอินแทน ${stamp}`;

const rows = db.prepare(`SELECT a.id, a.point_id, a.note, u.name, u.phone, p.code
  FROM assignments a JOIN users u ON u.id = a.user_id LEFT JOIN points p ON p.id = a.point_id
  WHERE a.event_id = ? AND a.status = 'confirmed' AND u.line_user_id IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM checkins c WHERE c.assignment_id = a.id)
  ORDER BY p.code, u.name`).all(eventId).filter((r) => !onlyIds || onlyIds.has(r.id));

const todo = rows.filter((r) => r.point_id), noPoint = rows.filter((r) => !r.point_id);
console.log(`${ev.name} (${ev.date}, ${ev.status})${DRY ? ' — DRY RUN ไม่บันทึก' : ''}`);
console.log(`จะเช็กอินแทน ${todo.length} คน:`);
for (const r of todo) console.log(`  #${r.id} ${r.code}  ${r.name}  ${r.phone || ''}`);
if (noPoint.length) { console.log(`ข้าม ${noPoint.length} คน (ยังไม่มีจุด — ต้องบอกว่าอยู่จุดไหน):`); for (const r of noPoint) console.log(`  #${r.id} ${r.name}  ${r.phone || ''}`); }

const ins = db.prepare("INSERT INTO checkins (assignment_id, point_id, within_radius, result) VALUES (?, ?, 1, 'manual')");
const st = db.prepare("UPDATE assignments SET status = 'checked_in', note = CASE WHEN note IS NULL OR note = '' THEN ? ELSE note || ' · ' || ? END WHERE id = ?");
db.exec('BEGIN');
try {
  for (const r of todo) { ins.run(r.id, r.point_id); st.run(NOTE, NOTE, r.id); }
  if (DRY) { db.exec('ROLLBACK'); console.log('ROLLBACK (dry)'); }
  else { db.exec('COMMIT'); console.log(`บันทึกแล้ว ${todo.length} คน · หมายเหตุ: "${NOTE}"`); }
} catch (e) { db.exec('ROLLBACK'); throw e; }
