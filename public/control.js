'use strict';
// หน้าผู้ควบคุมวันงาน: รายการจุดแยกกลุ่ม + แผนที่ 3 มิติ / ผังถนน + การ์ดจุด (ยืนยันนอกรัศมี / เช็กอินแทน / ปลดเครื่อง) + เหตุการณ์ + ไทม์ไลน์วันงาน
const $ = (s) => document.querySelector(s);
const eventId = Number(location.pathname.match(/^\/e\/(\d+)/)[1]);
const KIND_ICON = { water: '💧', medical: '✚', traffic: '👮', patrol: '🚔', marshal: '🚩', baggage: '🎒', food: '🍌', finish: '🏁', cheer: '📣', other: '●' };
// จุดไม่จำกัดคน (need_count 0) → แสดงจำนวนคนที่เช็กอินอยู่อย่างเดียว
const cnt = (p) => p.need_count ? `${p.ok}/${p.need_count}` : p.assigned > p.ok + (p.outside || 0) + (p.out || 0) ? `${p.ok}/${p.assigned}` : String(p.ok);   // มีรายชื่อผูกจุดไว้ล่วงหน้า → มาแล้ว/ผูกไว้
const KIND_TH = { water: 'จุดน้ำ', medical: 'จุดพยาบาล', traffic: 'จราจร / ทางแยก', patrol: 'สายตรวจ', marshal: 'มาร์แชล', baggage: 'รับฝากของ', food: 'อาหาร / เกลือแร่', finish: 'ปล่อยตัว / เส้นชัย', cheer: 'จุดเชียร์', other: 'อื่นๆ' };
const TEAM = new Proxy({}, { get: (_, k) => Teams.name(k) }), TEAM_ICON = new Proxy({}, { get: (_, k) => Teams.icon(k) });
const COLOR = { ready: '#1e8e3e', partial: '#d98e04', waiting: '#d23b3b', empty: '#8a94a3', closed: '#475569' };
const STATE_TH = { ready: 'พร้อม', partial: 'มาบางส่วน', waiting: 'ยังไม่เช็กอิน', empty: 'ไม่มีคน', closed: 'เลิกงานแล้ว' };
let S = null, filter = '', query = '', selected = null, markers = new Map(), is3d = false, VIEWER = null, SCHEM = null, tab = 'map';

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const toast = (m) => { const t = $('#toast'); t.textContent = m; t.classList.add('show'); clearTimeout(toast.h); toast.h = setTimeout(() => t.classList.remove('show'), 2500); };
const api = async (url, method = 'GET', body) => { const r = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined, cache: 'no-store' }); const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || r.status); return j; };
const thTime = (iso) => iso ? new Date(iso.replace(' ', 'T') + 'Z').toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' }) : '';

// ---------- แผนที่ ----------
const map = new maplibregl.Map({ container: 'map', style: 'https://tiles.openfreemap.org/styles/positron', center: [100.5018, 13.7563], zoom: 12, attributionControl: { compact: true } });
map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'bottom-right');
let mapReady = false;
map.on('load', () => {
  map.addSource('routes', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  map.addLayer({ id: 'routes-casing', type: 'line', source: 'routes', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#fff', 'line-width': 9 } });
  map.addLayer({ id: 'routes-line', type: 'line', source: 'routes', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': ['get', 'color'], 'line-width': 6, 'line-opacity': .95 } });
  RouteFx.install(map, 'routes');
  mapReady = true; if (S) renderMap(true);
});
function renderMap(first) {
  if (!mapReady) return;
  const withRoute = S.distances.filter((d) => d.route && d.route.coords.length > 1);
  map.getSource('routes').setData({ type: 'FeatureCollection', features: withRoute.map((d) => ({ type: 'Feature', properties: { color: d.color }, geometry: { type: 'LineString', coordinates: d.route.coords } })) });
  const longest = withRoute.slice().sort((a, b) => (b.route_km || 0) - (a.route_km || 0))[0];
  const marks = []; const seenPin = new Set();
  for (const d of withRoute) for (const f of RouteFx.marksFor(d.route.coords, d.color, d === longest)) { const k = f.properties.kind === 'pin' ? f.geometry.coordinates.map((v) => v.toFixed(4)).join() : null; if (k && seenPin.has(k)) continue; if (k) seenPin.add(k); marks.push(f); }
  RouteFx.setMarks(map, marks);
  const seen = new Set();
  for (const p of S.points) {
    if (p.lng == null) continue; seen.add(p.id);
    let m = markers.get(p.id);
    const html = `<span class="ico${p.kind === 'medical' ? ' med' : ''}" style="--c:${COLOR[p.state]}">${Teams.look(p, KIND_ICON[p.kind]).icon}</span><span class="lbl">${esc(p.code || p.name)} <b>${cnt(p)}</b></span>`;
    if (!m) {
      const el = document.createElement('div'); el.className = 'pt-marker ctl'; el.innerHTML = html;
      el.addEventListener('click', (e) => { e.stopPropagation(); select(p.id, false); });
      m = new maplibregl.Marker({ element: el, anchor: 'bottom' }).setLngLat([p.lng, p.lat]).addTo(map); markers.set(p.id, m);
    } else { m.getElement().innerHTML = html; m.setLngLat([p.lng, p.lat]); }
    m.getElement().classList.toggle('sel', p.id === selected);
  }
  for (const [id, m] of markers) if (!seen.has(id)) { m.remove(); markers.delete(id); }
  if (first) { if (S.event.center_lng != null) map.jumpTo({ center: [S.event.center_lng, S.event.center_lat], zoom: S.event.zoom || 14 }); else fitAll(); }
}
function fitAll() {
  const c = [...S.points.filter((p) => p.lng != null).map((p) => [p.lng, p.lat]), ...S.distances.flatMap((d) => d.route?.coords || [])];
  if (c.length < 2) return; map.fitBounds(c.reduce((b, p) => b.extend(p), new maplibregl.LngLatBounds(c[0], c[0])), { padding: 60, duration: 600 });
}
$('#fit').onclick = fitAll;
$('#btn3d').onclick = () => {
  is3d = !is3d;
  if (!map.getLayer('buildings-3d')) {
    const src = Object.keys(map.getStyle().sources).find((k) => map.getStyle().sources[k].type === 'vector');
    const firstSymbol = map.getStyle().layers.find((l) => l.type === 'symbol')?.id;
    map.addLayer({ id: 'buildings-3d', type: 'fill-extrusion', source: src, 'source-layer': 'building', minzoom: 13, paint: { 'fill-extrusion-color': '#d6d3d1', 'fill-extrusion-height': ['coalesce', ['get', 'render_height'], 10], 'fill-extrusion-base': ['coalesce', ['get', 'render_min_height'], 0], 'fill-extrusion-opacity': .8 } }, firstSymbol);
  }
  map.setLayoutProperty('buildings-3d', 'visibility', is3d ? 'visible' : 'none');
  map.easeTo({ pitch: is3d ? 58 : 0, bearing: is3d ? -17 : 0, duration: 800 }); $('#btn3d').classList.toggle('active', is3d);
};
Sat.bind(map, $('#btnSat'));
$('#big').onclick = () => { document.body.classList.toggle('bigscreen'); setTimeout(() => map.resize(), 50); };
$('#tabs').querySelectorAll('button').forEach((b) => b.onclick = () => { tab = b.dataset.tab; $('#tabs .active').classList.remove('active'); b.classList.add('active'); $('#mapPane').hidden = tab !== 'map'; $('#schemPane').hidden = tab !== 'schem'; $('#printPane').hidden = tab !== 'print'; if (tab === 'map') setTimeout(() => map.resize(), 30); else loadSchem(); });

// ---------- โหลด / สรุป ----------
async function load() {
  if (VIEWER === null) { const me = await api('/api/me'); VIEWER = me.viewer || false;
    if (VIEWER) { document.body.classList.add('viewer'); for (const id of ['navMap', 'navTeam', 'navPrint', 'shTeam']) $('#' + id).hidden = true; document.querySelector('nav a[href="/"]').hidden = true;
      $('#navPres').hidden = !VIEWER.pages.includes('present'); $('#navPlan').hidden = !VIEWER.pages.includes('plan'); $('#navSupply').hidden = !VIEWER.pages.includes('supply'); $('#goPres').hidden = !VIEWER.pages.includes('present'); } }
  S = await api(`/api/events/${eventId}/status${DAY ? '?day=' + DAY : ''}`); Teams.set(S.event.teams);
  fillDays();
  $('#title').textContent = S.event.name; document.title = 'RunOps · ผู้ควบคุม · ' + S.event.name;
  if (VIEWER) $('#navMed').hidden = true;
  { const KIND = S.event.kind; if (window.EvNav && !VIEWER) EvNav.setKind(KIND); if (false) { for (const id of ['navPlan', 'navSupply', 'navPrint', 'navPres']) { const el = document.getElementById(id); if (el) el.hidden = true; } const mp = document.getElementById('navMap'); if (mp) mp.textContent = 'ข้อมูลงาน'; } }
  $('#navMap').href = '/e/' + eventId; $('#navTeam').href = `/e/${eventId}/team`; $('#navPres').href = $('#goPres').href = `/e/${eventId}/present`; $('#navPlan').href = `/e/${eventId}/plan`; $('#navPrint').href = `/e/${eventId}/print`; $('#navSupply').href = `/e/${eventId}/supply`; $('#shTeam').href = `/e/${eventId}/team`;
  const w = S.summary.window;
  $('#sub').textContent = (VIEWER ? `ดูอย่างเดียว (${VIEWER.label}) · ` : '') + (S.summary.testing ? 'โหมดทดสอบ (งานยังเป็นร่าง) · เช็กอินได้ทุกเวลา' : w.open ? `ช่วงเช็กอินเปิดอยู่ ${w.from}–${w.to} น.` : `ช่วงเช็กอิน ${w.date} ${w.from}–${w.to} น.`);
  const s = S.summary;
  $('#tiles').innerHTML = `<div class="tile good"><b>${s.ok}</b><span>เช็กอินแล้ว / ${s.people}</span></div>
    <div class="tile ${s.outside ? 'warn' : ''}"><b>${s.outside}</b><span>นอกจุด รอยืนยัน</span></div>
    <div class="tile ${s.ready === s.points ? 'good' : 'bad'}"><b>${s.ready}/${s.points}</b><span>จุดพร้อม</span></div>
    <div class="tile ${s.unassigned ? 'warn' : ''}"><b>${s.unassigned}</b><span>คนยังไม่มีจุด</span></div>`;
  $('#lastSync').textContent = 'อัปเดต ' + new Date().toLocaleTimeString('th-TH');
  loadIncidents().catch(() => {});
  if (!window.STK) window.STK = StockPanel.mount($('#stkbox'), { eventId, toast, onFly: (lng, lat) => map.flyTo({ center: [lng, lat], zoom: 17, duration: 500 }) });
  STK.load().catch(() => {});
  renderList(); renderMap(!load.done); renderTimeline(); load.done = true;
  if (selected != null && !$('#sheet').hidden) fillSheet();
  if (tab === 'schem' && SCHEM) renderSchem(); if (tab === 'print' && SCHEM && !document.querySelector('#printPane .pseg')) renderPrint();
}
// ---------- ย้อนดูรายวัน ----------
let DAY = new URLSearchParams(location.search).get('day') || '';
const TH_MON = ['ม.ค.','ก.พ.','มี.ค.','เม.ย.','พ.ค.','มิ.ย.','ก.ค.','ส.ค.','ก.ย.','ต.ค.','พ.ย.','ธ.ค.'], TH_DOW = ['อา.','จ.','อ.','พ.','พฤ.','ศ.','ส.'];
const fmtDayTH = (d) => { const [y, m, dd] = d.split('-').map(Number); const w = new Date(Date.UTC(y, m - 1, dd)).getUTCDay(); return `${TH_DOW[w]} ${dd} ${TH_MON[m - 1]}`; };
const dayLabel = (v) => { const [a, b] = v.split('~'); return b ? `${fmtDayTH(a)} – ${fmtDayTH(b)}` : fmtDayTH(a); };
const nextDay = (d) => new Date(Date.parse(d + 'T00:00:00Z') + 864e5).toISOString().slice(0, 10);
function fillDays() {
  const list = S.summary.days || []; const cnt = Object.fromEntries(list.map((x) => [x.d, x.n]));
  const days = list.map((x) => x.d).sort();
  const opts = [['', 'ตอนนี้', 'สด']];
  // ช่วง 2 วันติดกัน (งานข้ามคืน เช่น คืนเสาร์–เช้าอาทิตย์) ขึ้นก่อน
  for (let i = 0; i + 1 < days.length; i++) if (nextDay(days[i]) === days[i + 1]) opts.push([`${days[i]}~${days[i + 1]}`, dayLabel(days[i] + '~' + days[i + 1]), cnt[days[i]] + cnt[days[i + 1]]]);
  for (const d of days) opts.push([d, fmtDayTH(d), cnt[d]]);
  if (DAY && !opts.some((o) => o[0] === DAY)) opts.push([DAY, dayLabel(DAY), '']);
  const bar = $('#dayBar');
  bar.hidden = opts.length < 2;
  const want = '<span class="daybar-l">ดูวัน</span>' + opts.map(([v, t, n]) => `<button type="button" class="daychip${v ? '' : ' live'}" data-day="${v}" aria-pressed="${v === DAY}">${v ? '' : '<i class="dot"></i>'}${esc(t)}${n !== '' ? ` <small>${v ? n + ' คน' : n}</small>` : ''}</button>`).join('');
  if (bar.dataset.h !== want) { bar.innerHTML = want; bar.dataset.h = want; }
  bar.querySelectorAll('.daychip').forEach((x) => x.setAttribute('aria-pressed', String(x.dataset.day === DAY)));
  document.body.classList.toggle('history', !!DAY);
  const note = $('#dayNote'); note.hidden = !DAY;
  if (DAY) note.innerHTML = `<b>กำลังย้อนดู ${esc(dayLabel(DAY))}</b><span>แสดงคนที่เช็กอินในช่วงนี้ รวมคนที่เช็กเอาต์แล้ว · คนที่ย้ายจุดนับที่จุดล่าสุด · ปิดปุ่มแก้ไขไว้</span><button type="button" class="btn sm" data-day="">กลับไปดูสด</button>`;
}
function pickDay(v) { DAY = v; const u = new URL(location.href); if (DAY) u.searchParams.set('day', DAY); else u.searchParams.delete('day'); history.replaceState(null, '', u); load().catch((e) => toast(e.message)); }
$('#dayBar').onclick = (e) => { const b = e.target.closest('[data-day]'); if (b && b.dataset.day !== DAY) pickDay(b.dataset.day); };
$('#dayNote').onclick = (e) => { if (e.target.closest('[data-day]')) pickDay(''); };
const peopleOf = (pid) => S.people.filter((x) => x.point_id === pid);
function visiblePoints() {
  const qn = query.toLowerCase();
  return S.points.filter((p) => {
    if (filter === 'outside' ? !p.outside : filter === 'ready' ? p.state !== 'ready' : filter === 'waiting' ? !(p.state === 'waiting' || p.state === 'partial') : filter === 'empty' ? p.state !== 'empty' : false) return false;
    return !qn || `${p.code} ${p.name}`.toLowerCase().includes(qn) || peopleOf(p.id).some((x) => x.name.toLowerCase().includes(qn));
  });
}
// รายการซ้าย: แยกกลุ่มตามเซกเตอร์ (ถ้าตั้ง) ไม่งั้นตามทีม · เรียงตาม กม.
function renderList() {
  const pts = visiblePoints().sort((a, b) => (a.km_mark ?? 999) - (b.km_mark ?? 999) || a.sort - b.sort);
  const useSector = S.points.some((p) => p.sector);
  const groups = new Map();
  for (const p of pts) { const k = useSector ? (p.sector || 'ไม่ระบุเซกเตอร์') : p.team; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(p); }
  const order = useSector ? [...groups.keys()].sort() : Teams.ids().concat([...groups.keys()].filter((k) => !Teams.ids().includes(k))).filter((k) => groups.has(k));
  $('#list').innerHTML = order.map((k) => { const ps = groups.get(k); const ppl = ps.reduce((n, p) => n + p.assigned, 0), ok = ps.reduce((n, p) => n + p.ok, 0);
    return `<div class="grp-h"><div><b>${useSector ? 'เซกเตอร์ ' + esc(k) : (TEAM_ICON[k] || '') + ' ' + (TEAM[k] || k)}</b><small>${ps.length} จุด · เช็กอิน ${ok}/${ppl}</small></div><span class="n">${ppl} ${Teams.unit(k) === 'นาย' ? 'นาย' : 'คน'}</span></div>` +
      ps.map((p) => `<button type="button" class="prow ${p.id === selected ? 'sel' : ''}" data-id="${p.id}" style="--c:${COLOR[p.state]}">
        <span class="ava">${Teams.look(p, KIND_ICON[p.kind]).icon}</span>
        <span class="pn"><b>${esc(p.code || '')}</b><span>${esc(p.name)}</span><small>${STATE_TH[p.state]}${p.outside ? ` · นอกจุด ${p.outside}` : ''}${p.out && p.state !== 'closed' ? ` · ออกแล้ว ${p.out}` : ''}</small></span>
        <span class="pc">${cnt(p)} ${Teams.unit(p.team)}${p.supply ? `<small class="sup ${p.supply.done === p.supply.total ? 'ok' : ''}">🚚 ${p.supply.done}/${p.supply.total}</small>` : ''}</span></button>`).join(''); }).join('') || '<div class="small muted">ไม่มีจุดตามตัวกรอง</div>';
  $('#list').querySelectorAll('.prow').forEach((b) => b.onclick = () => select(+b.dataset.id, true));
}
$('#filters').querySelectorAll('button').forEach((b) => b.onclick = () => { filter = b.dataset.f; $('#filters .active').classList.remove('active'); b.classList.add('active'); renderList(); });
$('#q').oninput = () => { query = $('#q').value.trim(); renderList(); };

// ---------- การ์ดจุด ----------
function select(id, fly) {
  selected = id; renderList(); renderMap(false); fillSheet(); $('#sheet').hidden = false; if (SCHEM) renderSchem();
  const p = S.points.find((x) => x.id === id);
  if (fly && tab === 'map' && p && p.lng != null) map.flyTo({ center: [p.lng, p.lat], zoom: Math.max(map.getZoom(), 16), duration: 500 });
}
function fillSheet() {
  const p = S.points.find((x) => x.id === selected); if (!p) return;
  const ps = peopleOf(p.id);
  $('#shAva').textContent = Teams.look(p, KIND_ICON[p.kind]).icon;
  $('#shCode').textContent = p.code || KIND_ICON[p.kind] || '';
  $('#shName').textContent = p.name;
  $('#shMeta').textContent = `${TEAM[p.team] || p.team}${p.sector ? ' · เซกเตอร์ ' + p.sector : ''} · ${ps.length || p.need_count} ${Teams.unit(p.team)}`;
  const st = $('#shStatus'); st.className = 'cp-status ' + (p.state === 'ready' ? 'ok' : p.state === 'partial' ? 'warn' : p.state === 'empty' ? '' : 'bad');
  st.textContent = p.state === 'empty' ? 'ยังไม่มีคนประจำจุดนี้' : p.state === 'ready' ? (p.need_count ? `เช็กอินครบ ${cnt(p)}` : `เช็กอินอยู่ ${p.ok} คน`) : `เช็กอินแล้ว ${cnt(p)}${p.outside ? ` · นอกจุดรอยืนยัน ${p.outside}` : ''}`;
  if (p.out) st.textContent += p.state === 'closed' ? ` · เช็กเอาต์ครบ ${p.out} คน` : ` · เช็กเอาต์แล้ว ${p.out}`;
  const last = ps.map((x) => x.checked_at).filter(Boolean).sort().pop();
  $('#shKv').innerHTML = [['เวลาประจำจุด', p.shift_start ? `${p.shift_start} – ${p.shift_end || ''} น.` : S.event.checkin_open ? `${S.event.checkin_open} – ${S.event.checkin_close || ''} น.` : '–'], ['ลักษณะจุด', KIND_TH[p.kind] || p.kind], ['ระยะบนเส้นทาง', p.km_mark != null ? `กม. ${p.km_mark}` : '–'], ['เช็กอินล่าสุด', last ? thTime(last) + ' น.' : '–'], ['รัศมีเช็กอิน', `${p.radius_m || S.event.geo_radius_m} ม.`], ['ของถึงจุด', p.supply ? `${p.supply.done}/${p.supply.total} รายการ` : '–'], ['หมายเหตุ', p.note || '–'], ['พิกัด', p.lat != null ? `<a href="https://www.google.com/maps?q=${p.lat},${p.lng}" target="_blank">${p.lat.toFixed(5)}, ${p.lng.toFixed(5)} ↗</a>` : '–']].map(([k, v]) => `<span>${k}</span><span>${v}</span>`).join('');
  $('#shNav').href = p.lat != null ? `https://www.google.com/maps/dir/?api=1&destination=${p.lat},${p.lng}` : '#';
  $('#shPeople').innerHTML = ps.map((x) => `<div class="person-row ${x.state}" data-id="${x.id}">
      <div><b>${esc(x.name)}</b>${x.ext ? ` <span class="chip" style="background:#dcfce7;color:#166534;padding:1px 8px;border-radius:999px;font-size:11px">🙋 ${esc(x.ext_team)}</span>` : ''} <small class="muted">${esc(x.rank || '')}${x.role === 'lead' ? ' · หัวหน้า' : ''}</small><br>
        <small>${x.checkout_at ? `<b>${x.checkout_result === 'manual' ? 'เช็กเอาต์แทน' : 'เช็กเอาต์'} ${thTime(x.checkout_at)} น.</b>${x.checkout_note ? ` · ${esc(x.checkout_note)}` : ''} · ` : ''}${x.checked_at ? `${x.result === 'manual' ? 'เช็กอินแทน' : 'เช็กอิน'} ${thTime(x.checked_at)} น.${x.distance_m != null ? ` · ห่าง ${x.distance_m} ม.` : ''}${x.state === 'outside' ? ' · <b>นอกจุด รอยืนยัน</b>' : x.confirmed_at ? ' · ยืนยันแล้ว' : ''}` : 'ยังไม่เช็กอิน'}${x.phone ? ` · <a href="tel:${esc(x.phone)}">${esc(x.phone)}</a>` : ''}</small></div>
      <div class="acts" ${x.ext ? 'hidden' : ''}>${DAY ? (x.has_photo ? `<button class="btn sm" data-act="photo" data-ck="${x.checkin_id}" type="button">📷</button>` : '') : `
        ${x.has_photo ? `<button class="btn sm" data-act="photo" data-ck="${x.checkin_id}" type="button">📷</button>` : ''}
        ${x.state === 'outside' ? `<button class="btn sm primary" data-act="confirm" data-ck="${x.checkin_id}" type="button">ยืนยัน</button>` : ''}
        ${x.state === 'none' ? `<button class="btn sm" data-act="manual" type="button">เช็กอินแทน</button>` : ''}
        ${x.state === 'ok' || x.state === 'outside' ? `<button class="btn sm" data-act="checkout" type="button">เช็กเอาต์แทน</button>` : ''}
        ${x.state === 'out' ? `<button class="btn sm" data-act="undoout" type="button" title="กดผิด / กลับมาทำงานต่อ">ยกเลิกเช็กเอาต์</button>` : ''}
        ${x.bound ? `<button class="btn sm" data-act="unbind" type="button" title="ให้ใช้มือถือเครื่องอื่นได้">ปลดเครื่อง</button>` : ''}
      `}</div></div>`).join('') || '<div class="small muted">ยังไม่มีคนประจำจุดนี้</div>';
  $('#shPeople').querySelectorAll('button').forEach((b) => b.onclick = () => act(b.dataset.act, +b.closest('.person-row').dataset.id, b.dataset.ck));
}
async function act(kind, aid, ck) {
  const x = S.people.find((p) => p.id === aid);
  try {
    if (kind === 'photo') { const lb = $('#lightbox'); lb.querySelector('img').src = `/api/checkins/${ck}/photo?t=${Date.now()}`; $('#lbCap').textContent = `${x.name} · ${thTime(x.checked_at)} น.`; lb.hidden = false; return; }
    if (kind === 'confirm') { await api(`/api/checkins/${ck}/confirm`, 'POST'); toast('ยืนยันแล้ว'); }
    if (kind === 'manual') { if (!window.confirm(`เช็กอินแทน ${x.name}? (บันทึกว่าผู้ควบคุมกดให้)`)) return; await api(`/api/assignments/${aid}/manual-checkin`, 'POST', {}); toast('บันทึกแล้ว'); }
    if (kind === 'unbind') { await api(`/api/assignments/${aid}/unbind`, 'POST'); toast('ปลดเครื่องแล้ว'); }
    if (kind === 'checkout') { if (!window.confirm(`เช็กเอาต์แทน ${x.name}? (บันทึกว่าผู้ควบคุมกดให้)`)) return; await api(`/api/assignments/${aid}/manual-checkout`, 'POST', {}); toast('เช็กเอาต์แล้ว'); }
    if (kind === 'undoout') { if (!window.confirm(`ยกเลิกเช็กเอาต์ของ ${x.name}? (กลับเป็นกำลังประจำจุด)`)) return; await api(`/api/assignments/${aid}/undo-checkout`, 'POST', {}); toast('ยกเลิกแล้ว'); }
    await load();
  } catch (e) { toast(e.message); }
}

// ---------- ไทม์ไลน์วันงาน ----------
function scheduleItems() {
  const ev = S.event, items = [];
  const custom = String(ev.schedule || '').split(/\r?\n/).map((l) => l.match(/^\s*(\d{1,2}[:.]\d{2})\s+(.+)$/)).filter(Boolean).map((m) => ({ t: m[1].replace('.', ':').padStart(5, '0'), label: m[2].trim() }));
  if (custom.length) return custom;
  if (ev.checkin_open) items.push({ t: ev.checkin_open, label: 'ทีมงานเข้าจุด' });
  for (const d of S.distances.filter((d) => d.start_time)) items.push({ t: d.start_time, label: 'ปล่อยตัว ' + d.name });
  if (ev.checkin_close) items.push({ t: ev.checkin_close, label: 'สิ้นสุด / Cut off' });
  return items.sort((a, b) => a.t.localeCompare(b.t));
}
const mins = (t) => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };
function renderTimeline() {
  const items = scheduleItems(); $('#timeline').hidden = !items.length; if (!items.length) return;
  const ev = S.event;
  const lo = Math.min(...items.map((i) => mins(i.t)), ev.checkin_open ? mins(ev.checkin_open) : 1e9) - 15, hi = Math.max(...items.map((i) => mins(i.t)), ev.checkin_close ? mins(ev.checkin_close) : 0) + 15;
  const x = (t) => ((mins(t) - lo) / (hi - lo) * 100).toFixed(2) + '%';
  const starts = S.distances.filter((d) => d.start_time).map((d) => d.start_time).sort();
  let html = '<div class="tl-line"></div>';
  if (ev.checkin_open && ev.checkin_close) html += `<div class="tl-band staff" style="left:${x(ev.checkin_open)};width:calc(${x(ev.checkin_close)} - ${x(ev.checkin_open)})"></div>`;
  if (starts.length && ev.checkin_close) html += `<div class="tl-band run" style="left:${x(starts[0])};width:calc(${x(ev.checkin_close)} - ${x(starts[0])})"></div>`;
  // ป้ายที่ชิดกัน (<6% ของแถบ) สลับลงบรรทัดล่าง
  let lastX = -99; html += items.map((i) => { const px = parseFloat(x(i.t)); const alt = px - lastX < 6; lastX = alt ? lastX : px; return `<div class="tl-ev ${alt ? 'alt' : ''}" style="left:${x(i.t)}"><i></i><b>${i.t}</b>${esc(i.label)}</div>`; }).join('');
  const now = new Date(Date.now() + 7 * 3600e3), nowT = `${String(now.getUTCHours()).padStart(2, '0')}:${String(now.getUTCMinutes()).padStart(2, '0')}`;
  const today = now.toISOString().slice(0, 10) === ev.date;
  if (today && mins(nowT) >= lo && mins(nowT) <= hi) html += `<div class="tl-now" style="left:${x(nowT)}" data-t="ตอนนี้ ${nowT}"></div>`;
  $('#tlTrack').innerHTML = html;
  $('#tlNote').innerHTML = `<span class="band" style="background:#b8c3d6"></span>ทีมงานประจำจุด <span class="band" style="background:#d23b3b"></span>นักวิ่งบนถนน${today ? '' : ' · วันงาน ' + ev.date}`;
}

// ---------- ผังถนน + จุดยืน ----------
async function loadSchem() { if (!SCHEM) { try { SCHEM = await api(`/api/events/${eventId}/schematic`); } catch (e) { $('#schemPane').innerHTML = $('#printPane').innerHTML = `<div class="small muted">โหลดผังไม่ได้: ${esc(e.message)}</div>`; return; } } if (tab === 'print') renderPrint(); else renderSchem(); }
function renderSchem() {
  if (!SCHEM || !SCHEM.segments.length) { $('#schemPane').innerHTML = '<div class="small muted">ยังไม่มีเส้นทาง — วาดเส้นทางที่หน้าแผนที่ก่อน</div>'; return; }
  const byId = Object.fromEntries(S.points.map((p) => [p.id, p]));
  $('#schemPane').innerHTML = SCHEM.segments.map((sg) => {
    const W = 1200, H = 300, L = 70, R = 70, cy = 150, len = Math.max(0.05, sg.km_end - sg.km_start);
    const X = (at) => L + Math.min(1, Math.max(0, at / len)) * (W - L - R);
    const people = sg.points.reduce((n, p) => n + (byId[p.id]?.assigned || 0), 0);
    const cross = sg.crossings.map((c) => `<g><rect x="${X(c.at) - 7}" y="${c.side === 'L' ? 30 : cy + 16}" width="14" height="${c.side === 'L' ? cy - 46 : H - cy - 46}" rx="3" fill="#cfd5de"/><text x="${X(c.at)}" y="${c.side === 'L' ? 22 : H - 18}" text-anchor="middle" font-size="12" fill="#4a5568">${esc(c.name.replace(/^ถนน/, 'ถ.').replace(/^ซอย/, 'ซ.'))}</text></g>`).join('');
    const pts = sg.points.map((p) => { const s = byId[p.id] || {}; const col = COLOR[s.state] || '#8a94a3'; const up = p.side === 'L'; const y = up ? cy - 62 : cy + 62; const x = X(p.at);
      return `<g class="pt-g" data-id="${p.id}"><line x1="${x}" y1="${cy + (up ? -16 : 16)}" x2="${x}" y2="${y + (up ? 24 : -24)}" stroke="${col}" stroke-width="2"/><circle class="ava" cx="${x}" cy="${y}" r="22" fill="#fff" stroke="${col}" stroke-width="${s.id === selected ? 6 : 3.5}"/><text x="${x}" y="${y + 7}" text-anchor="middle" font-size="20">${TEAM_ICON[p.team] || KIND_ICON[p.kind] || '●'}</text>
        <rect x="${x - 24}" y="${up ? y - 50 : y + 30}" width="48" height="20" rx="6" fill="#15213b"/><text x="${x}" y="${up ? y - 36 : y + 44}" text-anchor="middle" font-size="12.5" font-weight="700" fill="#fff">${esc(p.code || '')}</text></g>`; }).join('');
    const kms = (sg.km_marks || []).map((m) => { const x = X(m.at), cap = kmCap(m); return `<g><title>${esc(kmText(m))}</title><circle cx="${x}" cy="${cy}" r="11" fill="#d23b3b" stroke="#fff" stroke-width="2"/><text x="${x}" y="${cy + 4}" text-anchor="middle" font-size="10.5" font-weight="700" fill="#fff">${m.km}</text>${cap ? `<text x="${x}" y="${cy + 30}" text-anchor="middle" font-size="11" fill="#b42318">${esc(cap)}</text>` : ''}</g>`; });
    const arrows = []; for (let i = 1; i <= 9; i++) arrows.push(`<text x="${L + (W - L - R) * i / 10}" y="${cy + 5}" text-anchor="middle" font-size="16" fill="#9fc0ff">▶</text>`);
    return `<div class="seg"><div class="seg-h"><b>ช่วง ${sg.idx} · ${esc(sg.road || 'ถนนไม่ทราบชื่อ')}</b><small>กม. ${sg.km_start} – ${sg.km_end}${sg.turn_in ? ` · เข้าช่วงด้วย${sg.turn_in}` : ' · จุดปล่อยตัว'} · ไป${sg.compass}</small><span class="r">${sg.points.length} จุด · ${people} คน · ปลายช่วง: ${esc(sg.turn_out)}</span></div>
      <svg viewBox="0 0 ${W} ${H}" width="100%" height="${H}" preserveAspectRatio="xMidYMid meet"><rect x="${L - 30}" y="${cy - 14}" width="${W - L - R + 60}" height="28" rx="6" fill="#15213b"/><line x1="${L - 30}" y1="${cy}" x2="${W - R + 30}" y2="${cy}" stroke="#fff" stroke-width="1.5" stroke-dasharray="10 8"/>${arrows.join('')}
        <text x="${L - 34}" y="${cy - 22}" font-size="12" fill="#4a5568">ซ้าย (L)</text><text x="${L - 34}" y="${cy + 34}" font-size="12" fill="#4a5568">ขวา (R)</text>${cross}${kms.join('')}${pts}</svg></div>`;
  }).join('');
  $('#schemPane').querySelectorAll('.pt-g').forEach((g) => g.onclick = () => select(+g.dataset.id, false));
}
// ---------- พิมพ์ผัง: ผังถนนทีละช่วง + คำบรรยายหลัก กม./จุด สำหรับพิมพ์ A4 แนวนอน แจกอาสา/หัวหน้าจุด ----------
const sht = (n) => String(n || '').replace(/^ถนน\s*/, 'ถ.').replace(/^ซอย\s*/, 'ซ.');
const kmCap = (m) => m.place ? 'ใกล้ ' + m.place.name : m.cross ? 'แยก ' + sht(m.cross) : '';
const kmText = (m) => [`กม. ${m.km}`, m.road ? sht(m.road) : '', m.cross ? 'แยก ' + sht(m.cross) : '', m.place ? `ใกล้ ${m.place.name}${m.place.kind ? ` (${m.place.kind})` : ''}` : ''].filter(Boolean).join(' · ');
const SIDE_TH = { L: 'ซ้ายมือนักวิ่ง', R: 'ขวามือนักวิ่ง' };
const fmtKm = (k) => (Math.round(k * 100) / 100).toFixed(2);
let prTeam = '', prTable = true;
function renderPrint() {
  const P = $('#printPane');
  if (!SCHEM || !SCHEM.segments.length) { P.innerHTML = '<div class="small muted">ยังไม่มีเส้นทาง — วาดเส้นทางที่หน้าแผนที่ก่อน</div>'; return; }
  const byId = Object.fromEntries(S.points.map((p) => [p.id, p]));
  const teams = [...new Set(SCHEM.segments.flatMap((sg) => sg.points.map((p) => p.team)))];
  const keep = (p) => !prTeam || p.team === prTeam;
  const ev = SCHEM.event || {}, d = SCHEM.distance || {};
  const total = SCHEM.segments.reduce((n, sg) => n + sg.points.filter(keep).length, 0);
  const head = `<div class="pr-tools"><label>ทีม <select id="prTeam"><option value="">ทุกทีม</option>${teams.map((t) => `<option value="${esc(t)}" ${t === prTeam ? 'selected' : ''}>${TEAM_ICON[t] || ''} ${esc(TEAM[t] || t)}</option>`).join('')}</select></label>
      <label><input type="checkbox" id="prTable" ${prTable ? 'checked' : ''}> ตารางรายละเอียดใต้ผัง</label>
      <button class="btn primary sm" id="prGo" type="button">🖨 พิมพ์ (A4 แนวนอน)</button>
      <span class="small muted">${SCHEM.osm ? 'ชื่อถนน/สถานที่จาก OpenStreetMap' : 'ยังไม่มีชื่อถนนของพื้นที่นี้ — ให้ผู้ดูแลรัน scripts/osm-roadnames.js'}</span></div>
    <div class="pr-title"><div><h2>${esc(ev.name || S.event.name)} · ผังถนนและจุดยืน${prTeam ? ` · ${esc(TEAM[prTeam] || prTeam)}` : ''}</h2>
      <div class="small">${esc(d.name || '')} · ระยะ ${d.total || ''} กม. · ${SCHEM.segments.length} ช่วงถนน · ${total} จุด${ev.date ? ' · วันงาน ' + esc(ev.date) : ''}</div></div>
      <div class="pr-legend"><span><i class="lg-km">5</i> หลักกิโลเมตร</span><span><i class="lg-rd"></i> ถนนที่วิ่ง ลูกศร = ทิศวิ่ง</span><span>บน = ซ้ายมือนักวิ่ง · ล่าง = ขวามือนักวิ่ง</span></div></div>`;
  const body = SCHEM.segments.map((sg) => {
    const pts = sg.points.filter(keep);
    if (prTeam && !pts.length) return '';
    const W = 1200, L = 60, R = 60, len = Math.max(0.05, sg.km_end - sg.km_start);
    const X = (at) => L + Math.min(1, Math.max(0, at / len)) * (W - L - R);
    // วางป้ายจุดเป็นแถว ๆ ไม่ให้ทับกัน (แต่ละฝั่งสูงสุด 4 แถว)
    const lanes = { L: [], R: [] }, LW = 196, BW = 190, BH = 42;
    const placed = pts.slice().sort((a, b) => a.at - b.at).map((p) => { const ln = lanes[p.side]; let i = ln.findIndex((x) => X(p.at) - x > LW); if (i < 0) { i = Math.min(ln.length, 3); } ln[i] = X(p.at); return { ...p, lane: i }; });
    const nL = lanes.L.length, nR = lanes.R.length, LH = 70;
    const cy = 40 + nL * LH + 30, H = cy + 80 + nR * LH;
    const kms = (sg.km_marks || []).map((m) => { const x = X(m.at), cap = kmCap(m);
      return `<circle cx="${x}" cy="${cy}" r="14" fill="#d23b3b" stroke="#fff" stroke-width="2"/><text x="${x}" y="${cy + 5}" text-anchor="middle" font-size="13" font-weight="700" fill="#fff">${m.km}</text>${cap ? `<text x="${x}" y="${cy + 34}" text-anchor="${x < 160 ? 'start' : x > W - 160 ? 'end' : 'middle'}" font-size="13" font-weight="600" fill="#b42318">${esc(cap.length > 26 ? cap.slice(0, 25) + '…' : cap)}</text>` : ''}`; }).join('');
    // ทางแยก: ถนนใหญ่ก่อนซอย · ป้ายห่างกัน ≥ 120 หน่วย ไม่ทับกัน (ใต้ถนนเว้นที่ให้คำบรรยาย กม.)
    const taken = { L: [], R: (sg.km_marks || []).map((m) => X(m.at)) };
    const cross = sg.crossings.slice().sort((a, b) => (/^ซ/.test(a.name) - /^ซ/.test(b.name)) || a.at - b.at)
      .filter((c) => { const x = X(c.at); if (taken[c.side].some((t) => Math.abs(t - x) < 120)) return false; taken[c.side].push(x); return true; })
      .map((c) => { const x = X(c.at), up = c.side === 'L'; return `<rect x="${x - 5}" y="${up ? cy - 30 : cy + 14}" width="10" height="16" fill="#cfd5de"/><text x="${x}" y="${up ? cy - 36 : cy + 56}" text-anchor="middle" font-size="11" fill="#64748b">${esc(sht(c.name).slice(0, 22))}</text>`; }).join('');
    const marks = placed.map((p) => { const s = byId[p.id] || {}, up = p.side === 'L', x = X(p.at), col = Teams.look(p, KIND_ICON[p.kind]).color || '#15213b';
      const y = up ? cy - 56 - p.lane * LH : cy + 76 + p.lane * LH;   // จุดยึดป้าย
      const ly = up ? y - BH : y;   // มุมบนของป้าย
      const nm = String(p.name || '').replace(/\s*·\s*กม\.[\d.]+$/, '').split(p.code || '\u0000').join('').replace(/\s+/g, ' ').trim() || KIND_TH[p.kind] || ''; const line2 = `กม. ${fmtKm(p.km)} · ${p.side === 'L' ? 'ซ้าย' : 'ขวา'}${p.need_count ? ` · ${p.need_count} คน` : ''}`;
      return `<line x1="${x}" y1="${cy + (up ? -14 : 14)}" x2="${x}" y2="${up ? ly + BH : ly}" stroke="${col}" stroke-width="1.5" stroke-dasharray="3 2"/>
        <g transform="translate(${Math.min(W - BW - 2, Math.max(2, x - 12))},${ly})"><rect width="${BW}" height="${BH}" rx="6" fill="#fff" stroke="${col}" stroke-width="1.8"/><rect width="54" height="${BH}" rx="6" fill="${col}"/><text x="27" y="17" text-anchor="middle" font-size="14">${TEAM_ICON[p.team] || KIND_ICON[p.kind] || '●'}</text><text x="27" y="36" text-anchor="middle" font-size="13" font-weight="700" fill="#fff">${esc(p.code || '')}</text>
        <text x="61" y="18" font-size="13" font-weight="600" fill="#15213b">${esc(nm.length > 16 ? nm.slice(0, 15) + '…' : nm)}</text><text x="61" y="35" font-size="12" fill="#334155">${esc(line2)}</text></g>`; }).join('');
    const arrows = []; for (let i = 1; i <= 11; i++) arrows.push(`<text x="${L + (W - L - R) * i / 12}" y="${cy + 5}" text-anchor="middle" font-size="13" fill="#9fc0ff">▶</text>`);
    const svg = `<svg viewBox="0 0 ${W} ${H}" width="100%" preserveAspectRatio="xMidYMid meet"><rect x="${L - 30}" y="${cy - 13}" width="${W - L - R + 60}" height="26" rx="5" fill="#15213b"/><line x1="${L - 30}" y1="${cy}" x2="${W - R + 30}" y2="${cy}" stroke="#fff" stroke-width="1.2" stroke-dasharray="9 7"/>${arrows.join('')}
      <text x="${L - 30}" y="${cy - 20}" font-size="11" fill="#64748b">กม. ${fmtKm(sg.km_start)}</text><text x="${W - R + 30}" y="${cy - 20}" text-anchor="end" font-size="11" fill="#64748b">กม. ${fmtKm(sg.km_end)} → ${esc(sg.turn_out)}</text>${cross}${kms}${marks}</svg>`;
    // ตาราง: หลัก กม. + จุด เรียงตามระยะ
    const rows = [...(sg.km_marks || []).map((m) => ({ k: m.km, html: `<tr class="km"><td>${m.km}.00</td><td><b>หลัก กม. ${m.km}</b></td><td></td><td>${esc([m.road ? sht(m.road) : '', m.cross ? 'แยก ' + sht(m.cross) : '', m.place ? `ใกล้ ${m.place.name}${m.place.kind ? ` (${m.place.kind})` : ''}` : ''].filter(Boolean).join(' · '))}</td></tr>` })),
      ...pts.map((p) => { const s = byId[p.id] || {}; const det = [TEAM[p.team] ? `${TEAM_ICON[p.team] || ''} ${TEAM[p.team]}` : '', p.need_count ? `ต้องการ ${p.need_count} คน` : '', s.assigned ? `มีคน ${s.assigned}` : '', p.shift_start ? `เวลา ${p.shift_start}${p.shift_end ? '–' + p.shift_end : ''}` : '', p.road ? sht(p.road) : '', p.place ? `ใกล้ ${p.place.name}` : '', p.note || ''].filter(Boolean);
        return { k: p.km, html: `<tr><td>${fmtKm(p.km)}</td><td><b>${esc(p.code || '')}</b> ${esc(p.name || '')}</td><td>${SIDE_TH[p.side] || ''}</td><td>${esc(det.join(' · '))}</td></tr>` }; })].sort((a, b) => a.k - b.k);
    return `<section class="pseg"><div class="pseg-top"><div class="seg-h"><b>ช่วง ${sg.idx} · ${esc(sg.road || 'ถนนไม่ทราบชื่อ')}</b><small>กม. ${sg.km_start} – ${sg.km_end} · ${sg.turn_in ? `เข้าช่วงด้วย${sg.turn_in}` : 'จุดปล่อยตัว'} · วิ่งไปทาง${sg.compass}</small><span class="r">${pts.length} จุด · ปลายช่วง: ${esc(sg.turn_out)}</span></div>${svg}</div>
      ${prTable && rows.length ? `<table class="ptab"><thead><tr><th>กม.</th><th>รายการ</th><th>ฝั่ง</th><th>รายละเอียด</th></tr></thead><tbody>${rows.map((r) => r.html).join('')}</tbody></table>` : ''}</section>`;
  }).join('');
  P.innerHTML = head + body + '<div class="small muted pr-foot">ข้อมูลแผนที่ © OpenStreetMap contributors · พิมพ์จาก RunOps</div>';
  $('#prTeam').onchange = (e) => { prTeam = e.target.value; renderPrint(); };
  $('#prTable').onchange = (e) => { prTable = e.target.checked; renderPrint(); };
  $('#prGo').onclick = () => window.print();
}


// ---------- เหตุการณ์ ----------
let INC = { types: {}, incidents: [] }, incMarkers = new Map(), showAllInc = false, lastNewInc = null;
async function loadIncidents() {
  INC = await api(`/api/events/${eventId}/incidents`);
  const open = INC.incidents.filter((i) => i.status !== 'closed');
  const list = showAllInc ? INC.incidents : open;
  $('#incbox').hidden = !INC.incidents.length;
  $('#incCount').textContent = open.length ? `${open.length} ยังไม่ปิด` : 'ปิดหมดแล้ว';
  $('#incAll').textContent = showAllInc ? 'เฉพาะที่ยังไม่ปิด' : `ดูทั้งหมด (${INC.incidents.length})`;
  $('#inclist').innerHTML = list.map((i) => `<div class="inc ${i.status}" data-id="${i.id}">
    <div class="inc-h"><b>${INC.types[i.type] || i.type}</b><span class="small muted">${thTime(i.created_at)}</span></div>
    <div class="small">${esc(i.point_code ? i.point_code + ' · ' : '')}${esc(i.point_name || '')}${i.reporter_name || i.reporter ? ` · ${esc(i.reporter_name || i.reporter)}` : ''}${i.reporter_phone ? ` <a href="tel:${esc(i.reporter_phone)}">${esc(i.reporter_phone)}</a>` : ''}</div>
    ${i.note ? `<div class="small">📝 ${esc(i.note)}</div>` : ''}${i.resolution ? `<div class="small muted">✔ ${esc(i.resolution)}</div>` : ''}
    <div class="acts">${i.photo ? `<button class="btn sm" data-act="photo" type="button">📷</button>` : ''}${i.lat != null ? `<button class="btn sm" data-act="map" type="button">🗺 ดูจุด</button>` : ''}
      ${i.status === 'new' ? `<button class="btn sm primary" data-act="accept" type="button">รับเรื่อง</button>` : ''}${i.status !== 'closed' ? `<button class="btn sm" data-act="close" type="button">ปิดเหตุ</button>` : `<button class="btn sm" data-act="reopen" type="button">เปิดใหม่</button>`}</div></div>`).join('');
  $('#inclist').querySelectorAll('button').forEach((b) => b.onclick = () => incAct(b.dataset.act, +b.closest('.inc').dataset.id));
  const seenInc = new Set();
  for (const i of open) { if (i.lat == null) continue; seenInc.add(i.id);
    if (!incMarkers.has(i.id)) { const el = document.createElement('div'); el.className = 'inc-marker'; el.innerHTML = `<span>${(INC.types[i.type] || '🚨').slice(0, 2)}</span>`; el.title = INC.types[i.type]; el.onclick = () => $(`.inc[data-id="${i.id}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      incMarkers.set(i.id, new maplibregl.Marker({ element: el, anchor: 'center' }).setLngLat([i.lng, i.lat]).addTo(map)); } }
  for (const [id, mk] of incMarkers) if (!seenInc.has(id)) { mk.remove(); incMarkers.delete(id); }
  const newest = INC.incidents.find((i) => i.status === 'new');
  if (newest && lastNewInc !== null && newest.id > lastNewInc) beep();
  lastNewInc = newest ? newest.id : (lastNewInc ?? 0);
}
function beep() { try { const ac = new (window.AudioContext || window.webkitAudioContext)(); const o = ac.createOscillator(), g = ac.createGain(); o.connect(g); g.connect(ac.destination); o.frequency.value = 880; g.gain.value = .2; o.start(); o.frequency.setValueAtTime(660, ac.currentTime + .15); o.stop(ac.currentTime + .4); } catch {} }
async function incAct(kind, id) {
  const i = INC.incidents.find((x) => x.id === id);
  try {
    if (kind === 'photo') { const lb = $('#lightbox'); lb.querySelector('img').src = `/api/incidents/${id}/photo?t=${Date.now()}`; $('#lbCap').textContent = `${INC.types[i.type]} · ${thTime(i.created_at)}`; lb.hidden = false; return; }
    if (kind === 'map') { map.flyTo({ center: [i.lng, i.lat], zoom: 17, duration: 500 }); return; }
    if (kind === 'close') { const resolution = window.prompt('จัดการอย่างไร (สั้นๆ):'); if (resolution === null) return; await api(`/api/incidents/${id}/close`, 'POST', { resolution }); }
    else await api(`/api/incidents/${id}/${kind}`, 'POST', {});
    await loadIncidents();
  } catch (e) { toast(e.message); }
}
$('#incAll').onclick = () => { showAllInc = !showAllInc; loadIncidents(); };

$('#shClose').onclick = () => { $('#sheet').hidden = true; selected = null; renderList(); renderMap(false); if (SCHEM) renderSchem(); };
$('#lightbox').onclick = () => { $('#lightbox').hidden = true; };

load().catch((e) => toast('โหลดไม่สำเร็จ: ' + e.message));
setInterval(() => { if (!document.hidden) load().catch(() => {}); }, 15000);
