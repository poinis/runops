'use strict';
// หน้าสร้าง/แก้ไขงาน + วาดเส้นทางแต่ละระยะบนแผนที่ (MapLibre + OpenFreeMap, ยึดถนนด้วย OSRM)
const $ = (s) => document.querySelector(s);
const COLORS = ['#e11d48', '#2563eb', '#16a34a', '#d97706', '#7c3aed', '#0891b2'];
const OSRM = 'https://router.project-osrm.org/route/v1/driving/';
const eventId = (location.pathname.match(/^\/e\/(\d+)/) || [])[1] ? Number(location.pathname.match(/^\/e\/(\d+)/)[1]) : null;

// ---------- state ----------
// dists[i] = {id?, name, km, runners, start_time, color, vertices:[[lng,lat]], coords:[[lng,lat]], snapped, dirty}
let dists = [];
let active = 0;          // index ของระยะที่กำลังวาด
let mode = 'off';        // draw | edit | off
let snapOn = false;
let markers = [];
let routeReq = 0;        // กัน OSRM ตอบช้ากว่าคำขอใหม่

const toast = (msg) => { const t = $('#toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(toast.h); toast.h = setTimeout(() => t.classList.remove('show'), 2200); };
const hint = (msg) => { const h = $('#hint'); h.hidden = !msg; h.textContent = msg || ''; };

// ---------- geometry ----------
const R = 6371;
function segKm(a, b) {
  const rad = Math.PI / 180, dLat = (b[1] - a[1]) * rad, dLng = (b[0] - a[0]) * rad;
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * rad) * Math.cos(b[1] * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(s));
}
const lineKm = (c) => { let d = 0; for (let i = 1; i < c.length; i++) d += segKm(c[i - 1], c[i]); return d; };
// จุดทุก 1 กม. ตามเส้น (สำหรับป้ายกิโล)
function kmMarks(coords) {
  const out = []; if (coords.length < 2) return out;
  let acc = 0, next = 1;
  for (let i = 1; i < coords.length; i++) {
    const d = segKm(coords[i - 1], coords[i]);
    while (acc + d >= next) {
      const t = (next - acc) / d;
      out.push({ km: next, lng: coords[i - 1][0] + (coords[i][0] - coords[i - 1][0]) * t, lat: coords[i - 1][1] + (coords[i][1] - coords[i - 1][1]) * t });
      next++;
    }
    acc += d;
  }
  return out;
}

// ---------- map ----------
const map = new maplibregl.Map({
  container: 'map', style: 'https://tiles.openfreemap.org/styles/positron',
  center: [100.5018, 13.7563], zoom: 12, attributionControl: { compact: true },
});
map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'bottom-right');
map.addControl(new maplibregl.ScaleControl({ unit: 'metric' }), 'bottom-left');

map.on('load', () => {
  map.addSource('routes', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  map.addLayer({ id: 'routes-casing', type: 'line', source: 'routes', layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': '#fff', 'line-width': ['case', ['get', 'active'], 8, 5], 'line-opacity': ['case', ['get', 'active'], 1, .6] } });
  map.addLayer({ id: 'routes-line', type: 'line', source: 'routes', layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': ['get', 'color'], 'line-width': ['case', ['get', 'active'], 5, 3], 'line-opacity': ['case', ['get', 'active'], 1, .45] } });
  RouteFx.install(map, 'routes');
  map.on('click', onMapClick);
  map.getCanvas().style.cursor = '';
  if (eventId) loadEvent(); else { addDist({ name: '5K', km: 5, runners: 0, start_time: '05:30' }); renderAll(); }
});

function onMapClick(e) {
  if (mode === 'point') return window.Points && window.Points.createAt(e.lngLat);
  if (mode === 'landmark') return window.Landmarks && window.Landmarks.createAt(e.lngLat);
  if (mode !== 'draw' || !dists[active]) return;
  const d = dists[active];
  if (d.locked) return toast('เส้นนี้นำเข้าจากไฟล์ แก้ด้วยการวาดไม่ได้ กดล้างเส้นก่อน');
  d.vertices.push([+e.lngLat.lng.toFixed(6), +e.lngLat.lat.toFixed(6)]);
  d.dirty = true;
  rebuild(d);
}

// Valhalla (โหมดเดินเท้า: ไม่ติดวันเวย์ ใช้ทางเท้า/ทางข้ามได้) ตอบเป็น polyline ความละเอียด 6 หลัก
function decode6(str) {
  let i = 0, lat = 0, lng = 0; const out = [];
  while (i < str.length) {
    for (const k of [0, 1]) { let b, shift = 0, res = 0; do { b = str.charCodeAt(i++) - 63; res |= (b & 0x1f) << shift; shift += 5; } while (b >= 0x20);
      const dd = res & 1 ? ~(res >> 1) : res >> 1; if (k === 0) lat += dd; else lng += dd; }
    out.push([lng / 1e6, lat / 1e6]);
  }
  return out;
}
async function routeValhalla(vertices) {
  if (vertices.length > 10) { let out = []; for (let i = 0; i < vertices.length - 1; i += 9) { const part = await routeValhalla(vertices.slice(i, i + 10)); out = out.length ? out.concat(part.slice(1)) : part; } return out; }
  const q = { locations: vertices.map(([lon, lat]) => ({ lon, lat })), costing: 'pedestrian', units: 'kilometers' };
  const r = await fetch('https://valhalla1.openstreetmap.de/route?json=' + encodeURIComponent(JSON.stringify(q))).then((x) => x.json());
  if (!r.trip) throw new Error(r.error || 'no route');
  let coords = [];
  for (const leg of r.trip.legs) { const part = decode6(leg.shape); coords = coords.length ? coords.concat(part.slice(1)) : part; }
  return coords;
}
async function routeOsrm(vertices) {
  let coords = [];
  for (let i = 0; i < vertices.length - 1; i += 79) {
    const chunk = vertices.slice(i, i + 80);
    if (chunk.length < 2) break;
    const url = OSRM + chunk.map((p) => p.join(',')).join(';') + '?overview=full&geometries=geojson&continue_straight=true';
    const r = await fetch(url).then((x) => x.json());
    if (r.code !== 'Ok') throw new Error(r.message || r.code);
    const part = r.routes[0].geometry.coordinates;
    coords = coords.length ? coords.concat(part.slice(1)) : part;
  }
  return coords;
}

// สร้าง coords จาก vertices (ยึดถนนแบบเดินเท้าผ่าน Valhalla, สำรองด้วย OSRM, หรือเส้นตรง)
async function rebuild(d) {
  if (d.vertices.length < 2 || !d.snapped) { d.coords = d.vertices.slice(); renderAll(); return; }
  const my = ++routeReq;
  hint('กำลังหาเส้นทางตามถนน…');
  try {
    let coords;
    try { coords = await routeValhalla(d.vertices); } catch { coords = await routeOsrm(d.vertices); }
    if (my !== routeReq) return;
    d.coords = coords; hint('');
  } catch (err) {
    if (my !== routeReq) return;
    d.coords = d.vertices.slice(); hint('');
    toast('หาเส้นทางตามถนนไม่ได้ ใช้เส้นตรงแทน (' + err.message + ')');
  }
  renderAll();
}

function renderAll() {
  renderDistTabs(); renderDistRows(); renderRoutes(); renderMarkers(); renderReadout();
}

function renderRoutes() {
  if (!map.getSource('routes')) return;
  const features = dists.filter((d) => d.coords.length > 1).map((d, i) => ({
    type: 'Feature', properties: { color: d.color, active: dists.indexOf(d) === active, name: d.name },
    geometry: { type: 'LineString', coordinates: d.coords },
  }));
  map.getSource('routes').setData({ type: 'FeatureCollection', features });
  const a = dists[active];
  RouteFx.setMarks(map, a ? RouteFx.marksFor(a.coords, a.color) : []);
}

function renderMarkers() {
  markers.forEach((m) => m.remove()); markers = [];
  const d = dists[active];
  if (!d || mode !== 'edit' || d.locked) return;
  if (d.vertices.length > 400) { hint('จุดเยอะเกินไปสำหรับโหมดแก้ไข'); return; }
  d.vertices.forEach((v, i) => {
    const el = document.createElement('div');
    el.className = 'vertex-marker' + (i === 0 ? ' first' : i === d.vertices.length - 1 ? ' last' : '');
    el.style.borderColor = i === 0 || i === d.vertices.length - 1 ? '#fff' : d.color;
    el.title = i === 0 ? 'จุดเริ่ม' : i === d.vertices.length - 1 ? 'จุดสุดท้าย' : 'จุดที่ ' + (i + 1);
    const m = new maplibregl.Marker({ element: el, draggable: true }).setLngLat(v).addTo(map);
    m.on('dragend', () => { const p = m.getLngLat(); d.vertices[i] = [+p.lng.toFixed(6), +p.lat.toFixed(6)]; d.dirty = true; rebuild(d); });
    el.addEventListener('click', (ev) => { ev.stopPropagation(); if (d.vertices.length <= 1) return; d.vertices.splice(i, 1); d.dirty = true; rebuild(d); });
    markers.push(m);
  });
}

function renderReadout() {
  const d = dists[active], el = $('#readout');
  if (!d) { el.innerHTML = '<span class="small">เพิ่มระยะก่อน</span>'; return; }
  const km = lineKm(d.coords);
  const diff = d.km ? km - d.km : null;
  const warn = diff != null && Math.abs(diff) > Math.max(0.1, d.km * 0.05);
  el.innerHTML = `<span class="small" style="color:${d.color}">● ${esc(d.name)}${d.snapped ? ' · ยึดถนน' : ''}${d.locked ? ' · จากไฟล์' : ''}</span>
    <b class="num">${km.toFixed(2)} กม.</b>
    <span class="small ${warn ? 'warn' : ''}">${d.km ? `ประกาศ ${d.km} กม. · ${diff >= 0 ? '+' : ''}${(diff * 1000).toFixed(0)} ม.` : 'ยังไม่ระบุระยะประกาศ'} · ${d.vertices.length} จุด</span>`;
}

function renderDistTabs() {
  $('#disttabs').innerHTML = dists.map((d, i) => `<button class="btn sm ${i === active ? 'active' : ''}" data-i="${i}" type="button"><span class="dot" style="background:${d.color}"></span>${esc(d.name || '?')}${d.coords.length > 1 ? ` <span class="muted num">${lineKm(d.coords).toFixed(1)}</span>` : ''}</button>`).join('');
  $('#disttabs').querySelectorAll('button').forEach((b) => b.onclick = () => { active = +b.dataset.i; snapOn = !!dists[active].snapped; syncTools(); renderAll(); });
}

// ---------- ตารางระยะ (ฟอร์มซ้าย) ----------
function addDist(init = {}) {
  const i = dists.length;
  dists.push({ id: init.id || null, name: init.name || '', km: init.km ?? '', runners: init.runners ?? 0, start_time: init.start_time || '',
    color: init.color || COLORS[i % COLORS.length], vertices: init.vertices || [], coords: init.coords || [], snapped: !!init.snapped, locked: !!init.locked, dirty: false });
  return dists[i];
}
function renderDistRows() {
  const host = $('#dists');
  host.querySelectorAll('.dist:not(.head)').forEach((r) => r.remove());
  dists.forEach((d, i) => {
    const row = document.createElement('div'); row.className = 'dist';
    row.innerHTML = `<input class="sw" type="color" value="${d.color}" title="สีของระยะ">
      <input data-k="name" value="${esc(d.name)}" placeholder="10K">
      <input data-k="km" type="number" step="0.1" min="0" value="${d.km}" placeholder="กม.">
      <input data-k="runners" type="number" min="0" value="${d.runners}" placeholder="คน">
      <input data-k="start_time" type="time" value="${d.start_time}">
      <button class="x" type="button" title="ลบระยะ">×</button>`;
    row.querySelector('.sw').oninput = (e) => { d.color = e.target.value; renderDistTabs(); renderRoutes(); renderReadout(); };
    row.querySelectorAll('[data-k]').forEach((inp) => inp.oninput = () => { d[inp.dataset.k] = inp.type === 'number' ? (inp.value === '' ? '' : +inp.value) : inp.value; if (inp.dataset.k !== 'runners') { renderDistTabs(); renderReadout(); } });
    row.querySelector('.x').onclick = () => { if (d.coords.length > 1 && !window.confirm(`ลบระยะ ${d.name} พร้อมเส้นทางที่วาด?`)) return; dists.splice(i, 1); active = Math.max(0, Math.min(active, dists.length - 1)); renderAll(); };
    host.appendChild(row);
  });
}
$('#addDist').onclick = () => { addDist({ name: '', runners: 0 }); active = dists.length - 1; renderAll(); $('#dists .dist:last-child input[data-k=name]').focus(); };

// ---------- เครื่องมือวาด ----------
function setMode(m) { mode = m; map.getCanvas().style.cursor = m === 'draw' || m === 'point' || m === 'landmark' ? 'crosshair' : ''; syncTools(); renderMarkers();
  hint(m === 'draw' ? 'คลิกบนแผนที่เพื่อเพิ่มจุดต่อท้ายเส้น' : m === 'edit' ? 'ลากจุดเพื่อย้าย · คลิกจุดเพื่อลบ' : m === 'point' ? 'คลิกบนแผนที่เพื่อวางจุดประจำการ · เลือกประเภทได้ที่ช่องข้างปุ่ม' : m === 'landmark' ? 'คลิกบนแผนที่ตรงแลนด์มาร์ก (วัด สะพาน จุดชมวิว ฯลฯ)' : ''); }
function syncTools() {
  $('#modeDraw').classList.toggle('active', mode === 'draw');
  $('#modeEdit').classList.toggle('active', mode === 'edit');
  $('#modeOff').classList.toggle('active', mode === 'off');
  $('#modePoint').classList.toggle('active', mode === 'point');
  $('#lmAdd') && $('#lmAdd').classList.toggle('active', mode === 'landmark');
  $('#snap').classList.toggle('active', snapOn);
}
$('#modeDraw').onclick = () => setMode('draw');
$('#modeEdit').onclick = () => setMode('edit');
$('#modeOff').onclick = () => setMode('off');
$('#modePoint').onclick = () => { if (!eventId) return toast('บันทึกงานก่อน แล้วค่อยวางจุด'); setMode(mode === 'point' ? 'off' : 'point'); };
$('#snap').onclick = () => { const d = dists[active]; if (!d) return; snapOn = !snapOn; d.snapped = snapOn; d.dirty = true; syncTools(); rebuild(d); };
$('#undo').onclick = () => { const d = dists[active]; if (!d || !d.vertices.length) return; if (d.locked) { d.vertices = []; d.coords = []; d.locked = false; } else d.vertices.pop(); d.dirty = true; rebuild(d); };
$('#clear').onclick = () => { const d = dists[active]; if (!d || !d.vertices.length) return; if (!window.confirm(`ล้างเส้นทางของ ${d.name}?`)) return; d.vertices = []; d.coords = []; d.locked = false; d.dirty = true; renderAll(); };
$('#loop').onclick = () => { const d = dists[active]; if (!d || d.vertices.length < 2) return toast('ต้องมีอย่างน้อย 2 จุด'); d.vertices.push(d.vertices[0].slice()); d.dirty = true; rebuild(d); };
$('#back').onclick = () => { const d = dists[active]; if (!d || d.vertices.length < 2) return toast('ต้องมีอย่างน้อย 2 จุด'); d.vertices = d.vertices.concat(d.vertices.slice(0, -1).reverse()); d.dirty = true; rebuild(d); };
$('#fit').onclick = () => fitTo(dists[active]);

// ---------- มุมมอง 3 มิติ (ตึกจาก OpenMapTiles layer building) ----------
let is3d = false;
function ensure3dLayer() {
  if (map.getLayer('buildings-3d')) return;
  const src = Object.keys(map.getStyle().sources).find((k) => map.getStyle().sources[k].type === 'vector');
  if (!src) return;
  const firstSymbol = map.getStyle().layers.find((l) => l.type === 'symbol')?.id;
  map.addLayer({
    id: 'buildings-3d', type: 'fill-extrusion', source: src, 'source-layer': 'building', minzoom: 13,
    paint: {
      'fill-extrusion-color': ['interpolate', ['linear'], ['coalesce', ['get', 'render_height'], 10], 0, '#e7e5e4', 60, '#cbd5e1', 200, '#94a3b8'],
      'fill-extrusion-height': ['coalesce', ['get', 'render_height'], 10],
      'fill-extrusion-base': ['coalesce', ['get', 'render_min_height'], 0],
      'fill-extrusion-opacity': 0.85,
    },
  }, firstSymbol);
  map.setLayoutProperty('buildings-3d', 'visibility', 'none');
}
function set3d(on) {
  is3d = on; ensure3dLayer();
  if (map.getLayer('buildings-3d')) map.setLayoutProperty('buildings-3d', 'visibility', on ? 'visible' : 'none');
  map.easeTo({ pitch: on ? 58 : 0, bearing: on ? -17 : 0, duration: 800 });
  $('#btn3d').classList.toggle('active', on);
}
$('#btn3d').onclick = () => set3d(!is3d);
Sat.bind(map, $('#btnSat'));
function fitTo(d) {
  const c = d && d.coords.length > 1 ? d.coords : dists.flatMap((x) => x.coords);
  if (c.length < 2) return;
  const b = c.reduce((bb, p) => bb.extend(p), new maplibregl.LngLatBounds(c[0], c[0]));
  map.fitBounds(b, { padding: 60, duration: 600 });
}

// GPX / KML / KMZ → vertices/coords ของระยะที่เลือก
// KMZ = zip ที่มี doc.kml: อ่านด้วย DecompressionStream (deflate-raw) ไม่ต้องใช้ไลบรารี
async function unzipFirst(buf, pick) {
  const dv = new DataView(buf), u8 = new Uint8Array(buf); let off = 0;
  while (off + 30 <= u8.length && dv.getUint32(off, true) === 0x04034b50) {
    const method = dv.getUint16(off + 8, true), csize = dv.getUint32(off + 18, true), nlen = dv.getUint16(off + 26, true), xlen = dv.getUint16(off + 28, true);
    const name = new TextDecoder().decode(u8.subarray(off + 30, off + 30 + nlen)); const start = off + 30 + nlen + xlen;
    const data = u8.subarray(start, start + csize);
    if (pick(name)) {
      if (method === 0) return new TextDecoder().decode(data);
      const ds = new DecompressionStream('deflate-raw'); const w = ds.writable.getWriter(); w.write(data); w.close();
      return await new Response(ds.readable).text();
    }
    off = start + csize;
  }
  return null;
}
function parseTrack(text, kind) {
  const xml = new DOMParser().parseFromString(text, 'application/xml');
  if (kind === 'gpx') return [[...xml.querySelectorAll('trkpt, rtept')].map((p) => [+p.getAttribute('lon'), +p.getAttribute('lat')])];
  // KML: ทุก LineString + gx:Track (เลือกเส้นที่ยาวที่สุดให้; รายงานจำนวนเส้นที่พบ)
  const lines = [];
  for (const el of xml.getElementsByTagName('coordinates')) {
    if (!el.closest('LineString, LinearRing')) continue;
    const pts = el.textContent.trim().split(/\s+/).map((t) => t.split(',').map(Number)).filter((a) => a.length >= 2 && isFinite(a[0]) && isFinite(a[1])).map((a) => [a[0], a[1]]);
    if (pts.length >= 2) lines.push(pts);
  }
  for (const tr of [...xml.getElementsByTagName('gx:Track'), ...xml.getElementsByTagName('Track')]) {
    const pts = [...tr.getElementsByTagName('gx:coord'), ...tr.getElementsByTagName('coord')].map((c) => c.textContent.trim().split(/\s+/).map(Number)).filter((a) => a.length >= 2).map((a) => [a[0], a[1]]);
    if (pts.length >= 2) lines.push(pts);
  }
  return lines;
}
$('#gpx').onchange = async (e) => {
  const f = e.target.files[0]; if (!f) return;
  const d = dists[active]; if (!d) return toast('เพิ่มระยะก่อน');
  const ext = (f.name.split('.').pop() || '').toLowerCase();
  let text, kind = ext === 'gpx' ? 'gpx' : 'kml';
  try {
    if (ext === 'kmz') { text = await unzipFirst(await f.arrayBuffer(), (n) => /\.kml$/i.test(n)); if (!text) return toast('ไม่พบไฟล์ .kml ใน KMZ'); }
    else { text = await f.text(); if (kind === 'kml' && /<gpx[\s>]/i.test(text)) kind = 'gpx'; }
  } catch (err) { return toast('อ่านไฟล์ไม่ได้: ' + err.message); }
  const lines = parseTrack(text, kind).map((l) => l.map((p) => [+p[0].toFixed(6), +p[1].toFixed(6)]));
  if (!lines.length || lines[0].length < 2) return toast('ไม่พบเส้นทางในไฟล์ ' + ext.toUpperCase());
  lines.sort((a, b) => lineKm(b) - lineKm(a));
  let pts = lines[0];
  // ลดจุดที่ซ้ำ/ถี่เกิน (ห่างกันน้อยกว่า 3 ม.)
  pts = pts.filter((p, i) => i === 0 || segKm(pts[i - 1], p) > 0.003);
  if (pts.length < 2) return toast('เส้นทางสั้นเกินไป');
  d.vertices = pts; d.coords = pts; d.snapped = false; d.locked = true; d.dirty = true; snapOn = false;
  e.target.value = ''; setMode('off'); renderAll(); fitTo(d);
  toast(`นำเข้า ${pts.length} จุด ${lineKm(pts).toFixed(2)} กม.` + (lines.length > 1 ? ` (ไฟล์มี ${lines.length} เส้น ใช้เส้นที่ยาวที่สุด)` : ''));
};

// ค้นหาสถานที่ (Nominatim)
$('#go').onclick = search; $('#q').onkeydown = (e) => { if (e.key === 'Enter') search(); };
async function search() {
  const qs = $('#q').value.trim(); if (!qs) return;
  const r = await fetch('https://nominatim.openstreetmap.org/search?format=json&limit=1&countrycodes=th&q=' + encodeURIComponent(qs)).then((x) => x.json()).catch(() => []);
  if (!r.length) return toast('ไม่พบสถานที่');
  map.flyTo({ center: [+r[0].lon, +r[0].lat], zoom: 15 });
}

// ---------- โหลด/บันทึก ----------
const F = ['name', 'date', 'venue', 'organizer', 'checkin_open', 'checkin_close', 'cancel_hours', 'geo_radius_m', 'template', 'status'];
async function loadEvent() {
  const ev = await fetch('/api/events/' + eventId).then((r) => r.ok ? r.json() : null);
  if (!ev) { toast('ไม่พบงาน'); return; }
  Teams.set(ev.teams); renderTeamUI();
  F.forEach((k) => { if (ev[k] != null) $('#' + k).value = ev[k]; });
  $('#auto_approve').checked = !!ev.auto_approve; $('#volunteer_open').checked = !!ev.volunteer_open; $('#volunteer_note').value = ev.volunteer_note || ''; $('#volunteer_pay').value = ev.volunteer_pay || '';
  document.title = 'RunOps · ' + ev.name; if (window.EvNav) EvNav.setKind(ev.kind);
  $('#navTeam').hidden = false; $('#navTeam').href = `/e/${eventId}/team`;
  $('#navCtl').hidden = false; $('#navCtl').href = `/e/${eventId}/control`;
  if ($('#navMed')) { $('#navMed').hidden = false; $('#navMed').href = `/ems/admin/${eventId}`; }
  $('#navPres').hidden = false; $('#navPres').href = `/e/${eventId}/present`;
  $('#navPlan').hidden = false; $('#navPlan').href = `/e/${eventId}/plan`;
  $('#navPrint').hidden = false; $('#navPrint').href = `/e/${eventId}/print`;
  $('#navSupply').hidden = false; $('#navSupply').href = `/e/${eventId}/supply`;
  dists = [];
  ev.distances.forEach((d) => addDist({ id: d.id, name: d.name, km: d.km ?? '', runners: d.runners, start_time: d.start_time || '', color: d.color,
    vertices: d.route?.vertices || [], coords: d.route?.coords || [], snapped: d.route?.snapped, locked: d.route && d.route.vertices.length > 400 }));
  if (!dists.length) addDist({ name: '5K', km: 5, runners: 0 });
  snapOn = !!dists[0].snapped; syncTools(); renderAll();
  if (ev.center_lng != null) map.jumpTo({ center: [ev.center_lng, ev.center_lat], zoom: ev.zoom || 13 }); else fitTo(null);
  $('#saveNote').textContent = 'บันทึกล่าสุด ' + new Date(ev.updated_at + 'Z').toLocaleString('th-TH');
  if (window.Points) window.Points.set(ev.points || []);
  window.RO_LOADED = true; window.dispatchEvent(new Event('ro-loaded'));
}
// ตัวเลือกฝ่ายในหน้า (ตัวกรองจุด / select ทีมในฟอร์มจุด / ติ๊กฝ่ายในลิงก์ดู) สร้างจาก Teams ของงาน
function renderTeamUI() {
  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const ts = Teams.list();
  const cur = $('#pfilter .active')?.dataset.team || '';
  $('#pfilter').innerHTML = `<button class="btn sm ${cur === '' ? 'active' : ''}" data-team="" type="button">ทั้งหมด</button>` + ts.map((t) => `<button class="btn sm ${cur === t.id ? 'active' : ''}" data-team="${t.id}" type="button">${t.icon} ${esc(t.name)}</button>`).join('');
  const sel = $('#p_team'), v = sel.value; sel.innerHTML = ts.map((t) => `<option value="${t.id}">${t.icon} ${esc(t.name)}</option>`).join(''); if (v) sel.value = v;
  $('#linkTeams').innerHTML = ts.map((t) => `<label><input type="checkbox" value="${t.id}" checked> ${t.icon} ${esc(t.name)}</label>`).join('');
}
renderTeamUI();

$('#save').onclick = async () => {
  const body = {}; F.forEach((k) => body[k] = $('#' + k).value);
  body.auto_approve = $('#auto_approve').checked; body.volunteer_open = $('#volunteer_open').checked; body.volunteer_note = $('#volunteer_note').value.trim(); body.volunteer_pay = $('#volunteer_pay').value.trim();
  const c = map.getCenter(); body.center_lng = +c.lng.toFixed(6); body.center_lat = +c.lat.toFixed(6); body.zoom = +map.getZoom().toFixed(2);
  body.distances = dists.map((d) => ({ id: d.id, name: d.name, km: d.km, runners: d.runners, start_time: d.start_time, color: d.color }));
  if (!eventId) { const o = Number(new URLSearchParams(location.search).get('org')); if (o) body.org_id = o; }   // ผู้ดูแลระบบสร้างงานในบริษัทที่เลือก
  if (!body.name.trim()) return toast('กรุณาใส่ชื่องาน');
  if (!body.distances.some((d) => d.name.trim())) return toast('ใส่อย่างน้อย 1 ระยะ');
  $('#save').disabled = true;
  try {
    const r = await fetch(eventId ? '/api/events/' + eventId : '/api/events', { method: eventId ? 'PUT' : 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const ev = await r.json(); if (!r.ok) throw new Error(ev.error || r.status);
    if (ev.quota_warning) toast(ev.quota_warning);
    // จับคู่ระยะที่เพิ่งสร้างกับ id จากเซิร์ฟเวอร์ (ตามลำดับ) แล้วส่งเส้นทางที่แก้
    const named = dists.filter((d) => d.name.trim());
    named.forEach((d, i) => { d.id = ev.distances[i].id; });
    for (const d of named) {
      if (!d.dirty && !eventId) continue;
      if (!d.dirty) continue;
      await fetch(`/api/distances/${d.id}/route`, { method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(d.coords.length > 1 ? { vertices: d.vertices, coords: d.coords, snapped: d.snapped } : { coords: null }) });
      d.dirty = false;
    }
    toast('บันทึกแล้ว'); window.dispatchEvent(new CustomEvent('ro-saved', { detail: 'main' }));
    if (!eventId) location.href = '/e/' + ev.id; else $('#saveNote').textContent = 'บันทึกล่าสุด ' + new Date().toLocaleString('th-TH');
  } catch (err) { toast('บันทึกไม่สำเร็จ: ' + err.message); }
  $('#save').disabled = false;
};

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
// ให้ points.js ใช้ร่วม
window.RO = { map, eventId, segKm, toast, hint, esc, setMode, getDists: () => dists, getActive: () => dists[active], getMode: () => mode };
window.addEventListener('beforeunload', (e) => { if (dists.some((d) => d.dirty)) { e.preventDefault(); e.returnValue = ''; } });

// ---------- ลิงก์ดูอย่างเดียว ----------
(function links() {
  if (!eventId) return;
  const card = $('#linksCard'); card.hidden = false;
  const PAGE_TH = { present: 'นำเสนอ', control: 'ผู้ควบคุม', plan: 'คำนวณ', supply: 'ส่งของ' }, TEAM_TH = new Proxy({}, { get: (_, k) => Teams.name(k) });
  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const api = async (url, method = 'GET', body) => { const r = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined, cache: 'no-store' }); const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || r.status); return j; };
  const urlOf = (l) => `${location.origin}/s/${l.token}`;
  async function load() {
    const list = await api(`/api/events/${eventId}/links`);
    $('#linkList').innerHTML = list.map((l) => `<div class="linkrow ${l.revoked_at ? 'off' : ''}" data-id="${l.id}">
      <div><b>${esc(l.label)}</b> <small class="muted">${l.pages.map((p) => PAGE_TH[p]).join(' · ')} · ${l.teams ? l.teams.map((t) => TEAM_TH[t]).join('/') : 'ทุกทีม'}${l.uses ? ` · เปิดแล้ว ${l.uses} ครั้ง` : ''}${l.revoked_at ? ' · ยกเลิกแล้ว' : ''}</small>
        ${l.revoked_at ? '' : `<br><code>${esc(urlOf(l))}</code>`}</div>
      <div class="acts">${l.revoked_at ? '' : `<button class="btn sm" data-act="copy" type="button">คัดลอก</button><a class="btn sm" href="${esc(urlOf(l))}" target="_blank">เปิด</a><button class="btn sm" data-act="revoke" type="button">ยกเลิก</button>`}</div></div>`).join('') || '<div class="small muted">ยังไม่มีลิงก์</div>';
    $('#linkList').querySelectorAll('button').forEach((b) => b.onclick = async () => {
      const id = +b.closest('.linkrow').dataset.id, l = list.find((x) => x.id === id);
      if (b.dataset.act === 'copy') { try { await navigator.clipboard.writeText(urlOf(l)); toast('คัดลอกลิงก์แล้ว'); } catch { window.prompt('คัดลอกลิงก์:', urlOf(l)); } return; }
      if (!window.confirm(`ยกเลิกลิงก์ "${l.label}"? คนที่เปิดอยู่จะเข้าไม่ได้ทันที`)) return;
      await api(`/api/links/${id}/revoke`, 'POST', {}); toast('ยกเลิกแล้ว'); load();
    });
  }
  $('#linkCreate').onclick = async () => {
    const pages = [...$('#linkPages').querySelectorAll('input:checked')].map((i) => i.value);
    const teams = [...$('#linkTeams').querySelectorAll('input:checked')].map((i) => i.value);
    if (!pages.length) return toast('เลือกอย่างน้อย 1 หน้า');
    if (!teams.length) return toast('เลือกอย่างน้อย 1 ทีม');
    try { await api(`/api/events/${eventId}/links`, 'POST', { label: $('#linkLabel').value, pages, teams }); $('#linkLabel').value = ''; toast('สร้างลิงก์แล้ว'); load(); } catch (e) { toast(e.message); }
  };
  load().catch(() => {});
})();


// ---------- ฝ่าย / ทีมงาน ----------
(function teamsCard() {
  if (!eventId) return;
  const card = $('#teamsCard'); card.hidden = false;
  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  let rows = [];
  const usedBy = () => { const pts = (window.Points && window.Points.list()) || []; const m = {}; pts.forEach((p) => { m[p.team] = (m[p.team] || 0) + 1; }); return m; };
  function render() {
    const used = usedBy();
    $('#teamRows').innerHTML = rows.map((t, i) => `<div class="teamrow" data-i="${i}">
      <button type="button" class="ic" title="เลือกไอคอน">${esc(t.icon)}</button>
      <input class="nm" value="${esc(t.name)}" placeholder="ชื่อฝ่าย" maxlength="40">
      <input type="color" class="co" value="${esc(t.color)}" title="สีบนแผนที่/นำเสนอ">
      <select class="un" title="หน่วยนับ"><option value="คน" ${t.unit !== 'นาย' ? 'selected' : ''}>คน</option><option value="นาย" ${t.unit === 'นาย' ? 'selected' : ''}>นาย</option></select>
      <button class="del" type="button" title="${t.id === 'volunteer' ? 'ฝ่ายอาสาสมัครลบไม่ได้' : used[t.id] ? `มีจุด ${used[t.id]} จุดอยู่ ลบไม่ได้` : 'ลบฝ่ายนี้'}" ${t.id === 'volunteer' || used[t.id] ? 'disabled' : ''}>✕</button>
      ${used[t.id] ? `<small>${used[t.id]} จุด</small>` : ''}</div>`).join('');
    $('#teamRows').querySelectorAll('.del').forEach((b) => b.onclick = () => { collect(); rows.splice(+b.closest('.teamrow').dataset.i, 1); render(); });
    $('#teamRows').querySelectorAll('.ic').forEach((b) => b.onclick = () => Teams.pickIcon(b, b.textContent.trim(), (e) => { b.textContent = e; }));
  }
  function collect() { $('#teamRows').querySelectorAll('.teamrow').forEach((r) => { const t = rows[+r.dataset.i]; t.icon = r.querySelector('.ic').textContent.trim() || '●'; t.name = r.querySelector('.nm').value.trim(); t.color = r.querySelector('.co').value; t.unit = r.querySelector('.un').value; }); }
  $('#teamPreset').innerHTML = '<option value="">+ เพิ่มฝ่าย…</option>' + Teams.PRESETS.map((p, i) => `<option value="${i}">${p.icon} ${esc(p.name)}</option>`).join('') + '<option value="new">✎ ตั้งชื่อเอง</option>';
  $('#teamPreset').onchange = () => { const v = $('#teamPreset').value; $('#teamPreset').value = ''; if (!v) return; collect();
    const p = v === 'new' ? { name: '', icon: '●', color: '#64748b', unit: 'คน' } : Teams.PRESETS[+v];
    rows.push({ id: Teams.newId(), ...p }); render(); if (v === 'new') $('#teamRows .teamrow:last-child .nm').focus(); };
  $('#teamsSave').onclick = async () => {
    collect(); if (rows.some((t) => !t.name)) return toast('ใส่ชื่อฝ่ายให้ครบ');
    const r = await fetch(`/api/events/${eventId}/teams`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ teams: rows }) });
    const j = await r.json().catch(() => ({})); if (!r.ok) return toast(j.error || 'บันทึกไม่สำเร็จ');
    Teams.set(j.teams); rows = Teams.list(); renderTeamUI(); render(); if (window.Points) window.Points.refresh(); toast('บันทึกฝ่ายแล้ว'); window.dispatchEvent(new CustomEvent('ro-saved', { detail: 'teams' }));
  };
  fetch('/api/events/' + eventId).then((r) => r.json()).then((ev) => { Teams.set(ev.teams); rows = Teams.list(); render(); });
})();

// ---------- กำหนดการวันงาน ----------
(function sched() {
  if (!eventId) return;
  $('#schedCard').hidden = false;
  fetch('/api/events/' + eventId).then((r) => r.json()).then((ev) => { $('#schedule').value = ev.schedule || ''; });
  $('#schedSave').onclick = async () => { const r = await fetch(`/api/events/${eventId}/schedule`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ schedule: $('#schedule').value }) }); toast(r.ok ? 'บันทึกกำหนดการแล้ว' : 'บันทึกไม่สำเร็จ'); if (r.ok) window.dispatchEvent(new CustomEvent('ro-saved', { detail: 'sched' })); };
})();

// ---------- ทีมอาสาที่ผูก (รหัสเชิญ) ----------
(function teamLinks() {
  if (!eventId) return;
  $('#teamLinkCard').hidden = false;
  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const call = async (url, method = 'GET') => { const r = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, cache: 'no-store' }); const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || r.status); return j; };
  async function load() {
    const d = await call(`/api/events/${eventId}/linked`);
    $('#inviteRow').innerHTML = d.invite_code
      ? `<span>รหัสเชิญ</span><b style="font-size:20px;letter-spacing:.2em;font-family:ui-monospace,Consolas,monospace">${esc(d.invite_code)}</b><button class="btn sm" id="invCopy" type="button">คัดลอก</button><button class="btn sm" id="invNew" type="button">ออกรหัสใหม่</button><button class="btn sm" id="invOff" type="button">ปิดรหัส</button>`
      : `<button class="btn sm primary" id="invNew" type="button">ออกรหัสเชิญทีมอาสา</button><span class="small muted">ยังไม่มีรหัส · ทีมที่ผูกแล้วยังผูกอยู่แม้ปิดรหัส</span>`;
    $('#teamLinks').innerHTML = d.teams.map((t) => `<div class="linkrow"><div><b>🙋 ${esc(t.team_name || 'ทีมอาสา')}</b> <small class="muted">งานอาสา "${esc(t.name)}" · จับคู่ ${t.n_mapped}/${t.n_pos} ตำแหน่ง · อาสา ${t.n_people} คน</small></div></div>`).join('') || '<div class="small muted">ยังไม่มีทีมอาสาผูกกับงานนี้</div>';
    if ($('#invCopy')) $('#invCopy').onclick = async () => { try { await navigator.clipboard.writeText(d.invite_code); toast('คัดลอกรหัสแล้ว'); } catch { window.prompt('รหัสเชิญ:', d.invite_code); } };
    $('#invNew').onclick = async () => { if (d.invite_code && !window.confirm('ออกรหัสใหม่? รหัสเดิมจะใช้ไม่ได้ (ทีมที่ผูกแล้วไม่หลุด)')) return; try { await call(`/api/events/${eventId}/invite`, 'POST'); load(); } catch (e) { toast(e.message); } };
    if ($('#invOff')) $('#invOff').onclick = async () => { try { await call(`/api/events/${eventId}/invite`, 'DELETE'); load(); } catch (e) { toast(e.message); } };
  }
  load().catch(() => {});
})();
