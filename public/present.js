'use strict';
// โหมดนำเสนอแบบเลือกหมวด: หน้าปกเลือกหมวด → สไลด์หัวหมวด → บินทีละจุด (ปุ่ม/คีย์บอร์ด/คลิกเกอร์)
// หมวด: เส้นทาง (ปล่อยตัว → ทางเลี้ยวทีละจุด → เส้นชัย), จุดน้ำ (ของใช้+เด็ก), ตำรวจ, ทีมเส้นทาง, แพทย์, อื่น ๆ
const $ = (s) => document.querySelector(s);
// /e/<id>/present = ผู้จัด/ลิงก์ดู · /p/<token> = หน้าสาธารณะ (แชร์/ฝังเว็บอื่น: ไม่มีชื่อ-เบอร์ทีมงาน)
const PUB = location.pathname.match(/^\/p\/([A-Za-z0-9_-]{8,})$/);
let eventId = PUB ? 0 : Number(location.pathname.match(/^\/e\/(\d+)/)[1]);
const API = PUB ? `/api/p/${PUB[1]}/present` : `/api/events/${eventId}/present`;
const DATA = fetch(API, { cache: 'no-store' }).then((r) => r.json()).catch(() => ({ error: 'โหลดข้อมูลไม่สำเร็จ ลองรีเฟรช' }));   // โหลดคู่กับแผนที่ ไม่ต้องรอ
const KIND_TH = { water: 'จุดน้ำ', medical: 'จุดพยาบาล', traffic: 'จราจร / ทางแยก', patrol: 'สายตรวจ', marshal: 'มาร์แชล', baggage: 'รับฝากของ', food: 'อาหาร / เกลือแร่', finish: 'ปล่อยตัว / เส้นชัย', cheer: 'จุดเชียร์', other: 'จุดอื่น ๆ' };
const small = () => window.innerWidth < 700 || window.innerHeight < 520;
const KIND_ICON = { water: '💧', medical: '✚', traffic: '👮', patrol: '🚔', marshal: '🚩', baggage: '🎒', food: '🍌', finish: '🏁', cheer: '📣', other: '●' };
const KIND_COLOR = { water: '#0284c7', medical: '#dc2626', traffic: '#1e3a8a', patrol: '#334155', marshal: '#ea580c', baggage: '#7c3aed', food: '#ca8a04', finish: '#16a34a', cheer: '#db2777', other: '#64748b' };
const TEAM = new Proxy({}, { get: (_, k) => Teams.name(k) }), TEAM_COLOR = new Proxy({}, { get: (_, k) => Teams.color(k) });
let CHAPTERS = [
  { id: 'route', icon: '🏃', title: 'เส้นทางวิ่ง', sub: 'ปล่อยตัวที่ไหน วิ่งไปทางไหน เลี้ยวตรงไหน' },
  { id: 'water', icon: '💧', title: 'จุดน้ำ', sub: 'น้ำ น้ำแข็ง แก้ว โต๊ะ และอาสาแต่ละจุด' },
  { id: 'police', icon: '👮', title: 'ตำรวจ', sub: 'กี่นาย เข้าจุดกี่โมง ดูแลอะไร' },
  { id: 'course', icon: '🚩', title: 'ทีมเส้นทาง', sub: 'มาร์แชล/กรวย/ปิดเลน ตามแยก' },
  { id: 'medical', icon: '✚', title: 'แพทย์', sub: 'จุดพยาบาล รถพยาบาล' },
  { id: 'other', icon: '●', title: 'จุดอื่น ๆ', sub: 'รับฝากของ อาหาร เส้นชัย' },
];
let D = null, slides = [], idx = -1, markers = new Map(), is3d = true, chosen = new Set();
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const thDate = (d) => d ? new Date(d + 'T00:00:00').toLocaleDateString('th-TH', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }) : '';
const fmt = (n) => n == null ? '–' : Number(n).toLocaleString('th-TH');

const map = new maplibregl.Map({ container: 'map', style: 'https://tiles.openfreemap.org/styles/positron', center: [100.5018, 13.7563], zoom: 12, pitch: 55, bearing: -17, attributionControl: { compact: true } });
map.on('load', async () => {
  map.addSource('routes', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  map.addLayer({ id: 'routes-casing', type: 'line', source: 'routes', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#fff', 'line-width': 9 } });
  map.addLayer({ id: 'routes-line', type: 'line', source: 'routes', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': ['get', 'color'], 'line-width': 6 } });
  RouteFx.install(map, 'routes');
  const src = Object.keys(map.getStyle().sources).find((k) => map.getStyle().sources[k].type === 'vector');
  const firstSymbol = map.getStyle().layers.find((l) => l.type === 'symbol')?.id;
  map.addLayer({ id: 'buildings-3d', type: 'fill-extrusion', source: src, 'source-layer': 'building', minzoom: 13, paint: { 'fill-extrusion-color': ['interpolate', ['linear'], ['coalesce', ['get', 'render_height'], 10], 0, '#e7e5e4', 60, '#cbd5e1', 200, '#94a3b8'], 'fill-extrusion-height': ['coalesce', ['get', 'render_height'], 10], 'fill-extrusion-base': ['coalesce', ['get', 'render_min_height'], 0], 'fill-extrusion-opacity': .85 } }, firstSymbol);
  await load();
});

async function load() {
  D = await DATA;
  if (D.error) { $('#cvName').textContent = D.error; $('#go').hidden = true; return; }
  if (PUB) eventId = D.event.id;
  document.body.classList.toggle('pub', !!D.public);
  D.landmarks = D.landmarks || [];
  Teams.set(D.event.teams); buildChapters();
  document.title = 'RunOps · นำเสนอ · ' + D.event.name;
  const withRoute = D.distances.filter((d) => d.route && d.route.coords.length > 1);
  map.getSource('routes').setData({ type: 'FeatureCollection', features: withRoute.map((d) => ({ type: 'Feature', properties: { color: d.color }, geometry: { type: 'LineString', coordinates: d.route.coords } })) });
  const longest = withRoute.slice().sort((a, b) => (b.km || 0) - (a.km || 0))[0];
  const marks = [], seenPin = new Set();
  for (const d of withRoute) for (const f of RouteFx.marksFor(d.route.coords, d.color, d === longest)) { const k = f.properties.kind === 'pin' ? f.geometry.coordinates.map((v) => v.toFixed(4)).join() : null; if (k && seenPin.has(k)) continue; if (k) seenPin.add(k); marks.push(f); }
  RouteFx.setMarks(map, marks);
  $('#legend').innerHTML = D.distances.map((d) => `<span><i style="background:${d.color}"></i>${esc(d.name)}${d.guide ? ` · ${d.guide.total.toFixed(1)} กม.` : ''}${d.start_time ? ` · ปล่อย ${d.start_time}` : ''}</span>`).join('');
  renderMarkers(); renderLandmarks(); renderCover(); renderSched();
  if (D.event.center_lng != null) map.jumpTo({ center: [D.event.center_lng, D.event.center_lat], zoom: (D.event.zoom || 14) - .3, pitch: 55, bearing: -17 }); else overview(false);
}
// หมวด = ฝ่ายของงาน (ยกเว้นอาสาสมัคร → จุดน้ำ/อื่น ๆ) ; จุดพยาบาลของอาสาไปหมวดแพทย์ถ้ามี
const chapterOf = (p) => p.kind === 'water' ? 'water' : p.team !== 'volunteer' && Teams.ids().includes(p.team) ? p.team : p.kind === 'medical' && Teams.ids().includes('medical') ? 'medical' : 'other';
function buildChapters() {
  const SUB = { police: 'กี่นาย เข้าจุดกี่โมง ดูแลอะไร', course: 'มาร์แชล/กรวย/ปิดเลน ตามแยก', medical: 'จุดพยาบาล รถพยาบาล' };
  CHAPTERS = [CHAPTERS[0], { id: 'landmark', icon: '🏛', title: 'แลนด์มาร์ก', sub: 'สถานที่สำคัญที่วิ่งผ่าน' }, CHAPTERS[1],
    ...Teams.list().filter((t) => t.id !== 'volunteer').map((t) => ({ id: t.id, icon: t.icon, title: t.name, sub: SUB[t.id] || `กี่${t.unit || 'คน'} เข้าจุดกี่โมง ดูแลอะไร` })),
    { id: 'other', icon: '●', title: 'จุดอื่น ๆ', sub: 'รับฝากของ อาหาร เส้นชัย' }];
}
function renderMarkers() {
  markers.forEach((m) => m.remove()); markers.clear();
  for (const p of D.points) {
    if (p.lng == null) continue;
    const el = document.createElement('div'); el.className = 'pt-marker pres';
    const lk = Teams.look(p, KIND_ICON[p.kind], KIND_COLOR[p.kind]);
    el.innerHTML = `<span class="ico${p.kind === 'medical' ? ' med' : ''}" style="background:${lk.color}">${lk.icon}</span><span class="lbl">${esc(p.code || p.name)}</span>`;
    el.addEventListener('click', (e) => { e.stopPropagation(); const i = slides.findIndex((s) => s.point && s.point.id === p.id); if (i >= 0) goTo(i); });
    markers.set(p.id, new maplibregl.Marker({ element: el, anchor: 'bottom' }).setLngLat([p.lng, p.lat]).addTo(map));
  }
}
// ---------- หน้าปก + เลือกหมวด ----------
function chapterCount(id) { return id === 'landmark' ? D.landmarks.length : id === 'route' ? D.distances.filter((d) => d.guide).length : D.points.filter((p) => chapterOf(p) === id).length; }
function renderCover() {
  const ev = D.event;
  $('#cvName').textContent = ev.name;
  $('#cvSub').textContent = [thDate(ev.date), ev.venue].filter(Boolean).join(' · ');
  const need = D.points.reduce((n, p) => n + p.need_count, 0);
  $('#cvStats').innerHTML = D.public ? `<div class="stat"><b>${D.distances.length}</b><span>ระยะ · ${D.distances.map((d) => esc(d.name)).join(' / ')}</span></div><div class="stat"><b>${D.points.length}</b><span>จุดบริการนักวิ่ง</span></div><div class="stat"><b>${D.landmarks.length}</b><span>แลนด์มาร์ก</span></div>` : `<div class="stat"><b>${D.people_total || need}</b><span>กำลังพล (นาย)</span></div><div class="stat"><b>${D.points.length}</b><span>จุดประจำการ</span></div>
    <div class="stat"><b>${fmt(D.distances.reduce((n, d) => n + (d.runners || 0), 0))}</b><span>นักวิ่ง · ${D.distances.map((d) => d.name).join(' / ')}</span></div>
    <div class="stat"><b>${ev.checkin_open || '-'}–${ev.checkin_close || '-'}</b><span>ช่วงประจำจุด</span></div>`;
  if (D.public) { $('.cover .eyebrow').textContent = 'เส้นทางและจุดบริการนักวิ่ง'; $('#cvStats').after($('#cvReplay')); $('#go').textContent = 'ดูทีละจุด ▶'; }
  $('#cvReplay').innerHTML = D.distances.filter((d) => d.route && d.route.coords.length > 1).map((d) => `<button type="button" class="rp" data-id="${d.id}" style="--c:${d.color}">🏃 เล่นเส้นทาง ${esc(d.name)}</button>`).join('');
  $('#cvReplay').querySelectorAll('button').forEach((b) => b.onclick = () => replayStart(D.distances.find((x) => x.id === +b.dataset.id)));
  chosen = new Set(CHAPTERS.filter((c) => chapterCount(c.id)).map((c) => c.id));
  $('#cvChapters').innerHTML = CHAPTERS.map((c) => { const n = chapterCount(c.id); return `<label class="chap ${n ? '' : 'none'}"><input type="checkbox" value="${c.id}" ${n && chosen.has(c.id) ? 'checked' : ''} ${n ? '' : 'disabled'}><span class="ci">${c.icon}</span><span><b>${c.title}</b> <em>${n ? (c.id === 'route' ? n + ' ระยะ' : n + ' จุด') : 'ไม่มีข้อมูล'}</em><br><small>${c.sub}</small></span></label>`; }).join('');
  $('#cvChapters').querySelectorAll('input').forEach((i) => i.onchange = () => { i.checked ? chosen.add(i.value) : chosen.delete(i.value); });
}
function renderSched() {
  const rows = D.distances.filter((d) => d.start_time).sort((a, b) => a.start_time.localeCompare(b.start_time)).map((d) => `<div><b>${d.start_time}</b>ปล่อยตัว ${esc(d.name)}</div>`);
  if (D.event.checkin_open) rows.unshift(`<div><b>${D.event.checkin_open}</b>ทีมงานเข้าประจำจุด</div>`);
  if (D.event.checkin_close) rows.push(`<div><b>${D.event.checkin_close}</b>สิ้นสุดการประจำจุด</div>`);
  $('#sched').innerHTML = rows.join(''); $('#sched').hidden = !rows.length;
}

// ---------- สร้างลำดับสไลด์จากหมวดที่เลือก ----------
function buildSlides() {
  slides = [];
  const byKm = (a, b) => (a.km_mark ?? 999) - (b.km_mark ?? 999) || a.sort - b.sort;
  for (const c of CHAPTERS) {
    if (!chosen.has(c.id)) continue;
    if (c.id === 'route') {
      const ds = D.distances.filter((d) => d.guide);
      if (!ds.length) continue;
      slides.push({ kind: 'chapter', chapter: c, html: ds.map((d) => `<div class="krow"><b style="color:${d.color}">${esc(d.name)}</b> ${d.guide.total.toFixed(2)} กม. · ${fmt(d.runners)} คน${d.start_time ? ` · ปล่อยตัว ${d.start_time} น.` : ''} · เลี้ยว ${d.guide.turns.length} ครั้ง</div>`).join(''), fit: 'routes' });
      for (const d of ds) {
        const g = d.guide;
        slides.push({ kind: 'route', dist: d, pt: g.start.pt, bearing: g.start.heading, title: `🏁 ปล่อยตัว ${d.name}`, code: d.start_time ? `เวลา ${d.start_time} น.` : '', body: `${g.start.road ? `จุดปล่อยตัวที่ <b>${esc(g.start.road)}</b><br>` : ''}ออกตัวมุ่งหน้าทิศ<b>${g.start.compass}</b>${g.turns[0] ? ` วิ่งตรงไป ${g.turns[0].km.toFixed(1)} กม. ถึงทางเลี้ยวแรก` : ''}` });
        g.turns.forEach((t, i) => { const next = g.turns[i + 1]; slides.push({ kind: 'route', dist: d, pt: t.pt, bearing: t.heading_after, title: `${t.dir === 'L' ? '↰' : '↱'} ${t.dir_th}${t.to ? ' เข้า ' + esc(t.to) : ''}`, code: `${d.name} · กม. ${t.km.toFixed(1)}${t.from ? ' · จาก ' + esc(t.from) : ''}`, body: `${t.roads.length >= 2 ? `แยก <b>${esc(t.roads[0])} × ${esc(t.roads[1])}</b><br>` : ''}${next ? `ต่อไปอีก ${(next.km - t.km).toFixed(1)} กม. → ${next.dir_th}${next.to ? ' เข้า ' + esc(next.to) : ''}` : `อีก ${(g.total - t.km).toFixed(1)} กม. ถึงเส้นชัย`}` }); });
        slides.push({ kind: 'route', dist: d, pt: g.finish.pt, bearing: g.turns.length ? g.turns[g.turns.length - 1].heading_after : g.start.heading, title: `🏁 เส้นชัย ${d.name}`, code: `${g.total.toFixed(2)} กม.`, body: `${g.finish.road ? `เส้นชัยที่ <b>${esc(g.finish.road)}</b>` : ''}${g.loop ? '<br>จุดเดียวกับปล่อยตัว' : ''}` });
      }
      continue;
    }
    if (c.id === 'landmark') {
      if (!D.landmarks.length) continue;
      slides.push({ kind: 'chapter', chapter: c, html: `<div class="klist">${D.landmarks.map((l) => `<span>${esc(l.icon)} ${esc(l.name)}</span>`).join('')}</div>`, fit: D.landmarks });
      for (const l of D.landmarks) slides.push({ kind: 'lm', chapter: c, lm: l, pt: [l.lng, l.lat] });
      continue;
    }
    const pts = D.points.filter((p) => p.lng != null && chapterOf(p) === c.id).sort(byKm);
    if (!pts.length) continue;
    const ppl = pts.reduce((n, p) => n + p.people.length, 0), need = pts.reduce((n, p) => n + p.need_count, 0);
    const shifts = pts.map((p) => p.shift_start).filter(Boolean).sort();
    let extra = '';
    if (c.id === 'water') { const s = (k) => pts.reduce((n, p) => n + (p.supply?.[k] || 0), 0); extra = `<div class="kgrid"><div><b>${fmt(s('water_l'))}</b><span>น้ำเปล่า (ลิตร)</span></div><div><b>${fmt(s('elec_l'))}</b><span>เกลือแร่ (ลิตร)</span></div><div><b>${fmt(s('ice_kg'))}</b><span>น้ำแข็ง (กก.)</span></div><div><b>${fmt(s('cups'))}</b><span>แก้ว</span></div><div><b>${fmt(s('tables'))}</b><span>โต๊ะ</span></div><div><b>${fmt(s('tents'))}</b><span>เต็นท์</span></div></div>`; }
    slides.push({ kind: 'chapter', chapter: c, html: `<div class="kgrid"><div><b>${pts.length}</b><span>จุด</span></div><div><b>${ppl || need}</b><span>${Teams.unit(c.id)}${ppl && ppl !== need ? ` (ต้องการ ${need})` : ''}</span></div><div><b>${shifts[0] || D.event.checkin_open || '–'}</b><span>เข้าจุด</span></div></div>${extra}<div class="klist">${pts.map((p) => `<span>${esc(p.code || '')} ${esc(p.name)}</span>`).join('')}</div>`, fit: pts });
    for (const p of pts) slides.push({ kind: 'point', chapter: c, point: p, pt: [p.lng, p.lat] });
  }
}

// ---------- แสดงสไลด์ ----------
function goTo(i) {
  if (!slides.length) return;
  idx = Math.max(0, Math.min(slides.length - 1, i));
  const s = slides[idx];
  markers.forEach((m, id) => m.getElement().classList.toggle('sel', !!(s.point && id === s.point.id)));
  $('#count').textContent = `${idx + 1} / ${slides.length}`;
  $('#chapter').hidden = s.kind !== 'chapter'; $('#card').hidden = s.kind === 'chapter' || s.kind === 'lm';
  lmMarkers.forEach((m, id) => m.getElement().classList.toggle('hot', !!(s.lm && id === s.lm.id)));
  if (s.kind === 'lm') { map.flyTo({ center: s.pt, zoom: 16.4, pitch: is3d ? 60 : 0, bearing: is3d ? -20 : 0, duration: 1400, essential: true, offset: small() ? [0, -110] : [-180, 30] }); showInfo(lmHtml(s.lm), s.lm.color); return; }
  hideInfo();
  if (s.kind === 'chapter') {
    $('#chapter').innerHTML = `<div class="ch-ico">${s.chapter.icon}</div><h2>${esc(s.chapter.title)}</h2><div class="ch-sub">${esc(s.chapter.sub)}</div>${s.html}`;
    const c = s.fit === 'routes' ? D.distances.flatMap((d) => d.route?.coords || []) : s.fit.map((p) => [p.lng, p.lat]);
    if (c.length === 1) map.flyTo({ center: c[0], zoom: 15, duration: 1200 });
    if (c.length >= 2) map.fitBounds(c.reduce((b, p) => b.extend(p), new maplibregl.LngLatBounds(c[0], c[0])), { padding: small() ? { top: 40, bottom: 80, left: 30, right: 30 } : { top: 70, bottom: 90, left: 440, right: 40 }, pitch: is3d ? 50 : 0, bearing: is3d ? -17 : 0, duration: 1200 });
    return;
  }
  if (s.kind === 'route') {
    map.flyTo({ center: s.pt, zoom: 16.8, pitch: is3d ? 62 : 0, bearing: is3d ? s.bearing : 0, duration: 1500, essential: true });
    $('#card').innerHTML = `<div class="code">${s.code}</div><h2 style="color:${s.dist.color}">${s.title}</h2><div class="body">${s.body}</div>`;
    return;
  }
  const p = s.point;
  map.flyTo({ center: s.pt, zoom: 17.2, pitch: is3d ? 60 : 0, bearing: is3d ? -25 + (idx % 3) * 15 : 0, duration: 1400, essential: true });
  const sup = p.supply, c = s.chapter.id;
  let supply = '';
  if (c === 'water' && sup) supply = `<div class="kgrid sm"><div><b>${fmt(sup.runners_through)}</b><span>นักวิ่งผ่าน</span></div><div><b>${fmt(sup.water_l)}</b><span>น้ำเปล่า ล.</span></div><div><b>${fmt(sup.elec_l)}</b><span>เกลือแร่ ล.</span></div><div><b>${fmt(sup.ice_kg)}</b><span>น้ำแข็ง กก.</span></div><div><b>${fmt(sup.cups)}</b><span>แก้ว</span></div><div><b>${fmt(sup.tables)}</b><span>โต๊ะ</span></div><div><b>${fmt(sup.tents)}</b><span>เต็นท์</span></div><div><b>${fmt(sup.bins)}</b><span>ถังขยะ</span></div></div>`;
  else if (c === 'medical' && sup) supply = `<div class="kgrid sm"><div><b>${fmt(sup.runners_through)}</b><span>นักวิ่งผ่าน</span></div><div><b>${fmt(sup.tables)}</b><span>โต๊ะ</span></div><div><b>${fmt(sup.tents)}</b><span>เต็นท์</span></div></div>`;
  const duty = p.note || (c === 'police' ? 'ดูแลจราจร/ปิดเลน กันรถเข้าเส้นทาง' : c === 'course' ? 'มาร์แชลบอกทาง วางกรวย ดูแลความปลอดภัยทางเลี้ยว' : c === 'water' ? 'เสิร์ฟน้ำ/เกลือแร่ เก็บแก้ว' : '');
  $('#card').innerHTML = `<div class="code">${p.code ? 'รหัสจุด ' + esc(p.code) + ' · ' : ''}${p.km_mark != null ? 'กม. ' + p.km_mark + ' · ' : ''}${p.sector ? 'เซกเตอร์ ' + esc(p.sector) : ''}</div>
    <h2>${Teams.look(p, KIND_ICON[p.kind]).icon} ${esc(p.name)}</h2>
    <div><span class="team" style="background:${TEAM_COLOR[p.team]}">${TEAM[p.team] || p.team}</span> <span class="meta">${p.shift_start ? `เข้าจุด ${p.shift_start}${p.shift_end ? '–' + p.shift_end : ''} น. · ` : D.event.checkin_open ? `เข้าจุด ${D.event.checkin_open} น. · ` : ''}${p.people.length || p.need_count} ${p.team === 'police' ? 'นาย' : 'คน'}${p.people.length && p.people.length < p.need_count ? ` (ต้องการ ${p.need_count})` : ''}</span></div>
    ${duty ? `<div class="duty">📋 ${esc(duty)}</div>` : ''}${supply}
    <div class="people" ${D.public ? 'hidden' : ''}>${p.people.map((x) => `<span class="person">${esc(x.name)}${x.rank ? ` <small>${esc(x.rank)}</small>` : ''}${x.role === 'lead' ? ' <small>· หัวหน้า</small>' : ''}</span>`).join('') || '<span class="meta">ยังไม่ระบุชื่อผู้ประจำจุด</span>'}</div>`;
}
function overview(anim = true) {
  idx = -1; $('#card').hidden = true; hideInfo(); lmMarkers.forEach((m) => m.getElement().classList.remove('hot')); $('#chapter').hidden = true; $('#count').textContent = 'ภาพรวม';
  markers.forEach((m) => m.getElement().classList.remove('sel'));
  const c = [...D.points.filter((p) => p.lng != null).map((p) => [p.lng, p.lat]), ...D.landmarks.map((l) => [l.lng, l.lat]), ...D.distances.flatMap((d) => d.route?.coords || [])];
  if (c.length < 2) return;
  map.fitBounds(c.reduce((b, p) => b.extend(p), new maplibregl.LngLatBounds(c[0], c[0])), { padding: small() ? { top: 50, bottom: 80, left: 24, right: 24 } : { top: 70, bottom: 90, left: 40, right: 40 }, pitch: is3d ? 50 : 0, bearing: is3d ? -17 : 0, duration: anim ? 1200 : 0 });
}
// ---------- เล่นอัตโนมัติ: เลื่อนทุก N วินาที วนกลับหน้าแรกเมื่อจบ (ปุ่ม / ปุ่ม A / ?auto=10 ในลิงก์) ----------
// วินาทีต่อจุด: ?auto=N ในลิงก์ > ค่าที่เคยเลือกในเครื่องนี้ > 10
let autoTimer = null, autoSec = 10;
{ let saved = 0; try { saved = parseInt(localStorage.getItem('ro_auto_sec'), 10) || 0; } catch {}
  autoSec = Math.max(3, parseInt(new URLSearchParams(location.search).get('auto'), 10) || saved || 10); }
const AUTO_OPTS = [5, 8, 10, 15, 20, 30, 45, 60, 90, 120];
$('#autoSel').innerHTML = (AUTO_OPTS.includes(autoSec) ? AUTO_OPTS : [...AUTO_OPTS, autoSec].sort((a, b) => a - b)).map((s) => `<option value="${s}" ${s === autoSec ? 'selected' : ''}>${s} วิ</option>`).join('');
$('#autoSel').onchange = () => { autoSec = +$('#autoSel').value; try { localStorage.setItem('ro_auto_sec', autoSec); } catch {} if (autoTimer) autoStart(); };
function autoStart() { autoStop(); $('#btnAuto').classList.add('playing'); $('#btnAuto').textContent = '⏸ หยุด';
  if (!slides.length) { buildSlides(); if (!slides.length) return; $('#cover').hidden = true; }
  if (idx < 0) goTo(0);
  autoTimer = setInterval(() => { if (!$('#cover').hidden) return; goTo(idx + 1 >= slides.length ? 0 : idx + 1); }, autoSec * 1000); }
function autoStop() { if (autoTimer) clearInterval(autoTimer); autoTimer = null; $('#btnAuto').classList.remove('playing'); $('#btnAuto').textContent = '▶ อัตโนมัติ'; }
$('#btnAuto').onclick = () => autoTimer ? autoStop() : autoStart();
const manual = (fn) => () => { if (autoTimer) autoStop(); fn(); };
$('#next').onclick = manual(() => goTo(idx + 1));
$('#prev').onclick = manual(() => goTo(idx - 1));
$('#overview').onclick = manual(() => overview());
$('#btn3d').onclick = () => { is3d = !is3d; map.setLayoutProperty('buildings-3d', 'visibility', is3d ? 'visible' : 'none'); map.easeTo({ pitch: is3d ? 55 : 0, bearing: is3d ? -17 : 0, duration: 700 }); $('#btn3d').classList.toggle('active', is3d); };
$('#btnCover').onclick = () => { $('#cover').hidden = false; };
$('#go').onclick = () => { buildSlides(); if (!slides.length) { $('#go').textContent = 'เลือกอย่างน้อย 1 หมวด'; setTimeout(() => { $('#go').textContent = 'เริ่มนำเสนอ ▶'; }, 1800); return; } $('#cover').hidden = true; goTo(0); };
document.addEventListener('keydown', (e) => {
  if (/INPUT|TEXTAREA|SELECT/.test(e.target.tagName) || !$('#share').hidden) return;
  if (RP && e.key === ' ') { e.preventDefault(); togglePause(); return; }
  if (RP) return;
  if (!$('#cover').hidden && (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowRight' || e.key === 'PageDown')) { e.preventDefault(); $('#go').click(); return; }
  if (e.key === 'ArrowRight' || e.key === ' ' || e.key === 'PageDown') { e.preventDefault(); goTo(idx + 1); }
  else if (e.key === 'ArrowLeft' || e.key === 'PageUp') { e.preventDefault(); goTo(idx - 1); }
  else if (e.key === 'Escape') { autoStop(); overview(); }
  else if (e.key === 'Home') { autoStop(); $('#cover').hidden = false; }
  else if (e.key === 'a' || e.key === 'A') $('#btnAuto').click();
});
// ?auto=10 ในลิงก์ → เริ่มเล่นเองหลังโหลด (ใช้กับจอทีวี/ลิงก์ดูอย่างเดียว)
if (new URLSearchParams(location.search).has('auto')) { const t = setInterval(() => { if (D) { clearInterval(t); autoStart(); } }, 300); }


// ---------- โหมดเล่นเส้นทาง (สไตล์ Strava): เส้นของระยะที่เลือกค่อย ๆ วาดไปตามถนน กล้องตามหลังหัวเส้น ----------
// ลื่นกว่าแบบก่อนเพราะ: ซูมระดับกลาง (ไม่โหลดตึก), ปิด 3D buildings ระหว่างเล่น, ทิศกล้องถูกหน่วง (smoothing) ไม่สะบัดตามโค้ง
let RP = null;   // สถานะการเล่น
const segKm = (a, b) => { const dLat = (b[1] - a[1]) * Math.PI / 180, dLng = (b[0] - a[0]) * Math.PI / 180; const x = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * Math.PI / 180) * Math.cos(b[1] * Math.PI / 180) * Math.sin(dLng / 2) ** 2; return 2 * 6371 * Math.asin(Math.sqrt(x)); };
const headingOf = (a, b) => (Math.atan2((b[0] - a[0]) * Math.cos(a[1] * Math.PI / 180), b[1] - a[1]) * 180 / Math.PI + 360) % 360;
function pathOf(coords) { const cum = [0]; for (let i = 1; i < coords.length; i++) cum.push(cum[i - 1] + segKm(coords[i - 1], coords[i])); return { coords, cum, total: cum[cum.length - 1] }; }
function atKm(P, km) { const C = P.coords, cum = P.cum; km = Math.max(0, Math.min(P.total, km)); for (let i = 1; i < C.length; i++) if (cum[i] >= km) { const t = (km - cum[i - 1]) / ((cum[i] - cum[i - 1]) || 1); return { pt: [C[i - 1][0] + (C[i][0] - C[i - 1][0]) * t, C[i - 1][1] + (C[i][1] - C[i - 1][1]) * t], i }; } return { pt: C[C.length - 1], i: C.length - 1 }; }
// กม.บนเส้นของจุดหนึ่ง (เส้นวน/ไป-กลับ: ถ้ามี km_mark เลือกช่วงที่ใกล้ km_mark) · ห่างเส้นเกิน maxKm = ไม่ผ่าน
function kmOn(P, pt, hint, maxKm) { let best = null; for (let i = 0; i < P.coords.length; i++) { const dd = segKm(P.coords[i], pt); if (dd > maxKm) continue; const score = hint != null ? Math.abs(P.cum[i] - hint) : dd; if (!best || score < best.score) best = { km: P.cum[i], score }; } return best && best.km; }
function ensureReplayLayers() {
  if (map.getSource('replay')) return;
  map.addSource('replay', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  map.addLayer({ id: 'replay-casing', type: 'line', source: 'replay', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#ffffff', 'line-width': 13 } });
  map.addLayer({ id: 'replay-line', type: 'line', source: 'replay', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': ['get', 'color'], 'line-width': 8 } });
}

// ---------- แลนด์มาร์ก + การ์ดรายละเอียด (มุมขวาล่าง · มือถือ = ล่างเต็มกว้าง) ----------
let lmMarkers = new Map(), infoTimer = null;
function renderLandmarks() {
  lmMarkers.forEach((m) => m.remove()); lmMarkers.clear();
  for (const l of D.landmarks) {
    const el = LM.pinEl(l);
    el.onclick = (e) => { e.stopPropagation(); if (RP && !RP.paused) replayPause(); showInfo(lmHtml(l), l.color); map.easeTo({ center: [l.lng, l.lat], zoom: Math.max(map.getZoom(), 15.5), duration: 900, offset: small() ? [0, -110] : [-180, 30] }); };
    lmMarkers.set(l.id, new maplibregl.Marker({ element: el, anchor: 'center' }).setLngLat([l.lng, l.lat]).addTo(map));
    el.setAttribute('aria-label', l.name + (l.subtitle ? ' ' + l.subtitle : ''));
  }
}
{ const compact = () => $('#map').classList.toggle('lm-compact', map.getZoom() < 13.2); map.on('zoom', compact); map.on('load', compact); }
function lmHtml(l, km) {
  return `<div class="lm-head">${LM.icon(l, 'big')}<div><h3>${esc(l.name)}</h3>${l.subtitle ? `<p>${esc(l.subtitle)}</p>` : ''}</div><button type="button" class="lm-x" aria-label="ปิด">✕</button></div>` +
    (l.photo ? `<figure class="lm-fig"><img class="lm-photo" src="${esc(l.photo)}" alt="${esc(l.name)}">${l.credit ? `<figcaption>${l.credit_url ? `<a href="${esc(l.credit_url)}" target="_blank" rel="noopener">${esc(l.credit)}</a>` : esc(l.credit)}</figcaption>` : ''}</figure>` : '') +
    `<div class="lm-body">${l.detail ? `<p>${esc(l.detail).replace(/\n/g, '<br>')}</p>` : ''}<dl>${km != null ? `<dt>ระยะบนเส้นทาง</dt><dd>กิโลเมตรที่ ${km.toFixed(1)}</dd>` : ''}<dt>พิกัด</dt><dd><a href="https://www.google.com/maps?q=${l.lat},${l.lng}" target="_blank" rel="noopener">${l.lat.toFixed(5)}, ${l.lng.toFixed(5)}</a></dd></dl></div>`;
}
function pointHtml(p, km, dist) {
  const lk = Teams.look(p, KIND_ICON[p.kind], KIND_COLOR[p.kind]), sup = p.supply;
  const title = p.kind === 'water' && p.code ? `จุดน้ำ ${p.code}` : p.name;
  const sub = p.kind === 'water' && p.code ? p.name : [p.code, KIND_TH[p.kind]].filter(Boolean).join(' · ');
  let grid = '';
  if (sup && !D.public && (p.kind === 'water' || p.kind === 'food')) grid = `<div class="kgrid"><div><b>${fmt(sup.runners_through)}</b><span>นักวิ่งผ่าน</span></div><div><b>${fmt(sup.water_l)}</b><span>น้ำเปล่า ล.</span></div><div><b>${fmt(sup.cups)}</b><span>แก้ว</span></div></div>`;
  const shift = p.shift_start ? `${p.shift_start}${p.shift_end ? '–' + p.shift_end : ''} น.` : '';
  const ppl = p.people_count != null ? p.people_count : p.people.length;
  return `<div class="lm-head"><span class="lm-ic big" style="--c:${lk.color}">${lk.icon}</span><div><h3>${esc(title)}</h3><p>${esc(sub)}</p></div><button type="button" class="lm-x" aria-label="ปิด">✕</button></div>` +
    `<div class="lm-body">${grid}${!D.public && p.note ? `<p>${esc(p.note)}</p>` : ''}<dl>` +
    `${km != null ? `<dt>ระยะบนเส้นทาง</dt><dd>${dist ? esc(dist.name) + ' · ' : ''}กิโลเมตรที่ ${km.toFixed(1)}</dd>` : p.km_mark != null ? `<dt>ระยะบนเส้นทาง</dt><dd>กิโลเมตรที่ ${p.km_mark}</dd>` : ''}` +
    `${shift ? `<dt>${D.public ? 'เปิดให้บริการ' : 'เวลาประจำจุด'}</dt><dd>${shift}</dd>` : ''}` +
    `${D.public ? '' : `<dt>ทีมงาน</dt><dd>${Teams.label(p.team)} · ${ppl || p.need_count} ${Teams.unit(p.team)}${ppl && ppl < p.need_count ? ` (ต้องการ ${p.need_count})` : ''}</dd>`}</dl></div>`;
}
// secs = แสดงแถบนับถอยหลังและปิดเองเมื่อครบ (ใช้ตอนเล่นเส้นทาง)
function showInfo(html, color, secs) {
  const c = $('#info'); clearTimeout(infoTimer);
  c.style.setProperty('--c', color || '#7c3aed');
  c.innerHTML = html + (secs ? `<div class="lm-bar" style="animation-duration:${secs}s"></div>` : '');
  c.hidden = false; c.classList.remove('show'); void c.offsetWidth; c.classList.add('show'); c.scrollTop = 0;
  c.querySelector('.lm-x').onclick = () => { hideInfo(); if (RP && RP.paused === 'lm') replayResume(); };
  if (secs && !(RP && RP.paused === 'lm')) infoTimer = setTimeout(hideInfo, secs * 1000);
}
function hideInfo() { clearTimeout(infoTimer); $('#info').hidden = true; }

// ---------- โหมดเล่นเส้นทาง: เส้นวาดตามถนน กล้องวิ่งตาม · ผ่านจุด = การ์ดมุมขวา · ถึงแลนด์มาร์ก = หยุดซูมโชว์ · หยุดชั่วคราวได้ ----------
function replayStart(dist, seconds) {
  const d = dist || D.distances.find((x) => x.route && x.route.coords.length > 1); if (!d) return;
  replayStop(true); autoStop(); hideInfo();
  $('#cover').hidden = true; $('#card').hidden = true; $('#chapter').hidden = true; overviewOff();
  ensureReplayLayers();
  const P = pathOf(d.route.coords);
  const secs = seconds || Math.max(20, Math.min(90, Math.round(P.total * 4)));   // ~4 วิ/กม. (10K ≈ 40 วิ)
  map.setPaintProperty('routes-line', 'line-opacity', .25); map.setPaintProperty('routes-casing', 'line-opacity', .25);
  if (map.getLayer('buildings-3d')) map.setLayoutProperty('buildings-3d', 'visibility', 'none');
  const headEl = document.createElement('div'); headEl.className = 'replay-head'; headEl.style.setProperty('--c', d.color);
  const head = new maplibregl.Marker({ element: headEl, anchor: 'center' }).setLngLat(P.coords[0]).addTo(map);
  $('#hud').hidden = false; $('#hudName').textContent = `${d.name} · ${P.total.toFixed(1)} กม.${d.start_time ? ' · ปล่อยตัว ' + d.start_time : ''}`;
  $('#hudPick').innerHTML = D.distances.filter((x) => x.route && x.route.coords.length > 1).map((x) => `<button type="button" class="${x.id === d.id ? 'on' : ''}" data-id="${x.id}" style="${x.id === d.id ? 'background:' + x.color : ''}">${esc(x.name)}</button>`).join('');
  $('#hudPick').querySelectorAll('button').forEach((b) => b.onclick = () => replayStart(D.distances.find((x) => x.id === +b.dataset.id)));
  $('#btnReplay').classList.add('playing'); $('#btnReplay').textContent = '⏹ หยุดเล่น';
  $('#btnPause').hidden = false; setPauseLabel(false); document.body.classList.add('replaying');
  const zoom = (P.total > 15 ? 14.2 : P.total > 7 ? 14.8 : 15.4) - (small() ? .5 : 0);
  const h0 = headingOf(P.coords[0], P.coords[Math.min(5, P.coords.length - 1)]);
  map.jumpTo({ center: P.coords[0], zoom, pitch: 55, bearing: h0 });
  const events = [];
  for (let k = 1; k < P.total; k++) events.push({ km: k, icon: '🏁', text: `กิโลเมตรที่ ${k}`, color: d.color });
  for (const p of D.points) { if (p.lng == null) continue; const km = kmOn(P, [p.lng, p.lat], p.km_mark, 0.06); if (km != null) events.push({ km, point: p }); }
  for (const l of D.landmarks) { const km = kmOn(P, [l.lng, l.lat], null, 0.35); if (km != null) events.push({ km, lm: l }); }
  events.sort((a, b) => a.km - b.km);
  $('#callouts').innerHTML = '';
  RP = { d, P, head, secs, zoom, bearing: h0, elapsed: 0, last: null, req: null, events, nextEv: 0, paused: 'wait', timer: null, km: 0, moved: false };
  // เริ่มเมื่อ tile โหลดครบ (idle) หรืออย่างช้า 1.5 วิ — RouteFx ทำให้แผนที่ไม่เคย idle จริง
  const go = () => { if (RP && RP.d === d && RP.paused === 'wait') { RP.paused = null; RP.last = performance.now(); RP.req = requestAnimationFrame(replayFrame); } };
  map.once('idle', go); setTimeout(go, 1500);
}
const camAt = (km) => ({ center: atKm(RP.P, Math.max(0, km - 0.12)).pt, bearing: RP.bearing, pitch: 55, zoom: RP.zoom });
function replayFrame(now) {
  if (!RP || RP.paused) return;
  RP.elapsed += now - RP.last; RP.last = now;
  const { P, d, head } = RP; const u = Math.min(1, RP.elapsed / (RP.secs * 1000));
  const km = P.total * u, a = atKm(P, km); RP.km = km;
  const drawn = P.coords.slice(0, a.i).concat([a.pt]);
  map.getSource('replay').setData({ type: 'FeatureCollection', features: [{ type: 'Feature', properties: { color: d.color }, geometry: { type: 'LineString', coordinates: drawn.length > 1 ? drawn : [drawn[0], drawn[0]] } }] });
  head.setLngLat(a.pt);
  // กล้อง: ตามหลังหัวเส้น · ทิศหน่วงด้วย exponential smoothing กันสะบัด
  const back = atKm(P, Math.max(0, km - 0.35));
  const target = headingOf(back.pt, a.pt); const diff = ((target - RP.bearing + 540) % 360) - 180; RP.bearing = (RP.bearing + diff * 0.04 + 360) % 360;
  map.jumpTo({ center: camAt(km).center, bearing: RP.bearing, pitch: 55 });
  $('#hudKm').textContent = km.toFixed(1); $('#hudPct').textContent = Math.round(u * 100);
  while (RP.nextEv < RP.events.length && RP.events[RP.nextEv].km <= km) {
    const ev = RP.events[RP.nextEv++];
    if (ev.lm && ev.lm.play) { landmarkStop(ev.lm, ev.km); return; }
    if (ev.lm) { showInfo(lmHtml(ev.lm, ev.km), ev.lm.color, 6); continue; }
    if (ev.point) {   // ผ่านจุด → การ์ดรายละเอียดมุมขวา (ไม่หยุด) + หมุดกะพริบ
      const lk = Teams.look(ev.point, KIND_ICON[ev.point.kind], KIND_COLOR[ev.point.kind]);
      showInfo(pointHtml(ev.point, ev.km, d), lk.color, 6);
      const m = markers.get(ev.point.id); if (m) { m.getElement().classList.add('sel'); setTimeout(() => m.getElement().classList.remove('sel'), 5000); }
      continue;
    }
    callout(ev);
  }
  const nt = (d.guide && d.guide.turns || []).find((t) => t.km > km); $('#hudTurn').textContent = nt ? `${nt.dir_th} ${(nt.km - km).toFixed(1)} กม.` : 'เส้นชัย';
  if (u < 1) RP.req = requestAnimationFrame(replayFrame);
  else { RP.req = null; RP.paused = 'end'; $('#btnPause').hidden = true; callout({ km: P.total, icon: '🏁', text: `เส้นชัย ${d.name}`, color: d.color }); setTimeout(() => { if (RP && RP.paused === 'end') replayFinish(); }, 2500); }
}
// ถึงแลนด์มาร์ก: หยุด ซูมเข้า เด้งการ์ด ค้างตามเวลาที่ตั้ง แล้วไปต่อเอง
function landmarkStop(l, km) {
  RP.paused = 'lm'; RP.req = null; RP.lm = l;
  const mk = lmMarkers.get(l.id); if (mk) mk.getElement().classList.add('hot');
  map.easeTo({ center: [l.lng, l.lat], zoom: small() ? 16 : 16.6, pitch: 62, bearing: RP.bearing, duration: 1200, offset: small() ? [0, -120] : [-200, 40] });
  setTimeout(() => { if (RP && RP.paused === 'lm' && RP.lm === l) showInfo(lmHtml(l, km), l.color, l.hold || 6); }, 700);
  RP.timer = setTimeout(() => { if (RP && RP.paused === 'lm') replayResume(); }, (l.hold || 6) * 1000 + 700);
  setPauseLabel(true);
}
function replayPause() { if (!RP || RP.paused) return; RP.paused = 'user'; if (RP.req) cancelAnimationFrame(RP.req); RP.req = null; setPauseLabel(true); }
function replayResume() {
  if (!RP || !RP.paused || RP.paused === 'wait' || RP.paused === 'end' || RP.paused === 'back') return;
  clearTimeout(RP.timer);
  const fromLm = RP.paused === 'lm';
  if (RP.lm) { const mk = lmMarkers.get(RP.lm.id); if (mk) mk.getElement().classList.remove('hot'); RP.lm = null; }
  if (fromLm) hideInfo();
  setPauseLabel(false);
  const go = () => { if (!RP) return; RP.paused = null; RP.last = performance.now(); RP.req = requestAnimationFrame(replayFrame); };
  if (fromLm || RP.moved) { RP.paused = 'back'; RP.moved = false; map.easeTo({ ...camAt(RP.km), duration: 900 }); setTimeout(go, 950); } else go();
}
function togglePause() { if (!RP || RP.paused === 'end') return; RP.paused ? replayResume() : replayPause(); }
function setPauseLabel(p) { $('#btnPause').textContent = p ? '▶ เล่นต่อ' : '❚❚ หยุดชั่วคราว'; $('#btnPause').setAttribute('aria-pressed', p); }
$('#btnPause').onclick = togglePause;
map.on('dragstart', () => { if (RP && RP.paused) RP.moved = true; });
function callout(ev) {
  const el = document.createElement('div'); el.className = 'callout'; el.style.setProperty('--c', ev.color);
  el.innerHTML = `<span class="ci">${ev.icon}</span><span>${esc(ev.text)}</span>`;
  const host = $('#callouts'); host.appendChild(el); while (host.children.length > (small() ? 1 : 3)) host.firstChild.remove();
  setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 500); }, 3500);
}
function replayFinish() {   // จบ: ถอยกล้องให้เห็นทั้งเส้น
  const P = RP && RP.P; if (!P) return;
  map.fitBounds(P.coords.reduce((b, p) => b.extend(p), new maplibregl.LngLatBounds(P.coords[0], P.coords[0])), { padding: small() ? 40 : 80, pitch: 45, bearing: -17, duration: 2500 });
  $('#btnReplay').classList.remove('playing'); $('#btnReplay').textContent = '🏃 เล่นอีกครั้ง';
}
function replayStop(silent) {
  if (!RP) return; if (RP.req) cancelAnimationFrame(RP.req); clearTimeout(RP.timer); RP.head.remove();
  if (RP.lm) { const mk = lmMarkers.get(RP.lm.id); if (mk) mk.getElement().classList.remove('hot'); }
  if (map.getSource('replay')) map.getSource('replay').setData({ type: 'FeatureCollection', features: [] });
  map.setPaintProperty('routes-line', 'line-opacity', 1); map.setPaintProperty('routes-casing', 'line-opacity', 1);
  if (map.getLayer('buildings-3d')) map.setLayoutProperty('buildings-3d', 'visibility', is3d ? 'visible' : 'none');
  $('#hud').hidden = true; $('#callouts').innerHTML = ''; $('#btnPause').hidden = true; hideInfo();
  $('#btnReplay').classList.remove('playing'); $('#btnReplay').textContent = '🏃 เล่นเส้นทาง';
  RP = null; document.body.classList.remove('replaying'); if (!silent) overview();
}
function overviewOff() { idx = -1; $('#count').textContent = 'เล่นเส้นทาง'; markers.forEach((m) => m.getElement().classList.remove('sel')); }
$('#btnReplay').onclick = () => (RP && RP.paused !== 'end' ? replayStop() : replayStart(RP && RP.d));
document.addEventListener('keydown', (e) => { if (/INPUT|TEXTAREA|SELECT/.test(e.target.tagName) || !$('#share').hidden) return; if (e.key === 'r' || e.key === 'R') $('#btnReplay').click(); else if (RP && (e.key === 'Escape' || e.key === 'ArrowRight' || e.key === 'ArrowLeft')) replayStop(); });
// ?replay=10K หรือ ?replay=1 (ระยะแรกที่มีเส้น) [&secs=40] → เล่นเองหลังโหลด
{ const q = new URLSearchParams(location.search); if (q.has('replay')) { const t = setInterval(() => { if (D && D.distances && map.getSource('routes')) { clearInterval(t); const want = q.get('replay'); const d = D.distances.find((x) => x.route && (x.name === want || String(x.id) === want)) || null; replayStart(d, parseInt(q.get('secs'), 10) || null); } }, 300); } }

// ---------- แชร์ / ฝังในเว็บอื่น ----------
let shareBase = null;
async function openShare() {
  $('#share').hidden = false; $('#shOut').hidden = true; $('#shMsg').textContent = 'กำลังสร้างลิงก์…';
  if (!shareBase) {
    if (PUB) shareBase = location.origin + location.pathname;
    else { try { const r = await fetch(`/api/events/${eventId}/public-link`, { method: 'POST' }); const j = await r.json(); if (!r.ok) throw new Error(j.error || r.status); shareBase = location.origin + j.url; }
      catch (err) { $('#shMsg').textContent = 'สร้างลิงก์แชร์ได้เฉพาะผู้จัด (เข้าสู่ระบบก่อน) · ' + err.message; return; } }
  }
  $('#shDist').innerHTML = '<option value="">หน้าปก (ให้ผู้ชมกดเลือกเอง)</option>' + D.distances.filter((d) => d.route && d.route.coords.length > 1).map((d) => `<option value="${esc(d.name)}">เล่นเส้นทาง ${esc(d.name)} ทันที</option>`).join('');
  $('#shMsg').textContent = ''; $('#shOut').hidden = false; shareFill();
}
function shareFill() {
  const v = $('#shDist').value, url = shareBase + (v ? `?replay=${encodeURIComponent(v)}` : '');
  $('#shUrl').value = url;
  $('#shCode').value = `<iframe src="${url}" title="${esc(D.event.name)}" style="width:100%;height:${$('#shH').value}px;border:0;border-radius:16px" allow="fullscreen" loading="lazy"></iframe>`;
  $('#shNative').hidden = !navigator.share;
}
async function copyFrom(sel, btn) { const el = $(sel); try { await navigator.clipboard.writeText(el.value); } catch { el.select(); document.execCommand('copy'); } const t = btn.textContent; btn.textContent = '✓ คัดลอกแล้ว'; setTimeout(() => { btn.textContent = t; }, 1500); }
$('#btnShare').onclick = openShare;
$('#shClose').onclick = () => { $('#share').hidden = true; };
$('#share').onclick = (e) => { if (e.target.id === 'share') $('#share').hidden = true; };
$('#shDist').onchange = shareFill; $('#shH').onchange = shareFill;
$('#shCopyUrl').onclick = (e) => copyFrom('#shUrl', e.currentTarget);
$('#shCopyCode').onclick = (e) => copyFrom('#shCode', e.currentTarget);
$('#shNative').onclick = () => navigator.share({ title: D.event.name, text: `เส้นทางและจุดบริการ ${D.event.name}`, url: $('#shUrl').value }).catch(() => {});
$('#shOpen').onclick = () => window.open($('#shUrl').value, '_blank', 'noopener');

// ---------- พื้นหลังดาวเทียม (Esri World Imagery) สลับได้ ----------
let SAT = false;
$('#btnSat').onclick = () => {
  SAT = !SAT; $('#btnSat').classList.toggle('active', SAT);
  if (!map.getSource('sat')) { map.addSource('sat', { type: 'raster', tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'], tileSize: 256, maxzoom: 19, attribution: 'Imagery © Esri, Maxar, Earthstar Geographics' });
    const first = map.getStyle().layers.find((l) => l.id !== 'background' && l.type !== 'background')?.id;   // ใต้ทุกเลเยอร์ของสไตล์ (ถนน/ชื่อยังอยู่บน)
    map.addLayer({ id: 'sat-layer', type: 'raster', source: 'sat', paint: { 'raster-opacity': 1 }, layout: { visibility: 'none' } }, first); }
  map.setLayoutProperty('sat-layer', 'visibility', SAT ? 'visible' : 'none');
  // ดาวเทียมมืด → ซ่อนพื้นผิว/อาคารของ positron ที่จะทับภาพ
  for (const l of map.getStyle().layers) if (/^(landuse|landcover|park|water|building|boundary|place|poi)/.test(l.id) && !/label|name/.test(l.id) && l.id !== 'sat-layer') map.setLayoutProperty(l.id, 'visibility', SAT ? 'none' : 'visible');
};
