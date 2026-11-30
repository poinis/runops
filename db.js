'use strict';
// RunOps — ฐานข้อมูล SQLite ไฟล์เดียว (node:sqlite) + migration แบบรันซ้ำได้
const path = require('path');
const fs = require('fs');
const { DatabaseSync } = require('node:sqlite');

const DATA_DIR = path.join(__dirname, 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });
const db = new DatabaseSync(path.join(DATA_DIR, 'runops.db'));
db.exec('PRAGMA journal_mode = WAL');
db.exec('PRAGMA foreign_keys = ON');

db.exec(`CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT UNIQUE,
  name TEXT NOT NULL,
  date TEXT,                 -- YYYY-MM-DD
  venue TEXT,
  organizer TEXT,
  checkin_open TEXT,         -- HH:MM
  checkin_close TEXT,
  cancel_hours INTEGER NOT NULL DEFAULT 48,
  geo_radius_m INTEGER NOT NULL DEFAULT 150,
  auto_approve INTEGER NOT NULL DEFAULT 0,
  template TEXT NOT NULL DEFAULT 'full',
  status TEXT NOT NULL DEFAULT 'draft',   -- draft | open | live | done
  center_lng REAL, center_lat REAL, zoom REAL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
)`);

db.exec(`CREATE TABLE IF NOT EXISTS distances (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  name TEXT NOT NULL,        -- 2.5K / 5K / 10K
  km REAL,                   -- ระยะที่ประกาศ
  runners INTEGER NOT NULL DEFAULT 0,
  start_time TEXT,           -- HH:MM
  color TEXT,
  sort INTEGER NOT NULL DEFAULT 0,
  route_json TEXT,           -- {vertices:[[lng,lat]], coords:[[lng,lat]], snapped:bool}
  route_km REAL              -- ระยะที่วัดได้จากเส้นที่วาด
)`);

db.exec(`CREATE TABLE IF NOT EXISTS points (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  code TEXT,                 -- รหัสจุด 3 หลัก (ตำรวจ) หรือ W1/M1
  name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'traffic',  -- water|medical|traffic|baggage|finish|food|cheer|marshal|patrol|other
  team TEXT NOT NULL DEFAULT 'police',   -- police|course|volunteer|medical
  lng REAL, lat REAL,
  km_mark REAL,
  sector TEXT,
  need_count INTEGER NOT NULL DEFAULT 1,
  shift_start TEXT, shift_end TEXT,
  radius_m INTEGER,
  note TEXT,
  sort INTEGER NOT NULL DEFAULT 0
)`);
db.exec('CREATE INDEX IF NOT EXISTS idx_points_event ON points(event_id)');

// บุคคล (ใช้ซ้ำข้ามงาน): ตำรวจ ทีมเส้นทาง อาสา แพทย์ — เลขบัตรเก็บเป็น hash เท่านั้น (เฟสอาสาสมัคร)
db.exec(`CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  rank TEXT,                 -- ยศ / ตำแหน่ง
  unit TEXT,                 -- หน่วย / สังกัด
  phone TEXT,
  email TEXT,
  team TEXT,                 -- ทีมปกติ police|course|volunteer|medical
  nid_hash TEXT, nid_last4 TEXT,
  note TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
)`);
db.exec('CREATE INDEX IF NOT EXISTS idx_users_name ON users(name)');

// การมอบหมายคนลงจุดในงานหนึ่ง (point_id ว่าง = ยังไม่มีจุด)
db.exec(`CREATE TABLE IF NOT EXISTS assignments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  point_id INTEGER REFERENCES points(id) ON DELETE SET NULL,
  team TEXT NOT NULL DEFAULT 'police',
  role TEXT NOT NULL DEFAULT 'staff',     -- staff | lead (หัวหน้าทีม)
  status TEXT NOT NULL DEFAULT 'confirmed', -- applied|pending|confirmed|checked_in|done|cancelled|cancelled_late|organizer_cancelled|no_show
  shift_start TEXT, shift_end TEXT,
  note TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(event_id, user_id)
)`);
db.exec('CREATE INDEX IF NOT EXISTS idx_assign_event ON assignments(event_id)');
db.exec('CREATE INDEX IF NOT EXISTS idx_assign_point ON assignments(point_id)');

// เช็กอิน: เก็บเฉพาะตอนกด ไม่แทร็กต่อเนื่อง
db.exec(`CREATE TABLE IF NOT EXISTS checkins (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  assignment_id INTEGER NOT NULL REFERENCES assignments(id) ON DELETE CASCADE,
  point_id INTEGER REFERENCES points(id) ON DELETE SET NULL,
  at TEXT NOT NULL DEFAULT (datetime('now')),
  lat REAL, lng REAL, accuracy_m REAL,
  distance_m REAL,
  within_radius INTEGER NOT NULL DEFAULT 0,
  result TEXT NOT NULL,          -- ok | outside | manual
  device_id TEXT,
  by_assignment_id INTEGER,      -- กรณีหัวหน้าเช็กอินแทน
  confirmed_by INTEGER, confirmed_at TEXT,   -- หัวหน้ายืนยันกรณีนอกรัศมี
  checkout_at TEXT
)`);
db.exec('CREATE INDEX IF NOT EXISTS idx_checkins_assign ON checkins(assignment_id)');
// ---------- อาสาสมัครสมัครเอง (เฟส 2) ----------
function addCol(table, col, type) {
  if (!db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${type}`);
}
// users: บัญชีอาสา (login ด้วยเลขบัตร+รหัสผ่าน, อีเมลไว้รีเซ็ตรหัส)
addCol('users', 'password_hash', 'TEXT');
addCol('users', 'birth_year', 'INTEGER');
addCol('users', 'shirt_size', 'TEXT');
addCol('users', 'emergency_name', 'TEXT');
addCol('users', 'emergency_phone', 'TEXT');
addCol('users', 'consent_at', 'TEXT');
addCol('users', 'consent_version', 'TEXT');
addCol('users', 'reset_token', 'TEXT');
addCol('users', 'reset_expires', 'TEXT');
addCol('users', 'last_login', 'TEXT');
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_users_nid ON users(nid_hash) WHERE nid_hash IS NOT NULL');
// events: เปิดรับอาสาไหม + ข้อความแนะนำ + ค่าตอบแทน
addCol('events', 'volunteer_open', 'INTEGER NOT NULL DEFAULT 0');
addCol('events', 'volunteer_note', 'TEXT');
// จุดรวมตัวอาสา (งานอาสา): พิกัด + เวลา + รายละเอียด
addCol('events', 'meet_lng', 'REAL'); addCol('events', 'meet_lat', 'REAL'); addCol('events', 'meet_time', 'TEXT'); addCol('events', 'meet_note', 'TEXT');
// รูปโปรไฟล์อาสา (path ใต้ data/photos/avatars)
addCol('users', 'avatar', 'TEXT');
// QR รับเงิน (พร้อมเพย์/ธนาคาร) ให้ผู้จัดสแกนจ่าย · path ใต้ data/photos/bankqr
addCol('users', 'bank_qr', 'TEXT');
addCol('events', 'volunteer_pay', 'TEXT');
addCol('events', 'schedule', 'TEXT');
addCol('events', 'teams', 'TEXT');
// เช็กเอาต์ (เลิกงาน) เก็บในแถวเช็กอินล่าสุด: เวลา checkout_at มีอยู่แล้ว + พิกัด/ผล/เหตุผลออกก่อนเวลา
addCol('checkins', 'checkout_lat', 'REAL');
addCol('checkins', 'checkout_lng', 'REAL');
addCol('checkins', 'checkout_distance_m', 'REAL');
addCol('checkins', 'checkout_result', 'TEXT');   // ok | outside | nogps | manual
addCol('checkins', 'checkout_note', 'TEXT');
// LINE Login ของอาสา (OA 3210): userId ของ LINE ใต้ provider เดียวกับ OA · friend = เป็นเพื่อน OA แล้ว
addCol('users', 'line_user_id', 'TEXT');
addCol('users', 'line_linked_at', 'TEXT');
addCol('users', 'line_name', 'TEXT');
addCol('users', 'line_picture', 'TEXT');
addCol('users', 'line_friend', 'INTEGER');
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_users_line ON users(line_user_id) WHERE line_user_id IS NOT NULL');     // เหตุผลออกก่อนเวลา / หมายเหตุผู้ควบคุม      // JSON [{id,name,icon,color,unit}] ฝ่ายของงานนี้ (NULL = 4 ฝ่ายมาตรฐาน)   // กำหนดการวันงาน บรรทัดละ 'HH:MM รายการ' (ไทม์ไลน์หน้าผู้ควบคุม)
// points: เปิดให้อาสาเลือกไหม (ค่าตั้งต้น: จุดทีมอาสา)
addCol('points', 'open_volunteer', 'INTEGER NOT NULL DEFAULT 0');
db.exec("UPDATE points SET open_volunteer = 1 WHERE team = 'volunteer' AND open_volunteer = 0 AND NOT EXISTS (SELECT 1 FROM points p2 WHERE p2.open_volunteer = 1)");
// assignments: ที่มา/การยกเลิก/คะแนน
addCol('assignments', 'source', "TEXT NOT NULL DEFAULT 'import'");   // import | self
addCol('assignments', 'applied_at', 'TEXT');
addCol('assignments', 'approved_at', 'TEXT');
addCol('assignments', 'cancelled_at', 'TEXT');
addCol('assignments', 'cancel_reason', 'TEXT');
addCol('assignments', 'score', 'INTEGER');          // หัวหน้าให้คะแนน 1–5 หลังงาน
addCol('assignments', 'score_note', 'TEXT');
// ลำดับตำแหน่งที่อาสาอยากได้ (1–3) ต่อคำขอ
db.exec(`CREATE TABLE IF NOT EXISTS assignment_prefs (
  assignment_id INTEGER NOT NULL REFERENCES assignments(id) ON DELETE CASCADE,
  point_id INTEGER NOT NULL REFERENCES points(id) ON DELETE CASCADE,
  rank INTEGER NOT NULL,
  PRIMARY KEY (assignment_id, rank)
)`);

// ค่าสูตรตัวคำนวณต่องาน (ไม่มีแถว = ใช้ค่าตั้งต้นใน calc.js)
db.exec(`CREATE TABLE IF NOT EXISTS plan_params (
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  value REAL,
  PRIMARY KEY (event_id, key)
)`);

// รายงานเหตุจากหน้างาน (ทีมงานกดจากมือถือ → ผู้ควบคุมเห็นทันที)
db.exec(`CREATE TABLE IF NOT EXISTS incidents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  type TEXT NOT NULL,            -- injury | supply | traffic | equipment | lost | other
  note TEXT,
  photo TEXT,
  lat REAL, lng REAL, accuracy_m REAL,
  point_id INTEGER REFERENCES points(id) ON DELETE SET NULL,      -- จุดที่ผู้แจ้งประจำ/ใกล้สุด
  assignment_id INTEGER REFERENCES assignments(id) ON DELETE SET NULL,
  reporter TEXT,                 -- ชื่อผู้แจ้ง (เผื่อไม่ได้เลือกชื่อ)
  status TEXT NOT NULL DEFAULT 'new',   -- new | accepted | closed
  accepted_at TEXT, closed_at TEXT, resolution TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
)`);
db.exec('CREATE INDEX IF NOT EXISTS idx_incidents_event ON incidents(event_id, status)');

// migration: รูปถ่ายตอนเช็กอิน (path ใต้ data/photos)
if (!db.prepare('PRAGMA table_info(checkins)').all().some((c) => c.name === 'photo')) db.exec('ALTER TABLE checkins ADD COLUMN photo TEXT');

// มือถือเครื่องแรกที่เช็กอินผูกกับคน กันกดแทนกัน (ผู้ควบคุมปลดได้)
db.exec(`CREATE TABLE IF NOT EXISTS devices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  assignment_id INTEGER NOT NULL REFERENCES assignments(id) ON DELETE CASCADE,
  device_id TEXT NOT NULL,
  first_seen TEXT NOT NULL DEFAULT (datetime('now')),
  unbound_at TEXT
)`);
db.exec('CREATE INDEX IF NOT EXISTS idx_devices_assign ON devices(assignment_id)');
db.exec('CREATE INDEX IF NOT EXISTS idx_dist_event ON distances(event_id)');

// บัญชีรับเงินของอาสา + การจ่ายค่าตอบแทนต่องาน (ฝ่ายการเงินแนบสลิป)
addCol('users', 'bank_name', 'TEXT');
addCol('users', 'bank_account', 'TEXT');      // เลขบัญชี หรือพร้อมเพย์
addCol('users', 'bank_holder', 'TEXT');       // ชื่อบัญชี (ถ้าไม่ใช่ชื่อตัวเอง)
addCol('assignments', 'pay_amount', 'REAL');
addCol('assignments', 'paid_at', 'TEXT');
addCol('assignments', 'pay_slip', 'TEXT');    // path ใต้ data/photos เหมือนรูปเช็กอิน
addCol('assignments', 'pay_note', 'TEXT');
addCol('assignments', 'pay_method', 'TEXT');   // transfer | cash
addCol('assignments', 'paid_by', 'TEXT');
addCol('assignments', 'crew_type', 'TEXT');
addCol('assignments', 'crew_group', 'TEXT');   // ลงทะเบียนหน้างาน: ประเภทอาสา (ตามที่ตั้งใน crew_events.groups)
addCol('assignments', 'self_moves', 'INTEGER NOT NULL DEFAULT 0');   // เด็กย้ายจุดเองกี่ครั้ง (จำกัด 3)    // ลงทะเบียนหน้างาน: staff (ปกติ) | kys (กยส. ได้ใบรับรองชั่วโมงจากบริษัท)      // ชื่อคนกดบันทึกจ่าย

// ลิงก์ดูอย่างเดียว: แจกให้หัวหน้าทีม/ผู้บังคับบัญชาเปิดหน้านำเสนอ/ผู้ควบคุม/คำนวณ โดยไม่ต้องรหัสผู้จัด
// pages = JSON ['present','control','plan'] ; teams = JSON ['police',…] หรือ NULL = ทุกทีม
db.exec(`CREATE TABLE IF NOT EXISTS share_links (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  token TEXT NOT NULL UNIQUE,
  label TEXT NOT NULL,
  pages TEXT NOT NULL DEFAULT '["present"]',
  teams TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  revoked_at TEXT,
  last_used_at TEXT,
  uses INTEGER NOT NULL DEFAULT 0
)`);

// รายการของที่ต้องส่งถึงแต่ละจุดวันงาน (สร้างจากสูตรคำนวณ หรือเพิ่มเอง) + ติ๊กเมื่อส่งถึง
// สต็อกหน้าจุด (น้ำ/น้ำแข็ง/แก้ว) ที่คนประจำจุดแจ้ง: แถวล่าสุดต่อ (จุด, ของ) = สถานะปัจจุบัน · รถส่งของกดรับงาน/เติมแล้ว
db.exec(`CREATE TABLE IF NOT EXISTS stock_reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  point_id INTEGER NOT NULL REFERENCES points(id) ON DELETE CASCADE,
  item TEXT NOT NULL,                 -- water|ice|cups
  level TEXT NOT NULL,                -- ok|low|out
  by_name TEXT,
  source TEXT NOT NULL DEFAULT 'point', -- point|supply
  ack_at TEXT, ack_by TEXT,           -- รถส่งของรับงานแล้ว
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
)`);
db.exec('CREATE INDEX IF NOT EXISTS idx_stock_pt ON stock_reports(event_id, point_id, item, id)');
db.exec(`CREATE TABLE IF NOT EXISTS deliveries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  point_id INTEGER NOT NULL REFERENCES points(id) ON DELETE CASCADE,
  item TEXT NOT NULL,                 -- cups|water_l|elec_l|bottles|ice_kg|tables|tents|bins|bags|other:<ชื่อ>
  qty_plan REAL NOT NULL DEFAULT 0,
  qty_sent REAL,
  source TEXT NOT NULL DEFAULT 'calc', -- calc|manual
  delivered_at TEXT,
  delivered_by TEXT,
  note TEXT,
  UNIQUE(event_id, point_id, item)
)`);

// แลนด์มาร์กบนเส้นทาง (โชว์ในหน้านำเสนอ: หมุดรูป + การ์ด · โหมดเล่นเส้นทางหยุดโชว์ตามเวลา hold)
db.exec(`CREATE TABLE IF NOT EXISTS landmarks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  subtitle TEXT,
  detail TEXT,
  icon TEXT NOT NULL DEFAULT '📍',
  color TEXT NOT NULL DEFAULT '#7c3aed',
  lng REAL NOT NULL,
  lat REAL NOT NULL,
  photo TEXT,                -- path ใต้ data/photos (<event>/lm-<id>-<ts>.jpg)
  credit TEXT,
  credit_url TEXT,
  hold INTEGER NOT NULL DEFAULT 6,   -- วินาทีที่หยุดโชว์ระหว่างเล่นเส้นทาง
  play INTEGER NOT NULL DEFAULT 1,   -- 1 = หยุดโชว์ตอนเล่นเส้นทาง
  sort INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
)`);

// ---------- หลายบริษัทผู้จัด: บริษัท + บัญชีหลังบ้าน + งานผูกบริษัท (โควตางานต่อบริษัท) ----------
db.exec(`CREATE TABLE IF NOT EXISTS orgs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  tax_id TEXT,                              -- เลขทะเบียนนิติบุคคล 13 หลัก
  event_quota INTEGER NOT NULL DEFAULT 5,   -- จำนวนงานที่สร้างได้ (ผู้ดูแลระบบกำหนด)
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
)`);
db.exec(`CREATE TABLE IF NOT EXISTS accounts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  org_id INTEGER REFERENCES orgs(id) ON DELETE CASCADE,   -- NULL = ผู้ดูแลระบบ
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT,
  role TEXT NOT NULL,                       -- super | owner | planner | controller
  password_hash TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  last_login TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
)`);
addCol('events', 'org_id', 'INTEGER');
addCol('orgs', 'type', "TEXT NOT NULL DEFAULT 'organizer'");   // organizer = บริษัทผู้จัด (งานเต็ม) · volunteer = ทีมอาสา (งานอาสา + คลังอาสาของทีม)
addCol('events', 'linked_event_id', 'INTEGER');   // งานอาสาผูกกับงานเต็มของบริษัทผู้จัด
addCol('events', 'invite_code', 'TEXT');          // รหัสเชิญทีมอาสา (งานเต็ม)
addCol('points', 'linked_point_id', 'INTEGER');   // ตำแหน่งของงานอาสา → จุดในงานหลัก
addCol('events', 'kind', "TEXT NOT NULL DEFAULT 'full'");   // full = งานเต็ม (เส้นทาง/จุดทุกฝ่าย) · volunteer = งานอาสา (รับสมัคร+ตำแหน่ง+เช็กอิน) ไม่นับโควตา
addCol('accounts', 'can_money', 'INTEGER NOT NULL DEFAULT 0');   // เจ้าของเปิดให้เห็นบัญชีธนาคาร/ค่าตอบแทน (เช่น ผู้ดูแลอาสาที่โอนเงิน)
// คลังอาสาสมัครของบริษัท (อนุมัติครั้งเดียว ใช้ได้ทุกงานของบริษัท)
db.exec(`CREATE TABLE IF NOT EXISTS org_volunteers (
  org_id INTEGER NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'pending',   -- pending | approved | rejected
  tags TEXT, note TEXT,
  source TEXT,                              -- apply | import
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  approved_at TEXT, approved_by INTEGER,
  PRIMARY KEY (org_id, user_id)
)`);

// เชื่อม RunKup (runkup.js): งาน/บริษัท/บัญชีที่มาจาก RunKup ผูกด้วย ext_ref · events.source='runkup' ไม่นับโควตา
addCol('events', 'source', 'TEXT');
addCol('events', 'ext_ref', 'TEXT');
addCol('orgs', 'ext_ref', 'TEXT');
addCol('accounts', 'ext_ref', 'TEXT');
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS events_ext_ref_uq ON events(ext_ref) WHERE ext_ref IS NOT NULL');
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS orgs_ext_ref_uq ON orgs(ext_ref) WHERE ext_ref IS NOT NULL');
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS accounts_ext_ref_uq ON accounts(ext_ref) WHERE ext_ref IS NOT NULL');

module.exports = db;
