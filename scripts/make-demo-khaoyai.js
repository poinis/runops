'use strict';
// สร้างงานเดโม "Khao Yai Trail Run 2026" (งานสมมติ เส้นทางจริงในอุทยาน) พร้อมเส้นทาง จุด ทีมงาน กำหนดการ รายการส่งของ
//   node scripts/make-demo-khaoyai.js [--replace] [--people]   (--replace = ลบงานเดโมชื่อเดียวกันก่อน · --people = ใส่ชื่อทีมงานสมมติ)
// เส้นทาง: 15K วงรอบ เขาร่ม → ลงใต้ผ่านโป่งทุ่งกวาง กลับตัวก่อนทางไปด่านปราจีนฯ → ลำตะคอง → กลับตัวผากล้วยไม้ → กลับเขาร่ม
//   5K/2K ไป-กลับทางใต้ กลับตัวที่ 2.5 / 1.0 กม. (Valhalla pedestrian; พิกัดจุดอ้างอิงจาก OSM)
const db = require('../db');
const calc = require('../calc');
const REPLACE = process.argv.includes('--replace');
const NAME = 'Khao Yai Trail Run 2026 (เดโม)';
const START = [101.372925, 14.43336];   // ลานกางเต็นท์จุดชมวิวเขาร่ม
const SOUTH = { lat: 14.4073, lon: 101.3714 };   // จุดกลับตัว 15K ทางใต้ (เลยโป่งทุ่งกวาง ก่อนทางแยกไปด่านปราจีนบุรี)
const LAM = [101.38727, 14.42322];               // ลานกางเต็นท์ลำตะคอง (OSM)
const PHA = { lat: 14.43136, lon: 101.40042 };   // จุดกลับตัว 15K ลานกางเต็นท์ผากล้วยไม้ (OSM)
const PONG = [101.37121, 14.42053];              // โป่งทุ่งกวาง (OSM)

const R = 6371;
const segKm = (a, b) => { const r = Math.PI / 180, dLat = (b[1] - a[1]) * r, dLng = (b[0] - a[0]) * r; const s = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * r) * Math.cos(b[1] * r) * Math.sin(dLng / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(s)); };
function decode6(str) { let i = 0, lat = 0, lng = 0; const out = []; while (i < str.length) { let b, sh = 0, res = 0; do { b = str.charCodeAt(i++) - 63; res |= (b & 0x1f) << sh; sh += 5; } while (b >= 0x20); lat += (res & 1) ? ~(res >> 1) : (res >> 1); sh = 0; res = 0; do { b = str.charCodeAt(i++) - 63; res |= (b & 0x1f) << sh; sh += 5; } while (b >= 0x20); lng += (res & 1) ? ~(res >> 1) : (res >> 1); out.push([lng / 1e6, lat / 1e6]); } return out; }
function cutAt(coords, km) { const out = [coords[0]]; let acc = 0; for (let i = 1; i < coords.length; i++) { const d = segKm(coords[i - 1], coords[i]); if (acc + d >= km) { const t = (km - acc) / d; out.push([coords[i - 1][0] + (coords[i][0] - coords[i - 1][0]) * t, coords[i - 1][1] + (coords[i][1] - coords[i - 1][1]) * t]); return out; } acc += d; out.push(coords[i]); } return out; }
const outBack = (c) => c.concat(c.slice(0, -1).reverse());
const lineKm = (c) => c.reduce((s, p, i) => (i ? s + segKm(c[i - 1], p) : 0), 0);
const atKm = (c, km) => cutAt(c, km).slice(-1)[0];
const r6 = (c) => c.map((p) => [+p[0].toFixed(6), +p[1].toFixed(6)]);

// ---------- รายชื่อเดโม (สุ่มจากคลังชื่อไทย) ----------
let seed = 20261101; const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
const pick = (a) => a[Math.floor(rnd() * a.length)];
const FIRST_M = ['สมชาย', 'วีระ', 'ประสิทธิ์', 'ธนกร', 'อนุชา', 'ณัฐพล', 'กิตติ', 'ศักดิ์ชัย', 'พงษ์ศักดิ์', 'เอกชัย', 'ภาณุ', 'ชัยวัฒน์', 'สุรศักดิ์', 'ปิยะ', 'จักรพงษ์', 'ธีรพล', 'อภิชาติ', 'มานพ', 'วิชัย', 'สุรเดช'];
const FIRST_F = ['สุภาพร', 'กานต์ธิดา', 'พิมพ์ชนก', 'วราภรณ์', 'นภัสสร', 'ชลธิชา', 'อรทัย', 'ปวีณา', 'ศิริพร', 'จิราพร', 'ณิชา', 'เบญจมาศ', 'รัตนา', 'กมลวรรณ', 'ธัญญา', 'พรทิพย์', 'สุนิสา', 'อัญชลี', 'มณีรัตน์', 'วันวิสา'];
const LAST = ['ศรีสุข', 'แก้วมณี', 'บุญมา', 'ทองดี', 'พงษ์พันธ์', 'จันทร์เพ็ญ', 'สุขสวัสดิ์', 'รักษาดี', 'วงศ์ใหญ่', 'ปานทอง', 'มั่นคง', 'ใจดี', 'เพชรรัตน์', 'คำแก้ว', 'สายทอง', 'นาคพันธ์', 'อินทร์แก้ว', 'ศิริวัฒน์', 'ธรรมรักษ์', 'บัวทอง', 'กาญจนา', 'โพธิ์ทอง', 'ชูเกียรติ', 'สมบูรณ์', 'พูลสวัสดิ์'];
const phone = () => '0' + pick(['8', '9', '6']) + String(Math.floor(rnd() * 1e8)).padStart(8, '0');
const person = (team) => { const male = team === 'police' ? rnd() < 0.85 : rnd() < 0.5; return { name: `${pick(male ? FIRST_M : FIRST_F)} ${pick(LAST)}`, phone: phone(), team }; };
const RANK_P = ['ร.ต.อ.', 'ร.ต.ท.', 'ส.ต.อ.', 'ส.ต.ท.', 'ด.ต.', 'จ.ส.ต.'];

// ---------- 1) งาน ----------
if (REPLACE) { const old = db.prepare('SELECT id FROM events WHERE name = ?').all(NAME); for (const o of old) { db.prepare('DELETE FROM events WHERE id = ?').run(o.id); console.log('ลบงานเดโมเดิม', o.id); } }
if (db.prepare('SELECT id FROM events WHERE name = ?').get(NAME)) { console.error('มีงานนี้แล้ว ใช้ --replace'); process.exit(1); }

(async () => {
  // เส้นทางหลักจาก Valhalla (เดินเท้า) → ตัดระยะ
  const S0 = { lat: START[1], lon: START[0] };
  const q = { locations: [S0, SOUTH, { lat: LAM[1], lon: LAM[0] }, PHA, { lat: LAM[1], lon: LAM[0] }, S0], costing: 'pedestrian', units: 'kilometers' };
  const res = await fetch('https://valhalla1.openstreetmap.de/route', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(q) }).then((x) => x.json());
  if (!res.trip) throw new Error('Valhalla: ' + JSON.stringify(res).slice(0, 200));
  const legs = res.trip.legs.map((l) => decode6(l.shape));
  // ปรับให้ครบ 15.0 กม. พอดี: ตัดปลายช่วงไป-กลับผากล้วยไม้ (ขา 2 ไป / ขา 3 กลับ) ให้สั้นลงเท่า ๆ กัน
  const over = legs.reduce((a, l) => a + lineKm(l), 0) - 15.0;
  if (over > 0) { legs[2] = cutAt(legs[2], lineKm(legs[2]) - over / 2); legs[3] = legs[2].slice().reverse(); }
  const loop = legs.flat();
  const kmSouth = lineKm(legs[0]), kmPha = legs.slice(0, 3).reduce((a, l) => a + lineKm(l), 0);
  const south = legs[0];   // ขาใต้ (ใช้ทำ 5K/2K ไป-กลับ)
  console.log('15K วงรอบ', lineKm(loop).toFixed(2), 'กม.', loop.length, 'จุด · กลับตัวใต้ กม.', kmSouth.toFixed(2), '· ผากล้วยไม้ กม.', kmPha.toFixed(2));
  const routes = { '15K': loop, '5K': outBack(cutAt(south, 2.5)), '2K': outBack(cutAt(south, 1.0)) };
  // ระยะบนเส้น 15K ของจุดอ้างอิง (ใกล้สุด)
  const nearKm = (pt) => { let best = { d: 1e9, km: 0 }, acc = 0; for (let i = 1; i < loop.length; i++) { acc += segKm(loop[i - 1], loop[i]); const d = segKm(loop[i], pt); if (d < best.d) best = { d, km: acc }; } return best.km; };
  const kmLam = nearKm(LAM), kmPong = nearKm(PONG);
  const r1 = (x) => Math.round(x * 10) / 10;
  console.log('ลำตะคอง กม.', kmLam.toFixed(2), '· โป่งทุ่งกวาง กม.', kmPong.toFixed(2));

  db.exec('BEGIN');
  try {
    const ev = db.prepare(`INSERT INTO events (slug,name,date,venue,organizer,checkin_open,checkin_close,cancel_hours,geo_radius_m,auto_approve,template,status,center_lng,center_lat,zoom,volunteer_open,volunteer_note,volunteer_pay,schedule)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run('khaoyai-demo', NAME, '2026-11-01', 'ลานกางเต็นท์จุดชมวิวเขาร่ม อุทยานแห่งชาติเขาใหญ่ อ.ปากช่อง จ.นครราชสีมา', 'ชมรมวิ่งตัวอย่าง (เดโม)',
      '04:00', '09:30', 48, 150, 0, 'full', 'draft', START[0], START[1], 13.6, 1, 'รายงานตัว 04:00 น. ที่ลานกางเต็นท์เขาร่ม รับเสื้อสตาฟ อาหารเช้า และไฟฉาย (ในอุทยานมืดและเย็น เตรียมเสื้อกันหนาว)', '600 บาท + เสื้อ + อาหาร 2 มื้อ (โอนภายใน 7 วันหลังงาน)',
      '04:00 ทีมงานเข้าจุด\n05:00 เปิดรับฝากสัมภาระ\n05:40 พิธีเปิด\n06:00 ปล่อยตัว 15K Super Minimarathon\n06:10 ปล่อยตัว 5K Family Run\n06:20 ปล่อยตัว 2K เดินเพื่อการกุศล\n08:00 Cut off 5K/2K\n09:00 Cut off 15K\n09:30 มอบรางวัล · เก็บจุด');
    const eid = Number(ev.lastInsertRowid);
    const DIST = [['15K', 15, 1200, '06:00', '#d23b3b'], ['5K', 5, 850, '06:10', '#6d28d9'], ['2K', 2, 450, '06:20', '#ca8a04']];
    DIST.forEach(([name, km, runners, st, color], i) => { const c = r6(routes[name]); db.prepare('INSERT INTO distances (event_id,name,km,runners,start_time,color,sort,route_json,route_km) VALUES (?,?,?,?,?,?,?,?,?)').run(eid, name, km, runners, st, color, i, JSON.stringify({ vertices: c, coords: c, snapped: true }), Math.round(lineKm(c) * 1000) / 1000); });

    // ---------- 2) จุดประจำการ (วางบนเส้น 15K; ช่วงใต้ใช้ร่วมกับ 5K/2K) ----------
    const C = routes['15K'];
    const insP = db.prepare('INSERT INTO points (event_id,code,name,kind,team,lng,lat,km_mark,need_count,shift_start,shift_end,note,sort,open_volunteer) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
    const pts = [];
    const add = (code, name, kind, team, pt, km, need, shift, note, sort) => { const r = insP.run(eid, code, name, kind, team, +pt[0].toFixed(6), +pt[1].toFixed(6), km, need, shift[0], shift[1], note, sort, team === 'volunteer' ? 1 : 0); pts.push({ id: Number(r.lastInsertRowid), code, team, need }); };
    add('F1', 'ปล่อยตัว / เส้นชัย ลานกางเต็นท์เขาร่ม', 'finish', 'volunteer', START, 0, 8, ['04:00', '10:00'], 'โต๊ะรับฝากของ 4 ตัว · เต็นท์ 4 · ซุ้มอาหารหลังเส้นชัย', 1);
    add('B1', 'รับฝากสัมภาระ', 'baggage', 'volunteer', atKm(C, 0.08), 0.1, 6, ['04:30', '09:30'], 'ถุงฝาก 1,000 ใบ ติดเบอร์บิบ', 2);
    add('W1', 'จุดน้ำ กม. 2.5 (จุดกลับตัว 5K)', 'water', 'volunteer', atKm(C, 2.5), 2.5, 6, ['04:30', '09:00'], 'กรวยกลับตัว 5K + ป้าย U-Turn · 15K ผ่านขาไป', 10);
    add('W2', `จุดน้ำ จุดกลับตัว 15K กม. ${r1(kmSouth)} (ก่อนทางไปด่านปราจีนฯ)`, 'water', 'volunteer', atKm(C, kmSouth), r1(kmSouth), 5, ['04:30', '08:30'], 'กรวยกลับตัว + ป้าย U-Turn · เกลือแร่', 11);
    add('W3', `จุดน้ำ ลานกางเต็นท์ลำตะคอง กม. ${r1(kmLam)}`, 'water', 'volunteer', atKm(C, kmLam), r1(kmLam), 6, ['05:00', '09:00'], 'น้ำ + เกลือแร่ · ใช้ห้องน้ำลานกางเต็นท์', 12);
    add('W4', `จุดน้ำ จุดกลับตัวผากล้วยไม้ กม. ${r1(kmPha)}`, 'water', 'volunteer', atKm(C, kmPha), r1(kmPha), 5, ['05:00', '09:00'], 'กรวยกลับตัว + ป้าย U-Turn · ผลไม้', 13);
    add('W5', 'จุดน้ำ กม. 12.5 ขากลับ', 'water', 'volunteer', atKm(C, 12.5), 12.5, 5, ['05:30', '09:00'], 'น้ำ + ฟองน้ำเย็น', 14);
    add('A1', `อาหาร/ผลไม้ โป่งทุ่งกวาง กม. ${r1(kmPong)} (5K ขากลับ กม. ${r1(5 - kmPong)})`, 'food', 'volunteer', atKm(C, kmPong), r1(kmPong), 4, ['05:00', '09:00'], 'กล้วย ส้ม เกลือแร่ · ระวังสัตว์ป่าลงโป่งช่วงเช้า', 15);
    add('M1', 'จุดพยาบาล เส้นชัย', 'medical', 'medical', atKm(C, 0.05), 0, 4, ['05:00', '10:00'], 'รถพยาบาลคันที่ 1 จอดประจำ', 20);
    add('M2', `จุดพยาบาล จุดกลับตัวใต้ กม. ${r1(kmSouth)}`, 'medical', 'medical', atKm(C, kmSouth - 0.05), r1(kmSouth), 3, ['05:00', '09:00'], 'รถพยาบาลคันที่ 2 · จุดเก็บตัวนักวิ่ง 5K/15K', 21);
    add('M3', `จุดพยาบาล ผากล้วยไม้ กม. ${r1(kmPha)}`, 'medical', 'medical', atKm(C, kmPha - 0.05), r1(kmPha), 3, ['05:30', '09:00'], 'จักรยานแพทย์ 2 คัน · รถพยาบาลคันที่ 3', 22);
    [[0.3, '201', 'ทางออกลานเขาร่ม สู่ถนนธนะรัชต์', 2], [1.0, '202', 'จุดกลับตัว 2K · กม. 1', 1], [2.5, '203', 'จุดกลับตัว 5K · กม. 2.5', 2], [kmPong, '204', 'โป่งทุ่งกวาง (จุดสัตว์ป่าข้ามถนน)', 2], [kmSouth, '205', 'จุดกลับตัว 15K ก่อนทางแยกไปด่านปราจีนบุรี', 2], [kmLam, '206', 'ทางแยกเข้าลานกางเต็นท์ลำตะคอง', 2], [kmPha, '207', 'จุดกลับตัวผากล้วยไม้', 1]]
      .forEach(([km, code, name, need], i) => add(code, name, 'traffic', 'police', atKm(C, km + 0.02), r1(km), need, ['04:30', '09:30'], 'ปิดช่องจราจรฝั่งนักวิ่ง · ปล่อยรถนักท่องเที่ยวทีละช่วง', 30 + i));
    [[0.5, 'S1'], [1.5, 'S2'], [3.2, 'S3'], [5.5, 'S4'], [7.0, 'S5'], [9.0, 'S6'], [11.0, 'S7'], [13.5, 'S8']].forEach(([km, code], i) => add(code, `มาร์แชล กม. ${km}`, 'marshal', 'course', atKm(C, km), km, 2, ['04:30', '09:30'], 'ไฟกะพริบ · กรวยทุก 10 ม. ช่วงโค้ง · วิทยุช่อง 3', 40 + i));
    add('S9', 'กวาดเส้นทาง (Sweeper) ท้ายขบวน', 'patrol', 'course', atKm(C, 0.15), 0.2, 3, ['06:00', '09:30'], 'จักรยาน 2 + รถกระบะเก็บนักวิ่งหมดเวลา', 49);

    // ---------- 2b) แลนด์มาร์ก (พิกัดจาก OSM ใกล้เส้นทาง) ----------
    const insL = db.prepare('INSERT INTO landmarks (event_id,name,subtitle,detail,icon,color,lng,lat,hold,play,sort) VALUES (?,?,?,?,?,?,?,?,?,?,?)');
    [['อ่างเก็บน้ำสายศร', 'อ่างเก็บน้ำข้างจุดปล่อยตัว', 'ช่วงแรกของทุกระยะวิ่งเลียบอ่างเก็บน้ำ เช้ามืดมักมีหมอกลอยบนผิวน้ำ', '🌊', '#0284c7', 101.36974, 14.43183],
     ['โป่งทุ่งกวาง', 'โป่งเกลือที่สัตว์ป่าลงกิน', 'ช่วงเช้ามืดอาจพบกวางหรือช้างป่า วิ่งเบาเสียง ไม่ส่งเสียงดัง และไม่หยุดถ่ายรูปกลางถนน', '🦌', '#15803d', 101.37121, 14.42053],
     ['ลานกางเต็นท์ลำตะคอง', 'ลานกางเต็นท์ใหญ่ริมลำตะคอง', 'จุดน้ำและห้องน้ำของลานกางเต็นท์ ผ่านทั้งขาไปและขากลับของ 15K', '🏕', '#ca8a04', 101.38727, 14.42322],
     ['ผากล้วยไม้', 'ลานกางเต็นท์และน้ำตกผากล้วยไม้', 'จุดกลับตัวของ 15K ทางเดินศึกษาธรรมชาติไปน้ำตกเหวสุวัตเริ่มจากตรงนี้', '🌿', '#16a34a', 101.40042, 14.43136]]
      .forEach(([n, sub, det, ic, col, lng, lat], i) => insL.run(eid, n, sub, det, ic, col, lng, lat, 5, 1, i));

    // ---------- 3) ทีมงานเดโม ----------
    const insU = db.prepare('INSERT INTO users (name,rank,unit,phone,email,team,note) VALUES (?,?,?,?,?,?,?)');
    const insA = db.prepare("INSERT INTO assignments (event_id,user_id,point_id,team,role,status,source) VALUES (?,?,?,?,?,'confirmed','import')");
    let made = 0;
    // ชื่อทีมงานสมมติ: ใส่เฉพาะเมื่อสั่ง --people (ปกติเว้นว่าง เหลือแค่จำนวนที่ต้องการต่อจุด)
    if (process.argv.includes('--people')) for (const p of pts) for (let n = 0; n < p.need; n++) {
      const per = person(p.team);
      const rank = p.team === 'police' ? pick(RANK_P) : p.team === 'medical' ? pick(['พยาบาล', 'เวชกิจฉุกเฉิน', 'แพทย์']) : p.team === 'course' ? 'ทีมเส้นทาง' : 'อาสาสมัคร';
      const unit = p.team === 'police' ? 'สภ.ปากช่อง' : p.team === 'medical' ? 'รพ.ปากช่องนานา' : p.team === 'course' ? 'ชมรมวิ่งปากช่อง' : pick(['ม.ราชภัฏนครราชสีมา', 'วิทยาลัยเทคนิคปากช่อง', 'ชมรมจิตอาสาเขาใหญ่']);
      const u = Number(insU.run(per.name, rank, unit, per.phone, null, p.team, null).lastInsertRowid);
      insA.run(eid, u, p.id, p.team, n === 0 ? 'lead' : 'staff'); made++;
    }
    // ---------- 4) รายการส่งของจากสูตร ----------
    const full = { ...db.prepare('SELECT * FROM events WHERE id = ?').get(eid), distances: db.prepare('SELECT * FROM distances WHERE event_id = ?').all(eid).map((d) => ({ ...d, route: JSON.parse(d.route_json) })), points: db.prepare('SELECT * FROM points WHERE event_id = ?').all(eid) };
    const plan = calc.compute(full, {}); let dl = 0;
    const insD = db.prepare("INSERT INTO deliveries (event_id, point_id, item, qty_plan, source) VALUES (?,?,?,?,'calc')");
    for (const row of plan.points) for (const k of ['water_l', 'elec_l', 'bottles', 'ice_kg', 'cups', 'tables', 'tents', 'bins', 'bags']) if (row[k] > 0) { insD.run(eid, row.id, k, row[k]); dl++; }
    db.exec('COMMIT');
    console.log(`งาน #${eid} "${NAME}" · ระยะ ${DIST.map((d) => d[0]).join('/')} · จุด ${pts.length} · คน ${made} · รายการส่งของ ${dl}`);
    for (const d of db.prepare('SELECT name, km, route_km, runners, start_time FROM distances WHERE event_id = ?').all(eid)) console.log('  ', d.name, d.route_km, 'กม.', d.runners, 'คน', d.start_time);
  } catch (e) { db.exec('ROLLBACK'); throw e; }
})().catch((e) => { console.error(e.message); process.exit(1); });
