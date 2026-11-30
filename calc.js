'use strict';
// ตัวคำนวณแผนของใช้และกำลังคน: นับนักวิ่งที่ผ่านแต่ละจุดจากเส้นทางจริง แล้วคูณสูตร (ค่าตั้งต้นแก้ได้ต่องาน)

// ค่าตั้งต้น (ที่มา: เอกสารออกแบบ ส่วนตัวคำนวณ) — key: [ค่า, หน่วย/คำอธิบาย, กลุ่ม]
const DEFAULTS = {
  water_interval_km:   [2,    'กม. ระหว่างจุดน้ำ (อากาศร้อนใช้ 2, เย็นใช้ 2.5)', 'น้ำ'],
  cups_per_runner:     [1.5,  'แก้วต่อนักวิ่ง 1 คนต่อจุด', 'น้ำ'],
  reserve_pct:         [15,   '% สำรอง', 'น้ำ'],
  cup_ml:              [150,  'มล. ที่เติมต่อแก้ว', 'น้ำ'],
  bottle_l:            [1.5,  'ลิตรต่อขวดน้ำที่สั่ง', 'น้ำ'],
  electrolyte_from_km: [5,    'เริ่มมีเกลือแร่ตั้งแต่ กม.', 'น้ำ'],
  electrolyte_pct:     [40,   '% ของแก้วที่เป็นเกลือแร่ (จุดที่มี)', 'น้ำ'],
  ice_kg_per_l:        [0.5,  'กก. น้ำแข็งต่อน้ำ 1 ลิตร', 'น้ำ'],
  runners_per_table:   [250,  'นักวิ่งที่ผ่านต่อโต๊ะ 1 ตัว', 'อุปกรณ์'],
  min_tables:          [2,    'โต๊ะขั้นต่ำต่อจุด', 'อุปกรณ์'],
  tables_per_tent:     [4,    'โต๊ะต่อเต็นท์ 1 หลัง', 'อุปกรณ์'],
  cups_per_bin:        [300,  'แก้วต่อถังขยะ 1 ใบ', 'อุปกรณ์'],
  min_bins:            [4,    'ถังขยะขั้นต่ำต่อจุด', 'อุปกรณ์'],
  bags_per_bin:        [3,    'ถุงขยะต่อถัง', 'อุปกรณ์'],
  runners_per_vol:     [75,   'นักวิ่งที่ผ่านต่ออาสา 1 คน (จุดน้ำ)', 'คน'],
  min_vol:             [3,    'อาสาขั้นต่ำต่อจุดน้ำ', 'คน'],
  medical_interval_km: [5,    'กม. ระหว่างจุดพยาบาล', 'แพทย์'],
  runners_per_ambulance: [1500, 'นักวิ่งต่อรถพยาบาล 1 คัน', 'แพทย์'],
  min_ambulance:       [1,    'รถพยาบาลขั้นต่ำ', 'แพทย์'],
  bike_per_km:         [5,    'กม. ของเส้นทางต่อจักรยานแพทย์ 1 คัน', 'แพทย์'],
  runners_per_toilet:  [120,  'นักวิ่งต่อห้องน้ำ 1 ห้อง (จุดปล่อยตัว)', 'เส้นชัย'],
  photographers_base:  [2,    'ช่างภาพที่เส้นชัย', 'เส้นชัย'],
  photographers_per_1000: [1, 'ช่างภาพบนเส้นทางต่อ 1,000 คน', 'เส้นชัย'],
  cone_spacing_m:      [10,   'เมตร ระหว่างกรวย (ช่วงปิดเลน)', 'จราจร'],
  near_m:              [120,  'เมตร: ถือว่าเส้นทางผ่านจุด', 'ระบบ'],
};

const R = 6371;
const km = (a, b) => { const r = Math.PI / 180, dLat = (b[1] - a[1]) * r, dLng = (b[0] - a[0]) * r; const s = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * r) * Math.cos(b[1] * r) * Math.sin(dLng / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(s)); };
const lineKm = (c) => c.reduce((s, p, i) => (i ? s + km(c[i - 1], p) : 0), 0);

// นับว่าเส้นทางหนึ่ง "ผ่าน" จุดกี่ครั้ง (เข้ามาในรัศมี near แล้วออกไป นับ 1 ครั้ง) และผ่านที่ กม. เท่าไร
// ระยะจากจุดถึง "ช่วงเส้น" (ไม่ใช่แค่จุดยอด) — เส้นจาก Valhalla/GPX จุดห่างกันได้เป็นร้อยเมตร
function segDist(p, a, b) {
  const kx = 111.32 * Math.cos(p[1] * Math.PI / 180), ky = 110.57;
  const px = (p[0] - a[0]) * kx, py = (p[1] - a[1]) * ky, bx = (b[0] - a[0]) * kx, by = (b[1] - a[1]) * ky;
  const l2 = bx * bx + by * by || 1e-12; const t = Math.max(0, Math.min(1, (px * bx + py * by) / l2));
  return { d: Math.hypot(px - t * bx, py - t * by), t };
}
// นับว่าเส้นทาง "ผ่าน" จุดกี่ครั้ง (เข้าใกล้ ≤ nearKm แล้วออกห่าง) คืน กม.ที่ผ่านแต่ละครั้ง
function passes(coords, pt, nearKm) {
  const out = []; let inside = false, acc = 0, best = null;
  for (let i = 1; i < coords.length; i++) {
    const seg = km(coords[i - 1], coords[i]); const { d, t } = segDist(pt, coords[i - 1], coords[i]); const at = acc + seg * t;
    // ใกล้ต่อเนื่องแต่ กม.บนเส้นกระโดดไกล (เช่น กลับตัวบนช่วงเดียวกัน) = ผ่านอีกครั้ง
    if (d <= nearKm) { if (!inside) { inside = true; best = { d, km: at }; } else if (Math.abs(at - best.km) > Math.max(0.5, nearKm * 3)) { out.push(best.km); best = { d, km: at }; } else if (d < best.d) best = { d, km: at }; }
    else if (inside) { inside = false; out.push(best.km); }
    acc += seg;
  }
  if (inside) out.push(best.km);
  return out;
}

function params(saved) {
  const p = {}; for (const k of Object.keys(DEFAULTS)) { const v = saved && saved[k] != null && saved[k] !== '' ? Number(saved[k]) : DEFAULTS[k][0]; p[k] = Number.isFinite(v) ? v : DEFAULTS[k][0]; } return p;
}

// ev: {distances:[{name,runners,route:{coords}}], points:[...]}, saved: {key:value}
function compute(ev, saved) {
  const P = params(saved);
  const routes = ev.distances.filter((d) => d.route && d.route.coords && d.route.coords.length > 1).map((d) => ({ ...d, len: lineKm(d.route.coords) }));
  const totalRunners = ev.distances.reduce((s, d) => s + (d.runners || 0), 0);
  const longest = Math.max(0, ...routes.map((r) => r.len));
  const ceil = Math.ceil;
  const points = ev.points.map((p) => {
    const through = []; let runners = 0;
    if (p.lng != null) for (const d of routes) { const ps = passes(d.route.coords, [p.lng, p.lat], P.near_m / 1000); if (ps.length) { through.push({ name: d.name, runners: d.runners || 0, passes: ps.length, at_km: ps.map((x) => Math.round(x * 10) / 10) }); runners += (d.runners || 0) * ps.length; } }
    const row = { id: p.id, code: p.code, name: p.name, kind: p.kind, team: p.team, km_mark: p.km_mark, need_count: p.need_count, runners_through: runners, through };
    if (p.kind === 'water') {
      const cups = ceil(runners * P.cups_per_runner * (1 + P.reserve_pct / 100));
      const elec = (p.km_mark ?? 0) >= P.electrolyte_from_km;
      const cupsElec = elec ? ceil(cups * P.electrolyte_pct / 100) : 0, cupsWater = cups - cupsElec;
      const waterL = Math.round(cupsWater * P.cup_ml / 1000), elecL = Math.round(cupsElec * P.cup_ml / 1000);
      const tables = Math.max(P.min_tables, ceil(runners / P.runners_per_table));
      Object.assign(row, { cups, cups_water: cupsWater, cups_elec: cupsElec, water_l: waterL, elec_l: elecL, bottles: ceil(waterL / P.bottle_l), ice_kg: ceil((waterL + elecL) * P.ice_kg_per_l),
        tables, tents: ceil(tables / P.tables_per_tent), bins: Math.max(P.min_bins, ceil(cups / P.cups_per_bin)), vol: Math.max(P.min_vol, ceil(runners / P.runners_per_vol)) });
      row.bags = row.bins * P.bags_per_bin;
    } else if (p.kind === 'medical') {
      Object.assign(row, { tables: 1, tents: 1, vol: Math.max(2, p.need_count || 2) });
    }
    return row;
  });
  const water = points.filter((p) => p.kind === 'water');
  const sum = (k) => water.reduce((s, p) => s + (p[k] || 0), 0);
  const totals = { water_points: water.length, cups: sum('cups'), cups_water: sum('cups_water'), cups_elec: sum('cups_elec'), water_l: sum('water_l'), elec_l: sum('elec_l'), bottles: sum('bottles'), ice_kg: sum('ice_kg'),
    tables: sum('tables'), tents: sum('tents'), bins: sum('bins'), bags: sum('bags'), vol: sum('vol') };
  const event = {
    runners: totalRunners, longest_km: Math.round(longest * 100) / 100,
    water_points_suggested: longest ? Math.floor(longest / P.water_interval_km) : 0,
    medical_points_suggested: longest ? Math.max(1, Math.floor(longest / P.medical_interval_km)) + 1 : 0,
    ambulances: Math.max(P.min_ambulance, ceil(totalRunners / P.runners_per_ambulance)),
    medic_bikes: longest ? ceil(longest / P.bike_per_km) : 0,
    toilets: ceil(totalRunners / P.runners_per_toilet),
    photographers: P.photographers_base + ceil(totalRunners / 1000 * P.photographers_per_1000),
  };
  // จุดน้ำที่ควรมีแต่ยังไม่มี (ตามระยะยาวสุด)
  const missing = [];
  if (longest) { const have = water.map((p) => p.km_mark).filter((k) => k != null); for (let k = P.water_interval_km; k < longest - 0.3; k += P.water_interval_km) if (!have.some((h) => Math.abs(h - k) < P.water_interval_km / 2)) missing.push(k); }
  return { params: P, defaults: DEFAULTS, points, totals, event, missing_water_km: missing };
}

module.exports = { DEFAULTS, compute, params };
