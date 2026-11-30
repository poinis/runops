'use strict';
// ดึงชื่อถนน + สถานที่ริมทาง (OSM/Overpass) ตามแนวเส้นทางของงาน → data/osm/ways-<eventId>.json
// ใช้ตั้งชื่อช่วงถนนในผังถนน (turns.js) และบรรยายหลัก กม. / จุดในหน้าพิมพ์ผัง
//   node scripts/osm-roadnames.js <eventId>
// รันบนเซิร์ฟเวอร์ (โฟลเดอร์ data ไม่ถูก deploy) · รันซ้ำได้ เขียนทับไฟล์เดิม · ข้อมูล © OpenStreetMap contributors (ODbL)
const fs = require('fs');
const path = require('path');
const db = require('../db');
const turns = require('../turns');

const id = Number(process.argv[2]);
const ev = db.prepare('SELECT id, name FROM events WHERE id = ?').get(id); if (!ev) { console.error('ไม่พบงาน', id); process.exit(1); }
const dists = db.prepare('SELECT name, route_json AS route FROM distances WHERE event_id = ?').all(id).map((d) => { try { return { name: d.name, coords: JSON.parse(d.route).coords }; } catch { return null; } }).filter((d) => d && d.coords && d.coords.length > 1);
if (!dists.length) { console.error('งานนี้ยังไม่มีเส้นทาง'); process.exit(1); }

// ย่อเส้นทางให้เหลือจุดทุก ~60 ม. (Overpass รับ polyline ใน around ได้ แต่ยาวมากจะช้า)
const pts = [];
for (const d of dists) { let acc = 1e9; for (let i = 0; i < d.coords.length; i++) { if (i) acc += turns.segKm(d.coords[i - 1], d.coords[i]); if (acc >= 0.06 || i === d.coords.length - 1) { pts.push(d.coords[i]); acc = 0; } } }
// ตัดจุดซ้ำ (เส้นทางไป-กลับทับกัน) เหลือจุดห่างกัน ≥ 40 ม.
const uniq = []; for (const p of pts) if (!uniq.some((u) => turns.segKm(u, p) < 0.04)) uniq.push(p);
const line = uniq.map((p) => `${p[1].toFixed(6)},${p[0].toFixed(6)}`).join(',');
const query = `[out:json][timeout:120];
(way["highway"]["name"](around:40,${line}););out geom;
(nwr["name"]["amenity"](around:150,${line});nwr["name"]["shop"](around:150,${line});nwr["name"]["tourism"](around:150,${line});nwr["name"]["leisure"](around:150,${line});nwr["name"]["historic"](around:150,${line});nwr["name"]["building"](around:150,${line});nwr["name"]["landuse"](around:150,${line});node["name"]["place"](around:300,${line}););out center tags;`;

(async () => {
  console.log(`${ev.name} (#${id}): ${dists.length} เส้นทาง · ส่ง ${uniq.length} จุดไป Overpass…`);
  let r;
  for (const host of ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter']) {
    try { r = await fetch(host, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'runops-route-names/1.0' }, body: 'data=' + encodeURIComponent(query) }); if (r.ok) break; console.error(host, r.status); } catch (e) { console.error(host, e.message); }
  }
  if (!r || !r.ok) { console.error('ดึงข้อมูล OSM ไม่สำเร็จ'); process.exit(1); }
  const j = await r.json();
  const ways = j.elements.filter((e) => e.type === 'way' && e.geometry && e.tags && e.tags.highway);
  const places = j.elements.filter((e) => !(e.type === 'way' && e.tags && e.tags.highway && e.geometry)).map((e) => ({ name: e.tags['name:th'] || e.tags.name, kind: e.tags.amenity || e.tags.shop || e.tags.tourism || e.tags.leisure || e.tags.historic || e.tags.place || e.tags.building || e.tags.landuse, lat: e.lat ?? e.center?.lat, lon: e.lon ?? e.center?.lon })).filter((p) => p.name && p.lat != null);
  if (!ways.length) { console.error('Overpass ไม่คืนถนนเลย (อาจ timeout) — ไม่เขียนทับไฟล์เดิม ลองใหม่ภายหลัง', j.remark || ''); process.exit(1); }
  const dir = path.join(__dirname, '..', 'data', 'osm'); fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `ways-${id}.json`);
  fs.writeFileSync(file, JSON.stringify({ event_id: id, fetched_at: new Date().toISOString(), credit: '© OpenStreetMap contributors', elements: ways, places }));
  const names = [...new Set(ways.map((w) => w.tags['name:th'] || w.tags.name))];
  console.log(`บันทึก ${path.relative(process.cwd(), file)} · ถนน ${ways.length} เส้น (${names.length} ชื่อ) · สถานที่ ${places.length}`);
  console.log(names.slice(0, 40).join(' | '));
})();
