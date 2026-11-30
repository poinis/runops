'use strict';
// หน้าพิมพ์ผังจุดประจำการ A3 แนวนอน: หน้า 1 แผนที่ทั้งเส้นทาง+ทุกจุด, หน้าถัดไปตารางรายจุดแยกทีม (ใช้ในที่ประชุมก่อนงาน)
const $ = (s) => document.querySelector(s);
const eventId = Number(location.pathname.match(/^\/e\/(\d+)/)[1]);
const KIND = { water: ['💧', '#0284c7', 'จุดน้ำ'], medical: ['✚', '#dc2626', 'จุดพยาบาล'], traffic: ['👮', '#1e3a8a', 'จราจร/ทางแยก'], patrol: ['🚔', '#334155', 'สายตรวจ'], marshal: ['🚩', '#ea580c', 'มาร์แชล'], baggage: ['🎒', '#7c3aed', 'รับฝากของ'], food: ['🍌', '#ca8a04', 'อาหาร/เกลือแร่'], finish: ['🏁', '#16a34a', 'ปล่อยตัว/เส้นชัย'], cheer: ['📣', '#db2777', 'จุดเชียร์'], other: ['●', '#64748b', 'อื่นๆ'] };
const TEAM = new Proxy({}, { get: (_, k) => Teams.label(k) });
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const thDate = (d) => d ? new Date(d + 'T00:00:00').toLocaleDateString('th-TH', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }) : '';
let ev, staff;

const map = new maplibregl.Map({ container: 'map', style: 'https://tiles.openfreemap.org/styles/positron', center: [100.5018, 13.7563], zoom: 12,
  preserveDrawingBuffer: true,   // จำเป็นสำหรับพิมพ์ canvas
  attributionControl: { compact: false }, interactive: true });
map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');

async function load() {
  [ev, staff] = await Promise.all([fetch('/api/events/' + eventId).then((r) => r.json()), fetch(`/api/events/${eventId}/staff`).then((r) => r.json())]);
  Teams.set(ev.teams);
  $('#back').href = '/e/' + eventId;
  document.title = 'RunOps · พิมพ์ผัง · ' + ev.name;
  $('#title').textContent = ev.name;
  $('#meta').textContent = [thDate(ev.date), ev.venue, ev.organizer].filter(Boolean).join(' · ');
  $('#stamp').textContent = 'ข้อมูล ณ ' + new Date().toLocaleString('th-TH');
  const active = staff.filter((s) => !['cancelled', 'cancelled_late', 'organizer_cancelled', 'no_show'].includes(s.status));
  const runners = ev.distances.reduce((n, d) => n + (d.runners || 0), 0), need = ev.points.reduce((n, p) => n + (p.need_count || 0), 0);
  $('#sum').innerHTML = [[ev.distances.map((d) => d.name).join(' / '), 'ระยะ'], [runners.toLocaleString('th-TH'), 'นักวิ่ง'], [ev.points.length, 'จุดประจำการ'], [`${active.filter((s) => s.point_id).length}/${need}`, 'คนลงจุด / ต้องการ'],
    ...Teams.ids().map((t) => [active.filter((s) => s.team === t).length, Teams.name(t)])].map(([v, l]) => `<div><b>${esc(v)}</b><span>${esc(l)}</span></div>`).join('');
  $('#legend').innerHTML = ev.distances.map((d) => `<span class="k"><i class="sw" style="background:${d.color}"></i>${esc(d.name)}${d.start_time ? ` ปล่อยตัว ${d.start_time}` : ''}</span>`).join('') +
    Object.entries(KIND).filter(([k]) => ev.points.some((p) => p.kind === k)).map(([k, [ico, col, lbl]]) => `<span class="k"><i class="ico" style="background:${col}">${ico}</i>${lbl}</span>`).join('');
  renderPages(active);
  if (map.loaded()) renderMap(); else map.once('load', renderMap);
}

function renderMap() {
  const withRoute = ev.distances.filter((d) => d.route && d.route.coords.length > 1);
  map.addSource('routes', { type: 'geojson', data: { type: 'FeatureCollection', features: withRoute.map((d) => ({ type: 'Feature', properties: { color: d.color }, geometry: { type: 'LineString', coordinates: d.route.coords } })) } });
  map.addLayer({ id: 'routes-casing', type: 'line', source: 'routes', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#fff', 'line-width': 9 } });
  map.addLayer({ id: 'routes-line', type: 'line', source: 'routes', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': ['get', 'color'], 'line-width': 6 } });
  RouteFx.install(map, 'routes');
  const longest = withRoute.slice().sort((a, b) => (b.km || 0) - (a.km || 0))[0];
  const marks = [], seen = new Set();
  for (const d of withRoute) for (const f of RouteFx.marksFor(d.route.coords, d.color, d === longest)) { const k = f.properties.kind === 'pin' ? f.geometry.coordinates.map((v) => v.toFixed(4)).join() : null; if (k && seen.has(k)) continue; if (k) seen.add(k); marks.push(f); }
  RouteFx.setMarks(map, marks);
  for (const p of ev.points) { if (p.lng == null) continue;
    const el = document.createElement('div'); el.className = 'pm'; const [ki, kc] = KIND[p.kind] || KIND.other; const { icon: ico, color: col } = Teams.look(p, ki, kc);
    el.innerHTML = `<span class="ico" style="background:${col}">${ico}</span><span class="lbl">${esc(p.code || p.name)}</span>`;
    new maplibregl.Marker({ element: el, anchor: 'bottom' }).setLngLat([p.lng, p.lat]).addTo(map); }
  // ขอบเขต = ทุกเส้นทาง + ทุกจุด
  const b = new maplibregl.LngLatBounds();
  for (const d of withRoute) for (const c of d.route.coords) b.extend(c);
  for (const p of ev.points) if (p.lng != null) b.extend([p.lng, p.lat]);
  if (!b.isEmpty()) map.fitBounds(b, { padding: 60, duration: 0 });
  // เปิดปุ่มพิมพ์เมื่อแผนที่โหลดครบ (idle) หรืออย่างช้า 8 วิ กันกรณี idle มาก่อน/ไม่มา
  const ready = () => { $('#hint').textContent = 'แผนที่พร้อม — เลื่อน/ซูมได้ก่อนพิมพ์ · ตั้งค่าพิมพ์: A3 แนวนอน, เปิด background graphics'; $('#printBtn').disabled = false; };
  map.once('idle', ready); setTimeout(ready, 8000);
}

// หน้าถัดไป: ตารางรายจุดแยกทีม (ทีมละตารางใน sheet เดียวกัน; เบราว์เซอร์ตัดหน้าเองตาม @page)
function renderPages(active) {
  const showPhone = $('#optPhone').checked, showSign = $('#optSign').checked;
  const teams = Teams.ids().filter((t) => ev.points.some((p) => p.team === t) || active.some((s) => s.team === t));
  let page = 2;
  $('#pages').innerHTML = teams.map((t) => {
    const pts = ev.points.filter((p) => p.team === t).sort((a, b) => (a.sort ?? 0) - (b.sort ?? 0) || (a.km_mark ?? 999) - (b.km_mark ?? 999) || String(a.code || '').localeCompare(String(b.code || ''), 'th', { numeric: true }));
    const nopt = active.filter((s) => s.team === t && !s.point_id);
    const person = (s) => `<span class="n"><b>${esc(s.name)}</b>${s.role === 'lead' ? ' (หัวหน้า)' : ''}${s.rank ? ` <small>${esc(s.rank)}</small>` : ''}${showPhone && s.phone ? ` <small>${esc(s.phone)}</small>` : ''}</span>`;
    const rows = pts.map((p) => { const ps = active.filter((s) => s.point_id === p.id); const ico = Teams.look(p, (KIND[p.kind] || KIND.other)[0]).icon;
      return `<tr class="${ps.length < p.need_count ? 'lack' : ''}"><td class="c num"><b>${esc(p.code || '')}</b></td><td>${ico} ${esc(p.name)}</td><td class="c num">${p.km_mark != null ? p.km_mark : ''}</td>
        <td class="c num">${p.shift_start ? `${p.shift_start}–${p.shift_end || ''}` : ''}</td><td class="c need">${ps.length}/${p.need_count}</td><td>${ps.map(person).join('') || '<i style="color:#9aa3b2">ยังไม่มีคน</i>'}</td><td>${esc(p.note || '')}</td></tr>`; }).join('');
    const extra = nopt.length ? `<tr><td class="c">—</td><td colspan="4"><i>ยังไม่ได้ลงจุด</i></td><td colspan="2">${nopt.map(person).join('')}</td></tr>` : '';
    return `<section class="sheet"><div class="head"><h1>${esc(ev.name)}</h1><div class="meta">${TEAM[t]} · ${pts.length} จุด · ${active.filter((s) => s.team === t).length} คน</div><div class="pg">หน้า ${page++}</div></div>
      <table><thead><tr><th class="c" style="width:60px">รหัส</th><th>จุด</th><th class="c" style="width:55px">กม.</th><th class="c" style="width:95px">เวลาประจำ</th><th class="c" style="width:70px">คน/ต้องการ</th><th>เจ้าหน้าที่</th><th style="width:22%">หมายเหตุ</th></tr></thead><tbody>${rows}${extra}</tbody></table>
      ${showSign ? '<div class="sign"><div>หัวหน้าทีม ลงชื่อรับทราบ</div><div>ผู้ประสานงาน (ผู้จัด)</div><div>วันที่</div></div>' : ''}
      <div class="foot"><span>พิมพ์จาก RunOps · ops.example.com</span><span>${TEAM[t]}</span></div></section>`;
  }).join('');
}
$('#optPhone').onchange = $('#optSign').onchange = () => renderPages(staff.filter((s) => !['cancelled', 'cancelled_late', 'organizer_cancelled', 'no_show'].includes(s.status)));
$('#printBtn').onclick = () => window.print();
load().catch((e) => { $('#hint').textContent = 'โหลดไม่สำเร็จ: ' + e.message; });
