'use strict';
// หน้าข้อมูลงาน: การ์ดค่างานแสดงเป็น "ข้อมูลอ่านอย่างเดียว" (เหมือนข้อมูลของฉันในหน้าอาสา) — ต้องกด ✏️ Edit ที่การ์ดก่อนถึงมีช่องให้แก้
// section[data-lock="main|teams|sched"] · main = ข้อมูลงาน/ระยะ/กติกา/รับสมัคร (บันทึกด้วย #save) · teams = #teamsSave · sched = #schedSave
// บันทึกสำเร็จ → event.js ส่ง ro-saved (detail = กลุ่ม) → กลับเป็นอ่านอย่างเดียว · ยกเลิก = โหลดหน้าใหม่ (ทิ้งค่าที่แก้)
// งานใหม่ (ยังไม่บันทึก) แก้ได้เลย · เส้นทาง/จุดบนแผนที่ไม่เกี่ยว
(function () {
  if (!/^\/e\/\d+/.test(location.pathname)) return;
  const $ = (s, r = document) => r.querySelector(s);
  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const css = document.createElement('style');
  css.textContent = `section[data-lock] > h2{display:flex;flex-wrap:wrap;align-items:center;gap:6px}
    section[data-lock] .lk-edit{margin-left:auto;font-size:13px}
    section[data-lock].ro > :not(h2):not(.lk-sum){display:none!important}
    section[data-lock]:not(.ro) > .lk-sum{display:none}
    section[data-lock].ro > h2 > .muted:not(:has(a)){display:none}
    .lk-sum{display:grid;grid-template-columns:minmax(80px,40%) 1fr;gap:6px 14px;font-size:14px;margin-top:4px}
    .lk-sum > span{color:var(--muted)} .lk-sum > b{font-weight:500;word-break:break-word;white-space:pre-line}
    .lk-sum .dot{display:inline-block;width:10px;height:10px;border-radius:50%;margin-right:6px;vertical-align:middle}
    .lk-act{display:flex;gap:8px;margin-top:6px;padding-top:10px;border-top:1px dashed var(--line)}
    section[data-lock].editing{outline:2px solid #f5b041;outline-offset:6px;border-radius:4px}`;
  document.head.appendChild(css);
  const SAVE = { main: '#save', teams: '#teamsSave', sched: '#schedSave' };
  const secs = [...document.querySelectorAll('section[data-lock]')];
  const editing = new Set();
  // ---------- สรุปค่าเป็นข้อความ ----------
  const lblText = (l) => [...l.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join(' ').trim();
  function val(el) {
    if (el.type === 'checkbox') return el.checked ? '✓ ใช่' : '— ไม่';
    if (el.tagName === 'SELECT') return el.selectedOptions[0] ? el.selectedOptions[0].textContent : '';
    if (el.type === 'date' && el.value) { const [y, m, d] = el.value.split('-'); return `${+d}/${+m}/${+y + 543}`; }
    return el.value;
  }
  function summary(sec) {
    const g = sec.dataset.lock; const rows = [];
    if (sec.querySelector('#dists')) {
      sec.querySelectorAll('#dists .dist:not(.head)').forEach((r) => {
        const v = (k) => (r.querySelector(`[data-k="${k}"]`) || {}).value || '';
        const sw = (r.querySelector('.sw') || {}).value || '#999';
        rows.push([`<i class="dot" style="background:${esc(sw)}"></i>${esc(v('name') || '-')}`,
          esc([v('km') && v('km') + ' กม.', v('runners') !== '' && Number(v('runners')).toLocaleString('th-TH') + ' คน', v('start_time') && 'ปล่อยตัว ' + v('start_time') + ' น.'].filter(Boolean).join(' · ') || '-')]);
      });
    } else if (g === 'teams') {
      sec.querySelectorAll('.teamrow').forEach((r) => rows.push([`${esc($('.ic', r).textContent)} ${esc($('.nm', r).value)}`, `<i class="dot" style="background:${esc($('.co', r).value)}"></i>นับเป็น ${esc($('.un', r).value)}`]));
    } else if (g === 'sched') {
      rows.push(['รายการ', esc($('#schedule').value.trim() || '— ยังไม่ได้ใส่ (ใช้เวลาเช็กอินแทน)')]);
    } else {
      sec.querySelectorAll('label.f').forEach((l) => { const el = l.querySelector('input,select,textarea'); if (!el || el.type === 'file') return; rows.push([esc(lblText(l) || el.placeholder || ''), esc(val(el) || '-')]); });
    }
    let box = $('.lk-sum', sec); if (!box) { box = document.createElement('div'); box.className = 'lk-sum'; sec.appendChild(box); }
    const html = rows.map(([k, v]) => `<span>${k}</span><b>${v}</b>`).join('') || '<span>—</span><b></b>';
    if (box.innerHTML !== html) box.innerHTML = html;
  }
  // ---------- ปุ่มในการ์ด ----------
  secs.forEach((sec) => {
    const h = $('h2', sec);
    const b = document.createElement('button'); b.type = 'button'; b.className = 'btn sm lk-edit'; b.textContent = '✏️ Edit'; h.appendChild(b);
    const act = document.createElement('div'); act.className = 'lk-act';
    act.innerHTML = '<button type="button" class="btn sm primary lk-save">💾 บันทึก</button><button type="button" class="btn sm lk-cancel">ยกเลิก</button>';
    sec.appendChild(act);
    b.onclick = () => { editing.add(sec); apply(); };
    $('.lk-save', act).onclick = () => { const s = $(SAVE[sec.dataset.lock]); if (s) s.click(); };
    $('.lk-cancel', act).onclick = () => location.reload();
  });
  // ปุ่มบันทึกเดิมของการ์ดฝ่าย/กำหนดการ ซ่อนไว้ (ใช้ปุ่ม 💾 ในการ์ดแทน)
  ['#teamsSave', '#schedSave'].forEach((s) => { const el = $(s); if (el) el.style.display = 'none'; });
  function apply() {
    secs.forEach((sec) => {
      const ed = editing.has(sec);
      sec.classList.toggle('ro', !ed); sec.classList.toggle('editing', ed);
      const b = $('.lk-edit', sec); b.hidden = ed; b.disabled = !window.RO_LOADED;
      if (!ed) summary(sec);
    });
  }
  let pend = false;
  new MutationObserver((ms) => { if (pend || ms.every((m) => m.target.closest && m.target.closest('.lk-sum'))) return; pend = true; requestAnimationFrame(() => { pend = false; apply(); }); })
    .observe($('.side'), { childList: true, subtree: true });
  ['input', 'change'].forEach((t) => $('.side').addEventListener(t, () => { if (!pend) { pend = true; requestAnimationFrame(() => { pend = false; apply(); }); } }));
  window.addEventListener('ro-loaded', apply);
  window.addEventListener('ro-saved', (e) => { const g = e.detail || 'main'; secs.forEach((s) => { if (s.dataset.lock === g) editing.delete(s); }); apply(); });
  setTimeout(apply, 1500);   // ฝ่าย/กำหนดการ โหลดแยก
  apply();
})();
