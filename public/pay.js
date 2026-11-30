'use strict';
// โต๊ะจ่ายเงินสด: อาสา/เด็กจุดน้ำที่มาทำงาน → ยืนยันหน้า → บันทึก "จ่ายเงินสดแล้ว" (POST /api/assignments/:id/pay method=cash, กันจ่ายซ้ำ)
const $ = (s) => document.querySelector(s);
const eventId = Number(location.pathname.match(/^\/e\/(\d+)/)[1]);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const toast = (m) => { const t = $('#toast'); t.textContent = m; t.classList.add('show'); clearTimeout(toast.h); toast.h = setTimeout(() => t.classList.remove('show'), 2600); };
const api = async (url, method = 'GET', body) => { const r = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined, cache: 'no-store' }); const j = await r.json().catch(() => ({}));
  if (r.status === 401) { location.href = '/login?next=' + encodeURIComponent(location.pathname); throw new Error('login'); } if (!r.ok) throw new Error(j.error || r.status); return j; };
const thTime = (iso) => iso ? new Date(iso.replace(' ', 'T') + 'Z').toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' }) : '';
const baht = (n) => Number(n || 0).toLocaleString('th-TH');
const came = (s) => !!(s.checked_at || ['checked_in', 'done'].includes(s.status));
let rows = [], filter = 'due', cur = null;

// ยอดตั้งต้นแยกประเภท (Staff / กยส.) จำไว้ในเครื่องนี้
for (const [id, k] of [['defStaff', 'staff'], ['defKys', 'kys']]) {
  try { $('#' + id).value = localStorage.getItem(`ro_cash_amt_${eventId}_${k}`) || ''; } catch {}
  $('#' + id).onchange = () => { try { localStorage.setItem(`ro_cash_amt_${eventId}_${k}`, $('#' + id).value.trim()); } catch {} render(); };
}
const ctBadge = (s) => s.crew_type ? ` <span class="ctb ${s.crew_type}">${s.crew_type === 'kys' ? 'กยส.' : s.crew_type === 'medic' ? 'ทีมแพทย์' : 'Staff'}</span>` : '';

async function load() {
  const [ev, staff] = await Promise.all([api('/api/events/' + eventId), api(`/api/events/${eventId}/staff`)]);
  $('#title').textContent = '💵 โต๊ะจ่ายเงินสด · ' + ev.name; document.title = 'RunOps · จ่ายเงินสด · ' + ev.name;
  if (staff.length && !('pay_amount' in staff[0])) { $('#deny').hidden = false; $('#deny').textContent = 'บัญชีนี้ไม่มีสิทธิ์ดูข้อมูลเงิน — ขอสิทธิ์ "ข้อมูลเงิน" จากเจ้าของบริษัท'; return; }
  rows = staff.filter((s) => (s.team === 'volunteer' || ['self', 'walkup'].includes(s.source)) && !['cancelled', 'cancelled_late', 'organizer_cancelled', 'no_show'].includes(s.status));
  const pts = [...new Map(rows.filter((s) => s.point_id).map((s) => [s.point_id, s])).values()].sort((a, b) => String(a.point_code).localeCompare(String(b.point_code), 'th', { numeric: true }));
  const sel = $('#pt'), keep = sel.value; sel.innerHTML = '<option value="">ทุกจุด</option>' + pts.map((s) => `<option value="${s.point_id}">${esc(s.point_code || '')} ${esc(s.point_name || '')}</option>`).join(''); sel.value = keep;
  $('#ui').hidden = false; render(); $('#lastSync').textContent = 'อัปเดต ' + new Date().toLocaleTimeString('th-TH');
}
function amountOf(s) { return s.pay_amount != null ? s.pay_amount : (parseFloat($(s.crew_type === 'kys' ? '#defKys' : '#defStaff').value) || null); }
function render() {
  const cash = rows.filter((s) => s.paid_at && s.pay_method === 'cash'), due = rows.filter((s) => !s.paid_at && came(s));
  $('#sCash').textContent = baht(cash.reduce((n, s) => n + (Number(s.pay_amount) || 0), 0)); $('#sCashN').textContent = `จ่ายสดแล้ว ${cash.length} คน (บาท)`;
  $('#sDue').textContent = due.length; $('#sAll').textContent = rows.length;
  const qn = $('#q').value.trim().toLowerCase(), pt = Number($('#pt').value) || null, ty = $('#ty').value;
  const list = rows.filter((s) => (filter === 'due' ? !s.paid_at : filter === 'paid' ? !!s.paid_at : true) && (!pt || s.point_id === pt) && (!ty || s.crew_type === ty)
      && (!qn || [s.name, s.phone, s.unit, s.point_code].some((v) => String(v || '').toLowerCase().includes(qn))))
    .sort((a, b) => (came(b) - came(a)) || String(a.point_code).localeCompare(String(b.point_code), 'th', { numeric: true }) || a.name.localeCompare(b.name, 'th'));
  $('#list').innerHTML = list.slice(0, 200).map((s) => { const amt = amountOf(s);
    const att = s.checked_at ? `เข้า ${thTime(s.checked_at)}${s.checkout_at ? ` · ออก ${thTime(s.checkout_at)}` : ' · <span class="warn">ยังไม่เช็กเอาต์</span>'}` : '<span class="warn">ยังไม่เช็กอิน</span>';
    const right = s.paid_at ? `<span class="done">${s.pay_method === 'cash' ? '💵 จ่ายสด' : '💸 โอน'} ${baht(s.pay_amount)}</span>`
      : `<button class="btn primary" data-id="${s.id}" type="button">💵 จ่าย${amt ? ' ' + baht(amt) : ''}</button>`;
    return `<div class="p ${s.paid_at ? 'paid' : ''}">${s.avatar_url ? `<img src="${esc(s.avatar_url)}" alt="" loading="lazy">` : '<span class="ph">🙋</span>'}
      <div style="min-width:0"><b>${esc(s.name)}</b>${ctBadge(s)}<small>${esc(s.point_code || '-')} · ${esc(s.phone || '')}${s.unit ? ' · ' + esc(s.unit) : ''}</small><small>${att}</small>
      ${s.paid_at ? `<small>${thTime(s.paid_at)} น.${s.paid_by ? ' · ' + esc(s.paid_by) : ''} <button class="btn sm" data-undo="${s.id}" type="button">ยกเลิก</button></small>` : ''}</div>${right}</div>`; }).join('')
    || `<div class="empty">${filter === 'due' ? 'ไม่มีคนที่ยังไม่จ่ายตามตัวกรองนี้' : 'ไม่พบรายชื่อ'}</div>`;
  $('#list').querySelectorAll('[data-id]').forEach((b) => b.onclick = () => openSheet(rows.find((x) => x.id === +b.dataset.id)));
  $('#list').querySelectorAll('[data-undo]').forEach((b) => b.onclick = async () => {
    if (b.dataset.sure !== '1') { b.dataset.sure = '1'; b.textContent = 'แตะอีกครั้งเพื่อยกเลิก'; setTimeout(() => { b.dataset.sure = ''; b.textContent = 'ยกเลิก'; }, 3000); return; }
    const s = rows.find((x) => x.id === +b.dataset.undo);
    try { const r = await api(`/api/assignments/${s.id}/pay`, 'POST', { paid: false }); Object.assign(s, r); render(); toast('ยกเลิกการจ่ายแล้ว'); } catch (e) { toast(e.message); } });
}
function openSheet(s) {
  cur = s; const amt = amountOf(s);
  $('#shPic').innerHTML = s.avatar_url ? `<img src="${esc(s.avatar_url)}" alt="">` : '<span class="ph">🙋</span>';
  $('#shName').innerHTML = esc(s.name) + ctBadge(s);
  $('#shInfo').textContent = [s.point_code && `จุด ${s.point_code}`, s.phone, s.unit, s.checked_at ? `เข้า ${thTime(s.checked_at)}${s.checkout_at ? ' ออก ' + thTime(s.checkout_at) : ''}` : 'ยังไม่เช็กอิน'].filter(Boolean).join(' · ');
  $('#shAmt').value = amt ?? ''; $('#shNote').value = ''; $('#shErr').textContent = '';
  $('#sheet').hidden = false; $('#shOk').disabled = false; $('#shOk').focus();
}
$('#shCancel').onclick = () => { $('#sheet').hidden = true; cur = null; };
$('#sheet').onclick = (e) => { if (e.target.id === 'sheet') $('#shCancel').click(); };
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#sheet').hidden) $('#shCancel').click(); });
$('#shOk').onclick = async () => {
  const amount = parseFloat($('#shAmt').value); if (!amount) { $('#shErr').textContent = 'ใส่จำนวนเงิน'; return; }
  $('#shOk').disabled = true; $('#shErr').textContent = '';
  try { const body = { amount, paid: true, method: 'cash', only_if_unpaid: true }; if ($('#shNote').value.trim()) body.note = $('#shNote').value.trim();
    const r = await api(`/api/assignments/${cur.id}/pay`, 'POST', body); Object.assign(cur, r);
    $('#sheet').hidden = true; toast(`💵 จ่าย ${cur.name} ${baht(amount)} บาท แล้ว`); cur = null; render(); $('#q').select(); }
  catch (e) { $('#shErr').textContent = e.message; $('#shOk').disabled = false; load().catch(() => {}); }
};
$('#q').oninput = render; $('#pt').onchange = render; $('#ty').onchange = render;
$('#tabs').onclick = (e) => { const b = e.target.closest('button'); if (!b) return; filter = b.dataset.f; $('#tabs .active').classList.remove('active'); b.classList.add('active'); render(); };
load().catch((e) => { if (e.message !== 'login') toast(e.message); });
setInterval(() => { if (!document.hidden && $('#sheet').hidden) load().catch(() => {}); }, 20000);   // หลายโต๊ะจ่ายพร้อมกัน เห็นกันภายใน 20 วิ
