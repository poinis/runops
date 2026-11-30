'use strict';
// หน้ามือถือเจ้าหน้าที่: รหัสจุด → เลือกชื่อ → เช็กอินด้วย GPS (ขอตำแหน่งเฉพาะตอนกด)
const $ = (s) => document.querySelector(s);
const eventId = Number(location.pathname.match(/^\/c\/(\d+)/)[1]);
const KEY = 'runops-token-' + eventId;
let token = '', data = null, me = null;

// รหัสเครื่อง: เครื่องแรกที่เช็กอินจะถูกผูกกับชื่อ
let device = '';
try { device = localStorage.getItem('runops-device') || ''; if (!device) { device = crypto.randomUUID(); localStorage.setItem('runops-device', device); } } catch { device = ''; }
try { token = sessionStorage.getItem(KEY) || ''; } catch {}
try { me = Number(localStorage.getItem(KEY + '-me')) || null; } catch {}

const api = async (url, method = 'GET', body) => {
  const r = await fetch(url, { method, headers: { 'Content-Type': 'application/json', 'X-Token': token }, body: body ? JSON.stringify(body) : undefined, cache: 'no-store' });
  const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || 'ผิดพลาด ' + r.status); return j;
};
const thTime = (iso) => iso ? new Date(iso.replace(' ', 'T') + 'Z').toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' }) : '';
const thDate = (d) => d ? new Date(d + 'T00:00:00').toLocaleDateString('th-TH', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }) : '';

async function init() {
  const ev = await fetch('/api/events/' + eventId).then((r) => r.ok ? r.json() : null);
  if (!ev) { $('#evName').textContent = 'ไม่พบงาน'; return; }
  $('#evName').textContent = ev.name;
  $('#evInfo').textContent = `${thDate(ev.date)} · เช็กอิน ${ev.checkin_open || '-'}–${ev.checkin_close || '-'} น.`;
  const A = Number(new URLSearchParams(location.search).get('a')) || 0;
  if (A) {   // มาจาก "งานของฉัน" (อาสาที่เข้าระบบแล้ว): ไม่ต้องพิมพ์รหัสจุด/เลือกชื่อ
    try {
      const r = await fetch(`/api/v/assignments/${A}/checkin-session`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ device }) });
      const j = await r.json().catch(() => ({}));
      if (r.ok) { token = j.token; me = j.assignment_id; try { sessionStorage.setItem(KEY, token); localStorage.setItem(KEY + '-me', String(me)); } catch {}
        const openInc = new URLSearchParams(location.search).get('inc') === '1';
        history.replaceState(null, '', location.pathname); data = await api('/api/checkin/status'); showPoint(); if (openInc) $('#incBtn').click(); return; }
      $('#codeErr').textContent = j.error || '';
    } catch {}
  }
  if (token) { try { data = await api('/api/checkin/status'); showPoint(); return; } catch { token = ''; } }
  showCode();
}
function showCode() { $('#stepCode').hidden = false; $('#stepPoint').hidden = true; $('#code').focus(); }
$('#codeBtn').onclick = async () => {
  const code = $('#code').value.trim().toUpperCase(); $('#codeErr').textContent = '';
  if (!code) return $('#codeErr').textContent = 'กรอกรหัสจุด';
  $('#codeBtn').disabled = true;
  try {
    const r = await api(`/api/events/${eventId}/checkin/login`, 'POST', { code, device });
    token = r.token; try { sessionStorage.setItem(KEY, token); } catch {}
    data = r; showPoint();
  } catch (e) { $('#codeErr').textContent = e.message; }
  $('#codeBtn').disabled = false;
};
$('#code').onkeydown = (e) => { if (e.key === 'Enter') $('#codeBtn').click(); };
$('#logout').onclick = () => { token = ''; try { sessionStorage.removeItem(KEY); } catch {} data = null; $('#code').value = ''; showCode(); };

function showPoint() {
  const { point: p, event: ev, people } = data;
  $('#stepCode').hidden = true; $('#stepPoint').hidden = false;
  $('#pCode').textContent = 'รหัสจุด ' + (p.code || '-');
  $('#pName').textContent = p.name;
  $('#pMeta').textContent = [p.shift_start ? `ประจำ ${p.shift_start}–${p.shift_end || ''} น.` : '', p.note].filter(Boolean).join(' · ');
  $('#pKv').innerHTML = `<span>รัศมีเช็กอิน</span><span>${p.radius_m} ม.</span><span>คนที่จุดนี้</span><span>${people.length} / ${p.need_count}</span>`;
  const w = ev.window;
  $('#windowNote').hidden = w.open && !ev.testing;
  $('#windowNote').textContent = ev.testing ? 'โหมดทดสอบ: งานยังเป็นร่าง เช็กอินได้ตลอดเวลา' : w.open ? '' : `เช็กอินได้เฉพาะ ${thDate(w.date)} เวลา ${w.from}–${w.to} น.`;
  if (p.lat != null) { $('#navLink').hidden = false; $('#navLink').href = `https://www.google.com/maps/dir/?api=1&destination=${p.lat},${p.lng}&travelmode=walking`; }
  if (me && !people.some((x) => x.id === me)) me = null;
  renderPeople(); renderStock();
}
const incAllowed = () => { if (!data.incident_lead_only) return true; const m = data.people.find((x) => x.id === me); return !!(m && (m.role === 'lead' || m.team === 'medical')); };   // หัวหน้าจุด หรือทีมแพทย์
// ---------- สต็อกหน้าจุด (น้ำ/น้ำแข็ง/แก้ว) ----------
// แตะระดับ → แถบยืนยัน (กันมือโดน) → ส่ง · ส่งแล้วยกเลิกได้ภายใน 5 นาทีถ้ารถยังไม่รับงาน
const LV_ICON = { ok: '🟢', low: '🟡', out: '🔴' };
let stPend = null;   // { item, lv } รอยืนยัน
const sentAt = {};   // item → เวลา (ms) ที่ส่งจากเครื่องนี้
function renderStock() {
  const st = data && data.stock; $('#stockBox').hidden = !st; if (!st) return;
  $('#stockRows').innerHTML = Object.entries(st.items).map(([k, label]) => { const c = st.now[k] || {};
    const info = c.at ? `${LV_ICON[c.level]} ${st.levels[c.level]} · ${thTime(c.at)}${c.by ? ' · ' + esc(c.by) : ''}` : 'ยังไม่ได้แจ้ง';
    const pend = stPend && stPend.item === k ? stPend.lv : null;
    const canUndo = sentAt[k] && Date.now() - sentAt[k] < 5 * 60e3 && c.source === 'point' && !c.ack_at;
    return `<div class="srow"><div class="sh"><span>${label}</span><small>${info}</small></div>
      <div class="slv">${Object.entries(st.levels).map(([lv, name]) => `<button type="button" class="${lv} ${(pend || c.level) === lv ? 'on' : ''}" data-item="${k}" data-lv="${lv}" aria-pressed="${c.level === lv}">${LV_ICON[lv]} ${name}</button>`).join('')}</div>
      ${pend ? `<div class="sconf"><span>แจ้ง ${label} <b>${st.levels[pend]}</b>?</span><button type="button" class="ok" data-go="${k}">ยืนยันแจ้ง</button><button type="button" data-no="1">ยกเลิก</button></div>` : ''}
      ${!pend && c.level && c.level !== 'ok' ? `<div class="sack">${c.ack_at ? `🚚 รถรับงานแล้ว ${thTime(c.ack_at)}${c.ack_by ? ' · ' + esc(c.ack_by) : ''}` : '⏳ แจ้งแล้ว รอรถส่งของรับงาน'}</div>` : ''}
      ${!pend && canUndo ? `<button type="button" class="sundo" data-undo="${k}">↩️ กดผิด ยกเลิกการแจ้งนี้</button>` : ''}</div>`; }).join('');
  $('#stockRows').querySelectorAll('.slv button').forEach((b) => b.onclick = () => {
    const cur = (st.now[b.dataset.item] || {}).level;
    stPend = cur === b.dataset.lv && !stPend ? null : { item: b.dataset.item, lv: b.dataset.lv }; $('#stockErr').textContent = ''; renderStock(); });
  $('#stockRows').querySelectorAll('[data-no]').forEach((b) => b.onclick = () => { stPend = null; renderStock(); });
  $('#stockRows').querySelectorAll('[data-go]').forEach((b) => b.onclick = async () => {
    b.disabled = true; $('#stockErr').textContent = '';
    try { const mine = data.people.find((x) => x.id === me);
      const r = await api('/api/checkin/stock', 'POST', { item: stPend.item, level: stPend.lv, assignment_id: me, reporter: mine && mine.name });
      sentAt[stPend.item] = Date.now(); stPend = null; data.stock.now = r.now; renderStock(); } catch (e) { $('#stockErr').textContent = e.message; b.disabled = false; }
  });
  $('#stockRows').querySelectorAll('[data-undo]').forEach((b) => b.onclick = async () => {
    b.disabled = true; $('#stockErr').textContent = '';
    try { const r = await api('/api/checkin/stock/undo', 'POST', { item: b.dataset.undo }); delete sentAt[b.dataset.undo]; data.stock.now = r.now; renderStock(); }
    catch (e) { $('#stockErr').textContent = e.message; delete sentAt[b.dataset.undo]; renderStock(); }
  });
}
setInterval(async () => { if (document.hidden || !token || !data || !data.stock || $('#stepPoint').hidden) return; if (stPend) return; try { const d = await api('/api/checkin/status'); data.stock = d.stock; renderStock(); } catch {} }, 30000);
function renderPeople() {
  const { people } = data;
  $('#incBtn').hidden = !incAllowed();   // โหมดไม่เลือกจุด: ปุ่มแจ้งเหตุเฉพาะหัวหน้าจุด
  $('#people').innerHTML = people.map((x) => `<button type="button" class="person ${x.id === me ? 'me' : ''}" data-id="${x.id}">
    <span><b>${esc(x.name)}</b><small>${esc(x.rank || '')}${x.role === 'lead' ? ' · หัวหน้า' : ''}</small></span>
    <span class="pill ${x.checkout_at ? 'out' : x.checked_at ? (x.checkin_result === 'ok' ? 'ok' : 'outside') : ''}">${x.checkout_at ? `เช็กเอาต์ ${thTime(x.checkout_at)}` : x.checked_at ? `${x.photo_checkin_id ? '📷 ' : ''}เช็กอิน ${thTime(x.checked_at)}${x.checkin_result === 'outside' ? ' · นอกจุด' : ''}` : 'ยังไม่เช็กอิน'}</span>
  </button>`).join('') || '<div class="muted small">ยังไม่มีชื่อประจำจุดนี้ แจ้งหัวหน้าทีมให้เพิ่มชื่อ</div>';
  $('#people').querySelectorAll('.person').forEach((b) => b.onclick = () => { me = +b.dataset.id; try { localStorage.setItem(KEY + '-me', me); } catch {} renderPeople(); });
  const mine = people.find((x) => x.id === me);
  $('#checkinBtn').disabled = !mine;
  $('#checkinBtn').textContent = mine ? (mine.checkout_at ? '📷 กลับมาทำงานต่อ (เช็กอินใหม่)' : mine.checked_at ? '📷 เช็กอินซ้ำ (ถ่ายรูปใหม่)' : `📷 ถ่ายรูปและเช็กอิน — ${mine.name.split(' ')[0]}`) : '📷 เลือกชื่อก่อน';
  // เช็กเอาต์: แสดงเมื่อเช็กอินแล้วและยังไม่ออก · ปุ่มเช็กอินซ้ำย่อลงเป็นปุ่มรอง
  const canOut = !!(mine && mine.checked_at && !mine.checkout_at);
  $('#checkoutBtn').hidden = !canOut || !$('#coPanel').hidden;
  if (canOut) { const e = endInfo(); $('#checkoutBtn').classList.toggle('warn', !!e.early); $('#checkoutBtn').textContent = `🏁 เช็กเอาต์ (เลิกงาน)${e.hm ? ` · เลิก ${e.hm} น.` : ''}`; }
  $('#checkinBtn').classList.toggle('ghost', !!(mine && mine.checked_at && !mine.checkout_at));
  $('#ciHint').hidden = !!(mine && mine.checked_at);
  if (!mine || !canOut) $('#coPanel').hidden = true;
}

// ย่อรูปจากกล้องให้เล็กลง (ด้านยาวสุด 1280px, JPEG 0.75) ก่อนส่ง จะได้ส่งไหวแม้สัญญาณอ่อน
async function shrink(file) {
  const bmp = await createImageBitmap(file);
  const s = Math.min(1, 1280 / Math.max(bmp.width, bmp.height));
  const cv = document.createElement('canvas'); cv.width = Math.round(bmp.width * s); cv.height = Math.round(bmp.height * s);
  cv.getContext('2d').drawImage(bmp, 0, 0, cv.width, cv.height);
  return cv.toDataURL('image/jpeg', 0.75);
}

// กดปุ่ม → เปิดกล้อง → ได้รูปแล้วค่อยขอ GPS → ส่งทั้งคู่
$('#checkinBtn').onclick = () => { $('#ciErr').textContent = ''; $('#photo').value = ''; $('#photo').click(); };
$('#photo').onchange = async (e) => {
  const file = e.target.files[0]; if (!file) return;
  $('#result').hidden = true;
  if (!navigator.geolocation) return $('#ciErr').textContent = 'มือถือนี้ไม่รองรับ GPS';
  $('#checkinBtn').disabled = true; $('#checkinBtn').textContent = '⏳ กำลังหาตำแหน่ง…';
  try {
    const [photo, pos] = await Promise.all([shrink(file),
      new Promise((ok, err) => navigator.geolocation.getCurrentPosition(ok, err, { enableHighAccuracy: true, timeout: 25000, maximumAge: 0 }))]);
    $('#checkinBtn').textContent = '⏳ กำลังส่ง…';
    const c = pos.coords;
    const r = await api('/api/checkin', 'POST', { assignment_id: me, lat: c.latitude, lng: c.longitude, accuracy: c.accuracy, device, photo });
    data = r;
    const el = $('#result'); el.hidden = false;
    el.className = 'status ' + (r.result === 'ok' ? 'ok' : 'warn');
    el.innerHTML = (r.result === 'ok' ? `<b>เช็กอินสำเร็จ ✓</b>${thTime(r.at)} น. · ห่างจุด ${r.distance_m} ม. · GPS ±${Math.round(r.accuracy_m || 0)} ม.`
      : `<b>บันทึกแล้ว แต่อยู่นอกจุด</b>ห่าง ${r.distance_m} ม. (รัศมี ${r.radius_m} ม.) · รอหัวหน้ายืนยัน<br><span class="small">ถ้าอยู่ที่จุดแล้ว ลองออกที่โล่งแล้วกดใหม่</span>`)
      + `<img src="${photo}" alt="รูปตอนเช็กอิน">`;
    renderPeople();
  } catch (err) {
    $('#ciErr').textContent = err.code === 1 ? 'กรุณาอนุญาตให้เว็บใช้ตำแหน่ง (Location) แล้วกดใหม่' : err.code === 2 ? 'หาตำแหน่งไม่ได้ ลองในที่โล่ง' : err.code === 3 ? 'หาตำแหน่งนานเกินไป กดใหม่อีกครั้ง' : err.message;
    renderPeople();
  }
};
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// ---------- เช็กเอาต์ (เลิกงาน) ----------
// เวลาเลิก = กะของจุด หรือเวลาปิดเช็กอินของงาน · ออกก่อนเกิน 10 นาที = ต้องเลือกเหตุผล (เซิร์ฟเวอร์ตรวจซ้ำ)
function endInfo() {
  const hm = data.point.shift_end || data.event.checkin_close; if (!hm || !data.event.window || !data.event.window.date) return { hm };
  const end = Date.parse(`${data.event.window.date}T${hm.padStart(5, '0')}:00+07:00`);
  return { hm, early: Date.now() < end - 10 * 60e3 };
}
const REASONS = ['หัวหน้าสั่งให้เลิก', 'จุดปิดก่อนเวลา', 'ย้ายไปช่วยจุดอื่น', 'ไม่สบาย / ฉุกเฉิน', 'อื่น ๆ'];
let coReason = '';
$('#checkoutBtn').onclick = () => {
  const mine = data.people.find((x) => x.id === me); if (!mine) return;
  const e = endInfo(); coReason = '';
  $('#coTitle').textContent = `เช็กเอาต์ — ${mine.name}`;
  $('#coInfo').textContent = `เช็กอิน ${thTime(mine.checked_at)} น. · เวลาเลิก ${e.hm || '-'} น. · บันทึกเวลาและตำแหน่งตอนกดยืนยัน`;
  $('#coReasonBox').hidden = !e.early; $('#coNote').value = '';
  $('#coReasons').innerHTML = REASONS.map((r) => `<button type="button" data-r="${r}">${r}</button>`).join('');
  $('#coReasons').querySelectorAll('button').forEach((b) => b.onclick = () => { coReason = b.dataset.r; $('#coReasons').querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b)); });
  $('#coPanel').hidden = false; $('#checkoutBtn').hidden = true; $('#ciErr').textContent = '';
  $('#coPanel').scrollIntoView({ behavior: 'smooth', block: 'center' });
};
$('#coCancel').onclick = () => { $('#coPanel').hidden = true; renderPeople(); };
$('#coConfirm').onclick = async () => {
  const early = !$('#coReasonBox').hidden, extra = $('#coNote').value.trim();
  if (early && !coReason) return $('#ciErr').textContent = 'เลือกเหตุผลที่ออกก่อนเวลา';
  const note = early ? [coReason, extra].filter(Boolean).join(' · ') : extra;
  $('#coConfirm').disabled = true; $('#coConfirm').textContent = '⏳ กำลังหาตำแหน่ง…'; $('#ciErr').textContent = '';
  let pos = null;   // GPS ไม่บังคับ (ไม่ได้ก็ยังเช็กเอาต์ได้)
  if (navigator.geolocation) pos = await new Promise((ok) => navigator.geolocation.getCurrentPosition((p) => ok(p.coords), () => ok(null), { enableHighAccuracy: true, timeout: 12000, maximumAge: 30000 }));
  $('#coConfirm').textContent = '⏳ กำลังส่ง…';
  try {
    const r = await api('/api/checkout', 'POST', { assignment_id: me, lat: pos?.latitude, lng: pos?.longitude, accuracy: pos?.accuracy, device, note });
    data = r; $('#coPanel').hidden = true;
    const mins = Math.round((Date.parse(r.at.replace(' ', 'T') + 'Z') - Date.parse(r.checked_at.replace(' ', 'T') + 'Z')) / 60000);
    const el = $('#result'); el.hidden = false; el.className = 'status ok';
    el.innerHTML = `<b>เช็กเอาต์แล้ว ✓</b>${thTime(r.at)} น. · ทำงาน ${Math.floor(mins / 60)} ชม. ${mins % 60} นาที${r.early ? '<br><span class="small">บันทึกเหตุผลออกก่อนเวลาแล้ว</span>' : ''}<br><span class="small">ขอบคุณที่มาช่วยงานครับ 🙏</span>`;
    renderPeople();
  } catch (err) { $('#ciErr').textContent = err.message; }
  $('#coConfirm').disabled = false; $('#coConfirm').textContent = '✓ ยืนยันเช็กเอาต์';
};

// ---------- แจ้งเหตุ ----------
const INC = { injury: '🚑 นักวิ่งบาดเจ็บ/หมดสติ', supply: '💧 ของหมด (น้ำ/แก้ว/น้ำแข็ง)', traffic: '🚗 ปัญหาจราจร/รถเข้าเส้นทาง', equipment: '🔧 อุปกรณ์เสีย/ขาด', lost: '🧒 คนหาย/ของหาย', other: '📣 อื่นๆ' };
let incType = null, incPhotoData = null;
$('#incBtn').onclick = () => {
  if (!incAllowed()) return;
  $('#stepPoint').hidden = true; $('#stepInc').hidden = false; incType = null; incPhotoData = null; $('#incNote').value = ''; $('#incErr').textContent = ''; $('#incPhotoName').textContent = '';
  $('#incPoint').textContent = `${data.point.code ? data.point.code + ' · ' : ''}${data.point.name}`;
  const meP = data.people.find((x) => x.id === me);
  const types = Object.entries(INC).filter(([k]) => !(k === 'supply' && data.supply_lead_only && !(meP && meP.role === 'lead')));   // ของหมด: เฉพาะหัวหน้าจุด
  $('#incTypes').innerHTML = types.map(([k, v]) => `<button type="button" class="person" data-t="${k}"><b>${v}</b></button>`).join('');
  $('#incTypes').querySelectorAll('button').forEach((b) => b.onclick = () => {
    // ของหมด ที่จุดน้ำ → ใช้การ์ด "📦 ของที่จุด" (เข้าคิวรถส่งของโดยตรง) แทนแจ้งเหตุ
    if (b.dataset.t === 'supply' && data.stock) { $('#stepInc').hidden = true; $('#stepPoint').hidden = false; const box = $('#stockBox'); box.scrollIntoView({ behavior: 'smooth', block: 'center' });
      box.style.outline = '3px solid var(--warn)'; setTimeout(() => { box.style.outline = ''; }, 2500); $('#stockErr').style.color = 'var(--warn)'; $('#stockErr').textContent = 'แตะระดับของที่ใกล้หมด แล้วกดยืนยัน — รถส่งของเห็นทันที'; setTimeout(() => { $('#stockErr').textContent = ''; $('#stockErr').style.color = ''; }, 6000); return; }
    incType = b.dataset.t; $('#incTypes').querySelectorAll('button').forEach((x) => x.classList.toggle('me', x === b)); $('#incSend').disabled = false; });
  $('#incSend').disabled = true;
};
$('#incBack').onclick = () => { $('#stepInc').hidden = true; $('#stepPoint').hidden = false; };
$('#incPhoto').onchange = async (e) => { const f = e.target.files[0]; if (!f) return; incPhotoData = await shrink(f); $('#incPhotoName').textContent = '✓ แนบแล้ว'; };
$('#incSend').onclick = async () => {
  if (!incType) return; $('#incSend').disabled = true; $('#incErr').textContent = ''; $('#incSend').textContent = '⏳ กำลังส่ง…';
  let pos = null;
  if (navigator.geolocation) pos = await new Promise((ok) => navigator.geolocation.getCurrentPosition((p) => ok(p.coords), () => ok(null), { enableHighAccuracy: true, timeout: 8000, maximumAge: 30000 }));
  try {
    const mine = data.people.find((x) => x.id === me);
    const ir = await api('/api/checkin/incident', 'POST', { type: incType, note: $('#incNote').value.trim(), lat: pos?.latitude, lng: pos?.longitude, accuracy: pos?.accuracy, assignment_id: me, reporter: mine?.name, photo: incPhotoData });
    $('#stepInc').hidden = true; $('#stepPoint').hidden = false;
    const el = $('#result'); el.hidden = false; el.className = 'status warn'; el.innerHTML = '<b>ส่งแจ้งเหตุแล้ว 🚨</b>ผู้ควบคุมได้รับแจ้ง ถ้าเร่งด่วนโทรหาหัวหน้าทีมด้วย'; if (ir && ir.med_case) el.innerHTML += '<br><b>🚑 ส่งเข้าศูนย์แพทย์แล้ว (เคส #' + ir.med_case + ')</b> ระบบกำลังส่งทีมแพทย์ที่ใกล้ที่สุดมาที่จุดนี้';
  } catch (err) { $('#incErr').textContent = err.message; }
  $('#incSend').disabled = false; $('#incSend').textContent = '🚨 ส่งแจ้งเหตุ';
};
setInterval(async () => { if (token && !document.hidden) { try { data = await api('/api/checkin/status'); renderPeople(); } catch {} } }, 20000);
init().catch((e) => { $('#evName').textContent = 'โหลดไม่สำเร็จ: ' + e.message; });
