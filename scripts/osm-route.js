'use strict';
// สร้างเส้นทางวิ่งจากถนนจริงใน OpenStreetMap: ระบุลำดับถนน + แยก แล้วเดินตามเส้นถนนทีละช่วง
// (ไม่ใช้ routing engine จึงไม่อ้อมหาทางข้าม/วันเวย์ — วันงานปิดถนนอยู่แล้ว)
// ใช้: node scripts/osm-route.js [eventId] [base]
const fs = require('fs');
const path = require('path');
const EVENT = Number(process.argv[2] || 1);
const BASE = process.argv[3] || 'http://127.0.0.1:3110';
const CACHE = path.join(__dirname, 'osm', 'ways-cache.json');
const BBOX = '13.722,100.515,13.752,100.556';
const ROADS = ['ซอยจุฬาลงกรณ์ 9', 'ซอยจุฬาลงกรณ์ 42', 'ถนนพญาไท', 'ถนนพระรามที่ 4', 'ถนนอังรีดูนังต์', 'ถนนราชดำริ', 'ถนนพระรามที่ 1', 'ถนนเพลินจิต', 'ถนนวิทยุ'];

const R = 6371;
const km = (a, b) => { const r = Math.PI / 180, dLat = (b[1] - a[1]) * r, dLng = (b[0] - a[0]) * r;
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * r) * Math.cos(b[1] * r) * Math.sin(dLng / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(s)); };

async function fetchWays() {
  if (fs.existsSync(CACHE)) return JSON.parse(fs.readFileSync(CACHE, 'utf8'));
  const names = ROADS.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  const q = `[out:json][timeout:90];way["highway"]["name"~"^(${names})$"](${BBOX});out geom;`;
  const r = await fetch('https://overpass-api.de/api/interpreter', { method: 'POST', headers: { 'User-Agent': 'runops-dev/0.1', 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'data=' + encodeURIComponent(q) });
  const txt = await r.text();
  if (!txt.startsWith('{')) throw new Error('Overpass ตอบไม่ใช่ JSON: ' + txt.slice(0, 120));
  fs.mkdirSync(path.dirname(CACHE), { recursive: true });
  fs.writeFileSync(CACHE, txt);
  return JSON.parse(txt);
}

// ---------- กราฟถนน ----------
const nodes = new Map();          // id → [lng, lat]
const roadNodes = new Map();      // road → Set(id)
const roadAdj = new Map();        // road → Map(id → [{to, d}])
// ตัดทางเท้า/ทางจักรยาน/ช่องรถเมล์ที่ตั้งชื่อตามถนนออก เหลือเฉพาะผิวถนนจริง
const NOT_ROAD = new Set(['footway', 'busway', 'cycleway', 'path', 'steps', 'pedestrian', 'service']);
function build(osm) {
  for (const w of osm.elements) {
    if (NOT_ROAD.has(w.tags.highway)) continue;
    const road = w.tags.name;
    if (!roadNodes.has(road)) { roadNodes.set(road, new Set()); roadAdj.set(road, new Map()); }
    const set = roadNodes.get(road), adj = roadAdj.get(road);
    const ids = w.nodes, geo = w.geometry;
    for (let i = 0; i < ids.length; i++) { nodes.set(ids[i], [geo[i].lon, geo[i].lat]); set.add(ids[i]); if (!adj.has(ids[i])) adj.set(ids[i], []); }
    for (let i = 1; i < ids.length; i++) {
      const d = km(nodes.get(ids[i - 1]), nodes.get(ids[i]));
      adj.get(ids[i - 1]).push({ to: ids[i], d }); adj.get(ids[i]).push({ to: ids[i - 1], d });   // ถือว่าวิ่งได้สองทาง
    }
  }
}
const intersection = (a, b) => [...roadNodes.get(a)].filter((id) => roadNodes.get(b).has(id));
// จุดใกล้สุดบนถนน: ฉายลงบนช่วงถนนที่ใกล้ที่สุด แล้วแทรกเป็นโหนดใหม่ในกราฟ (โหนด OSM บนถนนตรงมักห่างกันหลายร้อยเมตร)
let vid = -1;
function nearest(road, p) {
  const adj = roadAdj.get(road); let best = { d: Infinity };
  for (const [u, edges] of adj) for (const { to: v } of edges) {
    if (u > v) continue;
    const a = nodes.get(u), b = nodes.get(v), kx = Math.cos(a[1] * Math.PI / 180);
    const dx = (b[0] - a[0]) * kx, dy = b[1] - a[1], L2 = dx * dx + dy * dy;
    let t = L2 ? (((p[0] - a[0]) * kx) * dx + (p[1] - a[1]) * dy) / L2 : 0; t = Math.max(0, Math.min(1, t));
    const q = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], d = km(p, q);
    if (d < best.d) best = { d, u, v, q };
  }
  const id = vid--; nodes.set(id, best.q); roadNodes.get(road).add(id);
  adj.set(id, [{ to: best.u, d: km(best.q, nodes.get(best.u)) }, { to: best.v, d: km(best.q, nodes.get(best.v)) }]);
  adj.get(best.u).push({ to: id, d: km(best.q, nodes.get(best.u)) }); adj.get(best.v).push({ to: id, d: km(best.q, nodes.get(best.v)) });
  return id;
}

// Dijkstra บนถนนเดียว จากชุดจุดเริ่มไปชุดจุดปลาย (เลือกคู่ที่สั้นที่สุด)
function walk(road, fromIds, toIds) {
  const adj = roadAdj.get(road), target = new Set(toIds);
  const dist = new Map(), prev = new Map(), open = [];
  for (const id of fromIds) { dist.set(id, 0); open.push(id); }
  while (open.length) {
    open.sort((x, y) => dist.get(x) - dist.get(y));
    const u = open.shift();
    if (target.has(u)) { const out = [u]; let c = u; while (prev.has(c)) { c = prev.get(c); out.push(c); } return out.reverse(); }
    for (const { to, d } of adj.get(u) || []) {
      const nd = dist.get(u) + d;
      if (nd < (dist.get(to) ?? Infinity)) { dist.set(to, nd); prev.set(to, u); if (!open.includes(to)) open.push(to); }
    }
  }
  throw new Error(`เดินตาม ${road} ไม่ถึงปลายทาง`);
}

// จุดอ้างอิงที่ไม่ใช่แยก
const STADIUM = [100.5249, 13.7375];   // หน้าสนามกีฬาจุฬาฯ บนซอยจุฬาฯ 9 (ถนนฝั่งตะวันตกของสนาม)
const HENRI_TURN = [100.5350, 13.7394]; // จุดกลับตัวบนอังรีดูนังต์ (10K) ~0.65 กม. จากพระราม 1 ตามภาพ

// นิยามเส้นทาง: ลำดับ [ถนน, จาก, ถึง]; จาก/ถึง = ชื่อถนนที่ตัด หรือ [lng,lat] (จุดใกล้สุดบนถนนนั้น)
const S5 = 'ซอยจุฬาลงกรณ์ 9', S42 = 'ซอยจุฬาลงกรณ์ 42', PT = 'ถนนพญาไท', R4 = 'ถนนพระรามที่ 4', HD = 'ถนนอังรีดูนังต์', RD = 'ถนนราชดำริ', R1 = 'ถนนพระรามที่ 1', PC = 'ถนนเพลินจิต', WY = 'ถนนวิทยุ';
const ROUTES = {
  '1.5K': [[S5, STADIUM, R4], [R4, S5, PT], [PT, R4, S42], [S42, PT, S5], [S5, S42, STADIUM]],
  '5.7K': [[S5, STADIUM, R4], [R4, S5, HD], [HD, R4, R1], [R1, HD, PT], [PT, R1, S42], [S42, PT, S5], [S5, S42, STADIUM]],
  // 10K ทางการ (ประกาศ 20 ต.ค. 2569): พระราม 4 → ราชดำริ → พระราม 1 → อังรีดูนังต์ลงถึงพระราม 4 (กลับตัว) → ขึ้นพระราม 1 → พญาไท → ซ.จุฬาฯ 42 → ซ.จุฬาฯ 9
  '10K':  [[S5, STADIUM, R4], [R4, S5, RD], [RD, R4, R1], [R1, RD, HD], [HD, R1, R4], [HD, R4, R1], [R1, HD, PT], [PT, R1, S42], [S42, PT, S5], [S5, S42, STADIUM]],
};

function endpoints(road, ref) {
  if (Array.isArray(ref)) return [nearest(road, ref)];
  const ids = intersection(road, ref);
  if (!ids.length) throw new Error(`${road} ไม่ตัดกับ ${ref}`);
  return ids;
}
const pathKm = (p) => p.reduce((acc, id, i) => i ? acc + km(nodes.get(p[i - 1]), nodes.get(id)) : 0, 0);
function buildRoute(segs) {
  let ids = [];
  for (let si = 0; si < segs.length; si++) {
    const [road, from, to] = segs[si];
    let f = endpoints(road, from), t = endpoints(road, to);
    if (ids.length) { const last = ids[ids.length - 1]; if (f.includes(last)) f = [last]; else { const n = f.reduce((b, id) => km(nodes.get(id), nodes.get(last)) < km(nodes.get(b), nodes.get(last)) ? id : b); f = [n]; } }
    // แยกถนนคู่ (ช่องจราจรแยกกัน) มีหลาย node ตัดกัน: เลือก node ที่เมื่อรวมกับช่วงถัดไปแล้วสั้นสุด กันเส้นวิ่งเลยแยกไปกลับตัวที่จุดข้าม
    let part = null;
    if (t.length > 1 && si + 1 < segs.length) {
      const [nroad, , nto] = segs[si + 1]; const nt = endpoints(nroad, nto); let best = null;
      for (const c of t) { try { const p1 = walk(road, f, [c]), p2 = walk(nroad, [c], nt); const L = pathKm(p1) + pathKm(p2); if (!best || L < best.L) best = { L, p1 }; } catch {} }
      if (best) part = best.p1;
    }
    if (!part) part = walk(road, f, t);
    if (process.env.DEBUG) { const pk = part.reduce((acc, id, i) => i ? acc + km(nodes.get(part[i - 1]), nodes.get(id)) : 0, 0); console.log(`   ${road}: ${pk.toFixed(2)} กม. (${part.length} จุด)`); }
    ids = ids.length ? ids.concat(part[0] === ids[ids.length - 1] ? part.slice(1) : part) : part;
  }
  const coords = ids.map((id) => nodes.get(id).map((v) => +v.toFixed(6)));
  return coords.filter((c, i) => i === 0 || c[0] !== coords[i - 1][0] || c[1] !== coords[i - 1][1]);
}

(async () => {
  build(await fetchWays());
  for (const r of ROADS) if (!roadNodes.has(r)) console.warn('ไม่พบถนน', r);
  const DB = process.argv.includes('--db') ? require('../db') : null;
  const ev = DB ? { distances: DB.prepare('SELECT * FROM distances WHERE event_id = ?').all(EVENT) } : await fetch(`${BASE}/api/events/${EVENT}`).then((x) => x.json());
  for (const [name, segs] of Object.entries(ROUTES)) {
    const d = ev.distances.find((x) => x.name === name);
    if (!d) { console.log(`ข้าม ${name}`); continue; }
    const coords = buildRoute(segs);
    const total = coords.reduce((s, c, i) => i ? s + km(coords[i - 1], c) : 0, 0);
    const r = DB ? (DB.prepare('UPDATE distances SET route_json = ?, route_km = ? WHERE id = ?').run(JSON.stringify({ vertices: coords, coords, snapped: false }), Math.round(total * 1000) / 1000, d.id), { ok: true })
      : await fetch(`${BASE}/api/distances/${d.id}/route`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ vertices: coords, coords, snapped: false }) }).then((x) => x.json());
    console.log(`${name}: ${coords.length} จุด ${total.toFixed(2)} กม. (ประกาศ ${d.km}) → ${r.ok ? 'บันทึกแล้ว' : JSON.stringify(r)}`);
  }
})().catch((e) => { console.error(e.message); process.exit(1); });
