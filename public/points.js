'use strict';
// จุดประจำการบนแผนที่: วาง/ลาก/แก้/ลบ + สร้างจุดน้ำอัตโนมัติตามเส้นทาง (บันทึกทันทีผ่าน API)
(() => {
  const { map, eventId, segKm, toast, esc, setMode, getDists, getActive } = window.RO;
  const $ = (s) => document.querySelector(s);

  const KINDS = {
    water:   { label: 'จุดน้ำ',        icon: '💧', color: '#0284c7', team: 'volunteer', prefix: 'W' },
    medical: { label: 'จุดพยาบาล',     icon: '✚',  color: '#dc2626', team: 'medical',   prefix: 'M' },
    traffic: { label: 'จราจร / ทางแยก', icon: '👮', color: '#1e3a8a', team: 'police',    prefix: '' },
    patrol:  { label: 'สายตรวจ',       icon: '🚔', color: '#334155', team: 'police',    prefix: '' },
    marshal: { label: 'มาร์แชล',       icon: '🚩', color: '#ea580c', team: 'course',    prefix: 'S' },
    baggage: { label: 'รับฝากของ',     icon: '🎒', color: '#7c3aed', team: 'volunteer', prefix: 'B' },
    food:    { label: 'อาหาร / เกลือแร่', icon: '🍌', color: '#ca8a04', team: 'volunteer', prefix: 'A' },
    finish:  { label: 'ปล่อยตัว / เส้นชัย', icon: '🏁', color: '#16a34a', team: 'volunteer', prefix: 'F' },
    cheer:   { label: 'จุดเชียร์',      icon: '📣', color: '#db2777', team: 'volunteer', prefix: 'C' },
    other:   { label: 'อื่นๆ',          icon: '●',  color: '#64748b', team: 'course',    prefix: 'X' },
  };

  let points = [];
  let markers = new Map();   // id → Marker
  let selected = null;
  let filter = '';

  // ---------- UI setup ----------
  const kindOpts = Object.entries(KINDS).map(([k, v]) => `<option value="${k}">${v.icon} ${v.label}</option>`).join('');
  $('#pointKind').innerHTML = kindOpts;
  $('#p_kind').innerHTML = kindOpts;
  $('#pfilter').onclick = (e) => { const b = e.target.closest('button'); if (!b) return; filter = b.dataset.team; $('#pfilter .active')?.classList.remove('active'); b.classList.add('active'); renderList(); };

  // ---------- API ----------
  const api = async (url, method, body) => {
    const r = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || r.status);
    return j;
  };

  // ระยะตามเส้นทาง (กม.) ของตำแหน่งที่ใกล้เส้นที่สุด ใช้เส้นของระยะที่เลือกอยู่
  function alongKm(lngLat) {
    const d = getActive(); if (!d || d.coords.length < 2) return null;
    const c = d.coords; let best = { dist: Infinity, km: 0 }, acc = 0;
    for (let i = 1; i < c.length; i++) {
      const [ax, ay] = c[i - 1], [bx, by] = c[i], px = lngLat.lng, py = lngLat.lat;
      const kx = Math.cos(ay * Math.PI / 180); // ชดเชยลองจิจูดให้เป็นระยะใกล้เคียงจริง
      const dx = (bx - ax) * kx, dy = by - ay, L2 = dx * dx + dy * dy;
      let t = L2 ? (((px - ax) * kx) * dx + (py - ay) * dy) / L2 : 0; t = Math.max(0, Math.min(1, t));
      const qx = ax + (bx - ax) * t, qy = ay + (by - ay) * t;
      const dist = segKm([px, py], [qx, qy]);
      if (dist < best.dist) best = { dist, km: acc + segKm(c[i - 1], [qx, qy]) };
      acc += segKm(c[i - 1], c[i]);
    }
    return best.dist < 0.15 ? Math.round(best.km * 100) / 100 : null;  // ไกลเกิน 150 ม. ถือว่าไม่อยู่บนเส้น
  }

  function nextCode(kind) {
    const pre = KINDS[kind].prefix; if (!pre) return '';
    const used = new Set(points.filter((p) => p.kind === kind).map((p) => p.code));
    for (let i = 1; i < 999; i++) if (!used.has(pre + i)) return pre + i;
    return '';
  }

  // ---------- create / update / delete ----------
  async function createAt(lngLat, kindOverride, extra = {}) {
    if (!eventId) return toast('บันทึกงานก่อน แล้วค่อยวางจุด');
    const kind = kindOverride || $('#pointKind').value;
    const km = alongKm(lngLat);
    const body = { kind, team: KINDS[kind].team, code: nextCode(kind), lng: +lngLat.lng.toFixed(6), lat: +lngLat.lat.toFixed(6),
      km_mark: km, name: extra.name || `${KINDS[kind].label}${km != null ? ' กม. ' + km : ''}`, need_count: kind === 'water' ? 3 : 1, sort: points.length, ...extra };
    try {
      const p = await api(`/api/events/${eventId}/points`, 'POST', body);
      points.push(p); addMarker(p); renderList(); select(p.id, false);
      return p;
    } catch (e) { toast('วางจุดไม่สำเร็จ: ' + e.message); }
  }
  async function update(p, patch) {
    try {
      const np = await api(`/api/points/${p.id}`, 'PUT', patch);
      Object.assign(p, np); refreshMarker(p); renderList(); if (selected === p.id) fillForm(p);
    } catch (e) { toast('บันทึกจุดไม่สำเร็จ: ' + e.message); }
  }
  async function remove(p) {
    try {
      await api(`/api/points/${p.id}`, 'DELETE');
      points = points.filter((x) => x.id !== p.id); markers.get(p.id)?.remove(); markers.delete(p.id);
      if (selected === p.id) { selected = null; $('#pedit').hidden = true; }
      renderList(); toast('ลบจุดแล้ว');
    } catch (e) { toast('ลบไม่สำเร็จ: ' + e.message); }
  }

  // ---------- markers ----------
  function markerEl(p) {
    const k0 = KINDS[p.kind] || KINDS.other, k = Teams.look(p, k0.icon, k0.color);
    const el = document.createElement('div');
    el.className = 'pt-marker' + (p.id === selected ? ' sel' : '');
    el.style.setProperty('--c', k.color);
    el.innerHTML = `<span class="ico${p.kind === 'medical' ? ' med' : ''}">${k.icon}</span><span class="lbl">${esc(p.code || p.name)}</span>`;
    el.title = `${p.code ? p.code + ' · ' : ''}${p.name}`;
    el.addEventListener('click', (e) => { e.stopPropagation(); select(p.id, false); });
    return el;
  }
  function addMarker(p) {
    if (p.lng == null) return;
    const m = new maplibregl.Marker({ element: markerEl(p), draggable: true, anchor: 'bottom' }).setLngLat([p.lng, p.lat]).addTo(map);
    m.on('dragend', () => { const ll = m.getLngLat(); const km = alongKm(ll); update(p, { lng: +ll.lng.toFixed(6), lat: +ll.lat.toFixed(6), km_mark: km ?? p.km_mark }); });
    markers.set(p.id, m);
  }
  function refreshMarker(p) { markers.get(p.id)?.remove(); markers.delete(p.id); addMarker(p); }

  // ---------- list + form ----------
  function renderList() {
    const list = points.filter((p) => !filter || p.team === filter).sort((a, b) => (a.km_mark ?? 999) - (b.km_mark ?? 999) || a.id - b.id);
    const need = points.reduce((s, p) => s + (p.need_count || 0), 0);
    $('#pointsCount').textContent = points.length ? `${points.length} จุด · ต้องการ ${need} คน` : '';
    $('#pointsNote').hidden = !!points.length;
    $('#plist').innerHTML = list.map((p) => { const k0 = KINDS[p.kind] || KINDS.other, k = Teams.look(p, k0.icon, k0.color); return `<button type="button" class="prow ${p.id === selected ? 'sel' : ''}" data-id="${p.id}">
      <span class="pi" style="--c:${k.color}">${k.icon}</span>
      <span class="pn"><b>${esc(p.code ? p.code + ' · ' : '')}${esc(p.name)}</b><small>${Teams.label(p.team)}${p.km_mark != null ? ` · กม. ${p.km_mark}` : ''}${p.shift_start ? ` · ${p.shift_start}–${p.shift_end || ''}` : ''}</small></span>
      <span class="pc num">${p.need_count}</span></button>`; }).join('') || (points.length ? '<div class="small muted">ไม่มีจุดในทีมนี้</div>' : '');
    $('#plist').querySelectorAll('.prow').forEach((b) => b.onclick = () => select(+b.dataset.id, true));
  }
  function select(id, fly) {
    const prev = selected; selected = id;
    const p = points.find((x) => x.id === id); if (!p) return;
    if (prev != null) { const pp = points.find((x) => x.id === prev); if (pp) refreshMarker(pp); }
    refreshMarker(p); fillForm(p); $('#pedit').hidden = false; renderList();
    if (fly) map.flyTo({ center: [p.lng, p.lat], zoom: Math.max(map.getZoom(), 16), duration: 500 });
    $('#pedit').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }
  function fillForm(p) {
    $('#p_code').value = p.code || ''; $('#p_name').value = p.name || ''; $('#p_kind').value = p.kind; $('#p_team').value = p.team;
    $('#p_need').value = p.need_count ?? 1; $('#p_start').value = p.shift_start || ''; $('#p_end').value = p.shift_end || '';
    $('#p_km').value = p.km_mark ?? ''; $('#p_sector').value = p.sector || ''; $('#p_radius').value = p.radius_m ?? ''; $('#p_note').value = p.note || ''; $('#p_open').checked = !!p.open_volunteer;
  }
  $('#p_kind').onchange = () => { $('#p_team').value = KINDS[$('#p_kind').value].team; };
  $('#p_save').onclick = () => {
    const p = points.find((x) => x.id === selected); if (!p) return;
    update(p, { code: $('#p_code').value.trim() || null, name: $('#p_name').value.trim() || p.name, kind: $('#p_kind').value, team: $('#p_team').value,
      need_count: +$('#p_need').value || 0, shift_start: $('#p_start').value || null, shift_end: $('#p_end').value || null,
      km_mark: $('#p_km').value === '' ? null : +$('#p_km').value, sector: $('#p_sector').value.trim() || null,
      radius_m: $('#p_radius').value === '' ? null : +$('#p_radius').value, note: $('#p_note').value.trim() || null, open_volunteer: $('#p_open').checked }).then(() => toast('บันทึกจุดแล้ว'));
  };
  $('#p_fly').onclick = () => { if (selected != null) select(selected, true); };
  $('#p_del').onclick = () => { const p = points.find((x) => x.id === selected); if (p && window.confirm(`ลบจุด ${p.code ? p.code + ' ' : ''}${p.name}?`)) remove(p); };

  // ---------- จุดน้ำอัตโนมัติ ----------
  $('#autoWater').onclick = async (e) => {
    if (e.target.id === 'waterKm') return;
    const d = getActive(); if (!d || d.coords.length < 2) return toast('วาดเส้นทางของระยะที่เลือกก่อน');
    if (!eventId) return toast('บันทึกงานก่อน');
    const step = +$('#waterKm').value || 2;
    const c = d.coords; let acc = 0, next = step, made = 0;
    const existing = points.filter((p) => p.kind === 'water');
    for (let i = 1; i < c.length && next < lineKm(c) - 0.3; i++) {
      const seg = segKm(c[i - 1], c[i]);
      while (acc + seg >= next) {
        const t = (next - acc) / seg;
        const lng = c[i - 1][0] + (c[i][0] - c[i - 1][0]) * t, lat = c[i - 1][1] + (c[i][1] - c[i - 1][1]) * t;
        // ข้ามถ้ามีจุดน้ำเดิมอยู่ใกล้กว่า 150 ม. (เส้นทางหลายระยะมักซ้อนกัน)
        if (!existing.some((p) => segKm([p.lng, p.lat], [lng, lat]) < 0.15)) {
          const p = await createAt({ lng, lat }, 'water', { name: `จุดน้ำ กม. ${next}`, km_mark: next, need_count: 3 });
          if (p) { existing.push(p); made++; }
        }
        next += step;
      }
      acc += seg;
    }
    toast(made ? `สร้างจุดน้ำ ${made} จุด` : 'ไม่มีจุดใหม่ (มีจุดน้ำอยู่แล้วตามระยะนี้)');
  };
  const lineKm = (c) => { let s = 0; for (let i = 1; i < c.length; i++) s += segKm(c[i - 1], c[i]); return s; };

  // ---------- public ----------
  window.Points = {
    createAt,
    set(list) { markers.forEach((m) => m.remove()); markers.clear(); points = list.slice(); points.forEach(addMarker); renderList(); },
    list: () => points, refresh: () => { markers.forEach((m) => m.remove()); markers.clear(); points.forEach(addMarker); renderList(); },
  };
})();
