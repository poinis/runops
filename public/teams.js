'use strict';
// ฝ่าย/ทีมงานต่องาน (ใช้ร่วมทุกหน้า): ค่าเริ่มต้น 4 ฝ่าย ผู้จัดเพิ่ม/เปลี่ยนชื่อ/สี/ไอคอนได้ในหน้าแผนที่ (events.teams JSON)
// ทีม 'volunteer' ต้องมีเสมอ (ระบบรับสมัครอาสาและจุดที่เปิดให้อาสาเลือกผูกกับ id นี้) แต่เปลี่ยนชื่อได้
window.Teams = (() => {
  const DEF = [
    { id: 'police', name: 'ตำรวจ', icon: '👮', color: '#1e3a8a', unit: 'นาย' },
    { id: 'course', name: 'ทีมเส้นทาง', icon: '🚩', color: '#ea580c', unit: 'คน' },
    { id: 'volunteer', name: 'อาสาสมัคร', icon: '🙋', color: '#0284c7', unit: 'คน' },
    { id: 'medical', name: 'แพทย์', icon: '✚', color: '#dc2626', unit: 'คน' },
  ];
  // ตัวอย่างฝ่ายที่เพิ่มบ่อย (ปุ่มลัดในการ์ดแก้ฝ่าย)
  const PRESETS = [
    { name: 'อาสากู้ภัย', icon: '🚑', color: '#b91c1c', unit: 'คน' },
    { name: 'เจ้าหน้าที่อุทยาน', icon: '🌲', color: '#15803d', unit: 'คน' },
    { name: 'เจ้าหน้าที่สวนสัตว์', icon: '🦁', color: '#a16207', unit: 'คน' },
    { name: 'เทศกิจ', icon: '🦺', color: '#4338ca', unit: 'คน' },
    { name: 'ทหาร', icon: '🪖', color: '#365314', unit: 'นาย' },
    { name: 'อปพร.', icon: '🛡', color: '#0f766e', unit: 'คน' },
    { name: 'รปภ.', icon: '👷', color: '#52525b', unit: 'คน' },
    { name: 'ช่างภาพ', icon: '📷', color: '#9333ea', unit: 'คน' },
  ];
  // ไอคอนให้เลือก (จัดกลุ่ม) ใช้ในตัวเลือกไอคอนของการ์ดฝ่าย
  const ICONS = [
    ['คน / หน่วยงาน', ['👮', '👮‍♀️', '💂', '🪖', '🧑‍✈️', '👷', '👷‍♀️', '🦺', '🙋', '🙋‍♂️', '🧑‍🚒', '🧑‍⚕️', '👨‍⚕️', '👩‍⚕️', '🧑‍🔧', '🧑‍🌾', '🧑‍🏭', '🧑‍💼', '🧑‍🎓', '🧑‍🏫', '🧑‍🍳', '🧑‍🎤', '🧑‍🦽', '🕵️', '🧙', '🤵', '🧑‍🤝‍🧑', '👨‍👩‍👧', '🧓', '🧒', '🏃', '🚶', '🧘', '🙆', '💁', '🙏', '🫡', '🤝', '👋', '💪']],
    ['รถ / อุปกรณ์', ['🚑', '🚓', '🚒', '🚔', '🏍', '🚲', '🛵', '🚚', '🛻', '🚁', '🛶', '📻', '📷', '🎥', '🔦', '📣', '🪜', '🧰', '🧯']],
    ['สัญลักษณ์', ['✚', '🚩', '🏁', '🛡', '⚠️', '🚧', '🔰', '⭐', '❤️', '🔔', '📋', '🗺', '🧭', '⏱', '🥤', '💧', '🧊', '🍌', '🎒', '🏅', '🎤', '🎵', '●']],
    ['ธรรมชาติ / สถานที่', ['🌲', '🌳', '🌿', '🏞', '⛰', '🏕', '🦁', '🐘', '🦌', '🐒', '🦜', '🐾', '🌊', '🏖', '🏛', '🏫', '🏥', '🏟', '⛪', '🛕']],
  ];
  let list = DEF.map((t) => ({ ...t }));
  const parse = (v) => { try { const a = typeof v === 'string' ? JSON.parse(v) : v; return Array.isArray(a) && a.length ? a : null; } catch { return null; } };
  const get = (id) => list.find((t) => t.id === id) || { id, name: id || '?', icon: '●', color: '#64748b', unit: 'คน' };
  return {
    DEF, PRESETS, ICONS,
    set(v) { list = (parse(v) || DEF).map((t) => ({ ...t })); return list; },
    list: () => list, ids: () => list.map((t) => t.id), get,
    name: (id) => get(id).name, icon: (id) => get(id).icon, color: (id) => get(id).color, unit: (id) => get(id).unit || 'คน',
    label: (id) => `${get(id).icon} ${get(id).name}`,
    newId: () => 't' + Date.now().toString(36).slice(-5) + Math.floor(Math.random() * 36).toString(36),
    // ไอคอน/สีของหมุด: จุดที่เป็น "คนประจำ" (จราจร สายตรวจ มาร์แชล อื่นๆ) ใช้ของฝ่าย ส่วนจุดบริการ (น้ำ พยาบาล ฝากของ อาหาร เส้นชัย) ใช้ของประเภทจุด
    look(p, kindIcon, kindColor) { const t = get(p.team); const staffKind = ['traffic', 'patrol', 'marshal', 'other'].includes(p.kind); return { icon: staffKind ? t.icon : (kindIcon || t.icon), color: staffKind ? t.color : (kindColor || t.color) }; },
    // ตัวเลือกไอคอน: เปิดใต้ปุ่ม anchor → เรียก onPick(emoji) ; กดข้างนอก/Esc ปิด
    pickIcon(anchor, current, onPick) {
      document.querySelector('.icopick')?.remove();
      const box = document.createElement('div'); box.className = 'icopick';
      box.innerHTML = ICONS.map(([g, arr]) => `<div class="g">${g}</div><div class="grid">${arr.map((e) => `<button type="button" class="${e === current ? 'on' : ''}" data-e="${e}">${e}</button>`).join('')}</div>`).join('')
        + `<div class="g">หรือพิมพ์/วางอีโมจิเอง</div><div class="own"><input maxlength="4" value="${current || ''}" placeholder="😀"><button type="button" class="btn sm ok">ใช้</button></div>`;
      const r = anchor.getBoundingClientRect();
      box.style.top = (r.bottom + window.scrollY + 4) + 'px'; box.style.left = Math.max(8, Math.min(r.left + window.scrollX, window.innerWidth - 300)) + 'px';
      document.body.appendChild(box);
      const close = () => { box.remove(); document.removeEventListener('mousedown', out, true); document.removeEventListener('keydown', esc, true); };
      const out = (e) => { if (!box.contains(e.target) && e.target !== anchor) close(); };
      const esc = (e) => { if (e.key === 'Escape') close(); };
      setTimeout(() => { document.addEventListener('mousedown', out, true); document.addEventListener('keydown', esc, true); }, 0);
      box.querySelectorAll('.grid button').forEach((b) => b.onclick = () => { onPick(b.dataset.e); close(); });
      box.querySelector('.ok').onclick = () => { const v = box.querySelector('.own input').value.trim(); if (v) { onPick(v); close(); } };
      box.querySelector('.own input').onkeydown = (e) => { if (e.key === 'Enter') box.querySelector('.ok').click(); };
    },
  };
})();
