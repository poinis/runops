'use strict';
// แลนด์มาร์กบนเส้นทาง (หน้าแผนที่ผู้จัด): ปัก/ลาก/แก้ชื่อ รายละเอียด รูป เครดิต เวลาหยุดโชว์ · ใช้ในหน้านำเสนอและหน้าแชร์สาธารณะ
window.LM = (() => {
  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  // หมุดแลนด์มาร์ก: element 0×0 anchor center เนื้อหาวางเหนือจุด (ไม่หลุดตอนซูม)
  function icon(l, cls = '') {
    return l.photo ? `<span class="lm-ic ${cls}" style="--c:${esc(l.color)};background-image:url('${esc(l.photo)}')"></span>` : `<span class="lm-ic ${cls}" style="--c:${esc(l.color)}">${esc(l.icon)}</span>`;
  }
  function pinEl(l) {
    const el = document.createElement('button'); el.type = 'button'; el.className = 'lm-pin'; el.style.setProperty('--c', l.color);
    el.innerHTML = `<span class="lm-in"><span class="lm-row">${icon(l)}<span class="lm-lb"><b>${esc(l.name)}</b>${l.subtitle ? `<small>${esc(l.subtitle)}</small>` : ''}</span></span><span class="lm-stem"></span></span>`;
    return el;
  }
  return { esc, icon, pinEl };
})();

(() => {
  if (!window.RO || !document.querySelector('#lmCard')) return;
  const { map, eventId, toast, setMode } = window.RO;
  const $ = (s) => document.querySelector(s), esc = LM.esc;
  let list = [], markers = new Map(), editing = null, newPhoto = null, removePhoto = false;
  const api = async (url, method = 'GET', body) => { const r = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined, cache: 'no-store' }); const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || r.status); return j; };
  function shrink(file) {
    return new Promise((resolve, reject) => { const img = new Image(); const url = URL.createObjectURL(file);
      img.onload = () => { const k = Math.min(1, 1400 / Math.max(img.width, img.height)); const c = document.createElement('canvas'); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height); URL.revokeObjectURL(url); resolve(c.toDataURL('image/jpeg', .85)); };
      img.onerror = () => reject(new Error('อ่านรูปไม่ได้')); img.src = url; });
  }

  function addMarker(l) {
    const el = LM.pinEl(l); el.title = 'ลากเพื่อย้าย · คลิกเพื่อแก้';
    el.onclick = (e) => { e.stopPropagation(); edit(l.id); };
    const mk = new maplibregl.Marker({ element: el, anchor: 'center', draggable: true }).setLngLat([l.lng, l.lat]).addTo(map);
    mk.on('dragend', async () => { const p = mk.getLngLat(); try { const n = await api(`/api/landmarks/${l.id}`, 'PUT', { lng: p.lng, lat: p.lat }); Object.assign(l, n); toast('ย้ายแลนด์มาร์กแล้ว'); } catch (err) { toast(err.message); mk.setLngLat([l.lng, l.lat]); } });
    markers.set(l.id, mk);
  }
  function renderMarkers() { markers.forEach((m) => m.remove()); markers.clear(); list.forEach(addMarker); }
  function renderList() {
    $('#lmCount').textContent = list.length ? `${list.length} จุด` : '';
    $('#lmList').innerHTML = list.length ? list.map((l) => `<button type="button" class="lmrow ${editing === l.id ? 'sel' : ''}" data-id="${l.id}">${LM.icon(l)}<span><b>${esc(l.name)}</b><small>${esc(l.subtitle || '')}${l.play ? ` · หยุดโชว์ ${l.hold} วิ` : ' · ไม่หยุดตอนเล่นเส้นทาง'}${l.photo ? ' · มีรูป' : ''}</small></span></button>`).join('')
      : '<div class="small muted">ยังไม่มีแลนด์มาร์ก กด "ปักแลนด์มาร์ก" แล้วคลิกบนแผนที่ เช่น วัด สะพาน มหาวิทยาลัย จุดชมวิว</div>';
    $('#lmList').querySelectorAll('.lmrow').forEach((b) => b.onclick = () => { edit(+b.dataset.id); const l = list.find((x) => x.id === +b.dataset.id); map.easeTo({ center: [l.lng, l.lat], zoom: Math.max(map.getZoom(), 15.5) }); });
  }
  function edit(id) {
    const l = list.find((x) => x.id === id); if (!l) return;
    editing = id; newPhoto = null; removePhoto = false; renderList();
    const f = $('#lmEdit'); f.hidden = false;
    f.querySelector('.lm-f-name').value = l.name; f.querySelector('.lm-f-sub').value = l.subtitle || ''; f.querySelector('.lm-f-detail').value = l.detail || '';
    f.querySelector('.lm-f-icon').textContent = l.icon; f.querySelector('.lm-f-color').value = l.color;
    f.querySelector('.lm-f-credit').value = l.credit || ''; f.querySelector('.lm-f-creditUrl').value = l.credit_url || '';
    f.querySelector('.lm-f-hold').value = l.hold; f.querySelector('.lm-f-play').checked = !!l.play;
    showPhoto(l.photo);
    f.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }
  function showPhoto(src) { const box = $('#lmEdit .lm-f-photo'); box.innerHTML = src ? `<img src="${esc(src)}" alt=""><button type="button" class="btn sm lm-f-rmphoto">ลบรูป</button>` : '<span class="small muted">ยังไม่มีรูป</span>';
    const rm = box.querySelector('.lm-f-rmphoto'); if (rm) rm.onclick = () => { newPhoto = null; removePhoto = true; showPhoto(null); }; }
  async function save() {
    const l = list.find((x) => x.id === editing); if (!l) return;
    const f = $('#lmEdit');
    const body = { name: f.querySelector('.lm-f-name').value, subtitle: f.querySelector('.lm-f-sub').value, detail: f.querySelector('.lm-f-detail').value,
      icon: f.querySelector('.lm-f-icon').textContent.trim(), color: f.querySelector('.lm-f-color').value, credit: f.querySelector('.lm-f-credit').value, credit_url: f.querySelector('.lm-f-creditUrl').value,
      hold: +f.querySelector('.lm-f-hold').value, play: f.querySelector('.lm-f-play').checked };
    if (newPhoto) body.photo_data = newPhoto; else if (removePhoto) body.photo_remove = true;
    try { const n = await api(`/api/landmarks/${l.id}`, 'PUT', body); Object.assign(l, n); newPhoto = null; removePhoto = false; renderMarkers(); renderList(); toast('บันทึกแลนด์มาร์กแล้ว'); } catch (err) { toast(err.message); }
  }
  async function createAt(lngLat) {
    setMode('off');
    try { const l = await api(`/api/events/${eventId}/landmarks`, 'POST', { name: 'แลนด์มาร์กใหม่', lng: lngLat.lng, lat: lngLat.lat, icon: '📍', color: '#7c3aed', sort: list.length });
      list.push(l); addMarker(l); edit(l.id); $('#lmEdit .lm-f-name').select(); toast('ปักแล้ว ใส่ชื่อและรายละเอียดได้เลย'); } catch (err) { toast(err.message); }
  }

  // ---------- UI ----------
  const f = $('#lmEdit');
  f.querySelector('.lm-f-icon').onclick = (e) => Teams.pickIcon(e.currentTarget, e.currentTarget.textContent.trim(), (v) => { f.querySelector('.lm-f-icon').textContent = v; });
  f.querySelector('.lm-f-file').onchange = async (e) => { const file = e.target.files[0]; if (!file) return; try { newPhoto = await shrink(file); removePhoto = false; showPhoto(newPhoto); } catch (err) { toast(err.message); } e.target.value = ''; };
  f.querySelector('.lm-f-save').onclick = save;
  f.querySelector('.lm-f-close').onclick = () => { editing = null; f.hidden = true; renderList(); };
  f.querySelector('.lm-f-del').onclick = async () => {
    const l = list.find((x) => x.id === editing); if (!l || !window.confirm(`ลบแลนด์มาร์ก "${l.name}"?`)) return;
    try { await api(`/api/landmarks/${l.id}`, 'DELETE'); list = list.filter((x) => x !== l); editing = null; f.hidden = true; renderMarkers(); renderList(); toast('ลบแล้ว'); } catch (err) { toast(err.message); }
  };
  $('#lmAdd').onclick = () => { if (!eventId) return toast('บันทึกงานก่อน'); setMode(window.RO.getMode() === 'landmark' ? 'off' : 'landmark'); };

  window.Landmarks = { createAt };
  if (eventId) { $('#lmCard').hidden = false; api(`/api/events/${eventId}/landmarks`).then((r) => { list = r; renderMarkers(); renderList(); }).catch(() => {}); }
})();
