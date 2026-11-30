'use strict';
// หน้าอาสาสมัคร (หน้าเดียว): สมัคร / เข้าระบบ / ลืมรหัส / งานที่เปิดรับ / เลือกตำแหน่ง / งานของฉัน+ยกเลิก / สถิติ / โปรไฟล์
const $ = (s) => document.querySelector(s);
const app = $('#app');
const KIND_ICON = { water: '💧', medical: '✚', traffic: '👮', patrol: '🚔', marshal: '🚩', baggage: '🎒', food: '🍌', finish: '🏁', cheer: '📣', other: '●' };
const STATUS = { pending: ['รอผู้จัดอนุมัติ', 'warn'], confirmed: ['ยืนยันแล้ว', 'ok'], checked_in: ['เช็กอินแล้ว', 'ok'], done: ['เสร็จงาน', 'ok'], cancelled: ['ยกเลิกแล้ว', ''], cancelled_late: ['ยกเลิกช้า', 'bad'], organizer_cancelled: ['ผู้จัดยกเลิก', ''], no_show: ['ไม่มา', 'bad'] };
let me = null, LINE = { enabled: false };
const LINE_LOGO = "<svg viewBox='0 0 24 24' width='22' height='22' aria-hidden='true'><path fill='#fff' d='M12 3C6.5 3 2 6.6 2 11.1c0 4 3.6 7.4 8.4 8 .3.1.8.2.9.5.1.3.1.7 0 1l-.1.9c0 .3-.2 1 .9.5s5.9-3.5 8.1-6c1.5-1.6 2.2-3.3 2.2-5C22.4 6.6 17.9 3 12 3z'/></svg>";
const lineBtn = (label, mode) => LINE.enabled ? `<a class="btn line block" href="/api/v/line/start${mode === 'link' ? '?mode=link' : ''}">${LINE_LOGO} ${label}</a>` : '';
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const toast = (m) => { const t = $('#toast'); t.textContent = m; t.classList.add('show'); clearTimeout(toast.h); toast.h = setTimeout(() => t.classList.remove('show'), 2800); };
const api = async (url, method = 'GET', body) => { const r = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined, cache: 'no-store' }); const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || 'ผิดพลาด ' + r.status); return j; };
const thDate = (d, long) => d ? new Date(d + 'T00:00:00').toLocaleDateString('th-TH', long ? { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' } : { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }) : '-';
const thDT = (ms) => new Date(ms).toLocaleString('th-TH', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const val = (id) => $('#' + id).value.trim();
// ย่อรูปในเครื่องก่อนส่ง (ครอปสี่เหลี่ยมจัตุรัสตรงกลาง 640px)
async function shrinkSquare(file) {
  const bmp = await createImageBitmap(file); const s = Math.min(bmp.width, bmp.height), size = Math.min(640, s);
  const cv = document.createElement('canvas'); cv.width = cv.height = size;
  cv.getContext('2d').drawImage(bmp, (bmp.width - s) / 2, (bmp.height - s) / 2, s, s, 0, 0, size, size);
  return cv.toDataURL('image/jpeg', 0.82);
}
// ช่องรูปโปรไฟล์: แตะวงกลมเพื่อเลือก/ถ่ายรูป · คืนค่า () => dataURL ที่เลือก (หรือ null)
function avatarField(current) {
  let data = null;
  const html = `<div class="avf"><label class="avpick" for="avIn"><span class="avimg" id="avImg">${current ? `<img src="${esc(current)}" alt="">` : '📷'}</span><span><b>รูปโปรไฟล์</b><small class="muted">เห็นหน้าชัด ไม่ใส่แว่นดำ/หมวก · ผู้จัดใช้จำหน้าวันงาน<br><u>แตะเพื่อ${current ? 'เปลี่ยนรูป' : 'เลือกหรือถ่ายรูป'}</u></small></span></label><input id="avIn" type="file" accept="image/*" hidden></div>`;
  const bind = () => { $('#avIn').onchange = async (e) => { const f = e.target.files[0]; if (!f) return; try { data = await shrinkSquare(f); $('#avImg').innerHTML = `<img src="${data}" alt="">`; } catch { toast('อ่านรูปไม่ได้ ลองรูปอื่น'); } }; };
  return { html, bind, get: () => data };
}
// ย่อรูปแบบคงสัดส่วน (QR ต้องคมพอสแกน: PNG ถ้าเล็ก ไม่งั้น JPEG คุณภาพสูง)
async function shrinkKeep(file, max) {
  const bmp = await createImageBitmap(file); const k = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const cv = document.createElement('canvas'); cv.width = Math.round(bmp.width * k); cv.height = Math.round(bmp.height * k);
  const g = cv.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, cv.width, cv.height); g.drawImage(bmp, 0, 0, cv.width, cv.height);
  return cv.toDataURL('image/jpeg', 0.92);
}
const mapsUrl = (lat, lng) => `https://www.google.com/maps/search/?api=1&query=${lat},${lng}`;
function meetHtml(e) {
  if (e.meet_lat == null && !e.meet_note && !e.meet_time) return '';
  return `<div class="meet">🚩 <b>จุดรวมตัว</b>${e.meet_time ? ` · ${esc(e.meet_time)} น.` : ''}${e.meet_note ? `<br>${esc(e.meet_note)}` : ''}${e.meet_lat != null ? `<br><a href="${mapsUrl(e.meet_lat, e.meet_lng)}" target="_blank" rel="noopener">เปิดแผนที่นำทาง ↗</a>` : ''}</div>`;
}
const nav = (hash) => { location.hash = hash; };

async function boot() {
  const reset = new URLSearchParams(location.search).get('reset');
  if (reset) return viewReset(reset);
  [me, LINE] = await Promise.all([api('/api/v/me').catch(() => null), api('/api/v/line/config').catch(() => ({ enabled: false }))]);
  if (LINE.enabled && !me) LINE.pending = await api('/api/v/line/pending').catch(() => null);
  route();
}
window.addEventListener('hashchange', route);
function route() {
  let h = location.hash.replace('#', '') || (me ? 'home' : 'login');
  if (me) { let nx = null; try { nx = sessionStorage.getItem('vnext'); sessionStorage.removeItem('vnext'); } catch {} if (nx && nx !== h) { location.hash = nx; return; } }
  $('#who').innerHTML = me ? `${esc(me.user.name)} <a href="#profile">โปรไฟล์</a> <a href="#" id="logout">ออก</a>` : '';
  if (me) $('#logout').onclick = async (e) => { e.preventDefault(); await api('/api/v/logout'); me = null; nav('login'); };
  // สมัครแล้ว (เข้าระบบอยู่) กดเมนู "สมัคร" → ไปหน้างานที่เปิดรับแทน
  if (h === 'register' && me) { location.hash = 'events'; return; }
  // เปิดในแอป LINE แต่ยังไม่มี session: เข้าระบบด้วย LINE อัตโนมัติ (คนที่ผูก LINE แล้วไม่ต้องเห็นหน้าสมัคร/ล็อกอิน)
  if (!me && LINE.enabled && /\bLine\//i.test(navigator.userAgent) && ['register', 'login', 'home', 'checkin', 'profile'].includes(h) && !LINE.pending) {
    let tried = false; try { tried = sessionStorage.getItem('lineAuto') === '1'; sessionStorage.setItem('lineAuto', '1'); } catch {}
    if (!tried) { try { if (h !== 'login') sessionStorage.setItem('vnext', h === 'register' ? 'events' : h); } catch {} location.href = '/api/v/line/start'; return; }
  }
  if (h === 'register') viewRegister();
  else if (h === 'login') viewLogin();
  else if (h === 'forgot') viewForgot();
  else if (h === 'events') viewEvents();
  else if (h.startsWith('event/')) viewEvent(Number(h.split('/')[1]));
  else if (h === 'profile') viewProfile();
  else if (h === 'checkin') viewCheckin();
  else viewHome();
}

// ---------- สมัคร / เข้าระบบ ----------
async function viewRegister() {
  const lp = LINE.enabled ? await api('/api/v/line/pending').catch(() => null) : null;
  if (LINE.enabled && !lp) {   // บังคับสมัครด้วย LINE (2026-11-21): ไม่มีทางสมัครด้วยเลขบัตร + รหัสผ่าน
    app.innerHTML = `<div class="card"><h1>สมัครอาสาสมัคร</h1>${lineBtn('สมัครด้วย LINE')}
      <div class="small muted" style="text-align:center">ไม่ต้องตั้งรหัสผ่าน ครั้งหน้ากดเข้าด้วย LINE ได้เลย · กดแล้วจะเพิ่มเพื่อน LINE ${esc(LINE.oa)} ไว้รับข่าวงานและแจ้งเตือน</div>
      <div class="small">มีบัญชีแล้ว? <a href="#login">เข้าสู่ระบบ</a></div></div>`;
    return;
  }
  const AVF = avatarField(lp && lp.picture);
  app.innerHTML = `<div class="card"><h1>สมัครอาสาสมัคร</h1>${lp ? `<div class="lineid">${lp.picture ? `<img src="${esc(lp.picture)}" alt="">` : ''}<div><b>เชื่อมกับ LINE แล้ว: ${esc(lp.name)}</b><span class="small muted">กรอกข้อมูลที่เหลืออีกนิด ครั้งหน้ากดเข้าระบบด้วย LINE ได้เลย</span></div></div>`
      : `${LINE.enabled ? `${lineBtn('สมัครด้วย LINE (แนะนำ)')}<div class="small muted" style="text-align:center">กดแล้วจะเพิ่มเพื่อน LINE ${esc(LINE.oa)} ไว้รับข่าวงานและแจ้งเตือน</div><div class="or">หรือสมัครด้วยเลขบัตร</div>` : ''}<div class="small muted">สมัครครั้งเดียว ใช้ได้ทุกงาน · เข้าระบบด้วยเลขบัตรประชาชน + รหัสผ่าน</div>`}
    ${AVF.html}
    <label class="f">เลขบัตรประชาชน (13 หลัก) <input id="nid" inputmode="numeric" maxlength="17" placeholder="1 2345 67890 12 3"></label>
    <label class="f">ชื่อ-นามสกุล <input id="name" autocomplete="name"></label>
    <div class="row"><label class="f">เบอร์โทร <input id="phone" inputmode="tel" autocomplete="tel"></label><label class="f">อีเมล ${lp ? '(ไม่บังคับ)' : '(ใช้รีเซ็ตรหัสผ่าน)'} <input id="email" type="email" autocomplete="email"></label></div>
    <div class="row"><label class="f">ปีเกิด (พ.ศ.) <input id="birth" inputmode="numeric" placeholder="2540"></label><label class="f">ไซซ์เสื้อ <select id="shirt"><option value="">-</option>${['XS', 'S', 'M', 'L', 'XL', '2XL', '3XL'].map((s) => `<option>${s}</option>`).join('')}</select></label></div>
    <div class="row"><label class="f">ผู้ติดต่อฉุกเฉิน <input id="ename"></label><label class="f">เบอร์ผู้ติดต่อฉุกเฉิน <input id="ephone" inputmode="tel"></label></div>
    ${lp ? '' : '<label class="f">ตั้งรหัสผ่าน (อย่างน้อย 6 ตัว) <input id="pw" type="password" autocomplete="new-password"></label>'}
    <label class="consent"><input id="consent" type="checkbox"> ยินยอมให้เก็บชื่อ เบอร์โทร อีเมล และเลขบัตรประชาชน (เก็บแบบเข้ารหัส ใช้ยืนยันตัวตนเท่านั้น) เพื่อจัดการงานอาสาสมัคร และแชร์ชื่อ เบอร์โทร ประวัติการทำงาน ให้บริษัทผู้จัดของงานที่คุณสมัคร และทีมอาสาบนแพลตฟอร์ม 3210 เพื่อติดต่อชวนร่วมงาน (ไม่แชร์ข้อมูลบัญชีธนาคาร) ลบบัญชีได้ทุกเมื่อที่หน้าโปรไฟล์</label>
    <button class="btn primary block" id="go">สมัคร</button><div class="err" id="err"></div>
    <div class="small">มีบัญชีแล้ว? <a href="#login">เข้าสู่ระบบ</a></div></div>`;
  if (lp && lp.name && !$('#name').value) $('#name').value = lp.name;
  AVF.bind();
  $('#go').onclick = async () => {
    $('#err').textContent = ''; $('#go').disabled = true;
    try {
      const birthBE = parseInt(val('birth'), 10);
      await api('/api/v/register', 'POST', { nid: val('nid'), name: val('name'), phone: val('phone'), email: val('email'), birth_year: birthBE ? (birthBE > 2300 ? birthBE - 543 : birthBE) : null, shirt_size: val('shirt'), emergency_name: val('ename'), emergency_phone: val('ephone'), password: $('#pw') ? $('#pw').value : '', consent: $('#consent').checked, avatar: AVF.get() || undefined });
      me = await api('/api/v/me'); toast('สมัครเรียบร้อย'); nav('events');
    } catch (e) { $('#err').textContent = e.message; }
    $('#go').disabled = false;
  };
}
function viewLogin(legacy) {
  if (LINE.enabled && !legacy) {
    app.innerHTML = `<div class="card"><h1>เข้าสู่ระบบอาสาสมัคร</h1>${lineBtn('เข้าสู่ระบบ / สมัครด้วย LINE')}
      <div class="small muted" style="text-align:center">ใช้บัญชี LINE ของคุณ ไม่ต้องจำรหัสผ่าน</div></div>
      <div class="card small muted">บัญชีเก่าที่สมัครด้วยเลขบัตรและยังไม่ได้ผูก LINE: <a href="#" id="legacy">เข้าด้วยเลขบัตรครั้งนี้</a> แล้วกด "เชื่อมบัญชี LINE" ในโปรไฟล์</div>`;
    $('#legacy').onclick = (e) => { e.preventDefault(); viewLogin(true); };
    return;
  }
  app.innerHTML = `<div class="card"><h1>เข้าสู่ระบบอาสาสมัคร</h1>${LINE.enabled ? `${lineBtn('เข้าสู่ระบบ / สมัครด้วย LINE')}<div class="or">หรือใช้เลขบัตร (บัญชีเก่า)</div>` : ''}
    <label class="f">เลขบัตรประชาชน <input id="nid" inputmode="numeric" maxlength="17" autocomplete="username"></label>
    <label class="f">รหัสผ่าน <input id="pw" type="password" autocomplete="current-password"></label>
    <button class="btn primary block" id="go">เข้าสู่ระบบ</button><div class="err" id="err"></div>
    <div class="small">ยังไม่มีบัญชี? <a href="#register">สมัครอาสาสมัคร</a> · <a href="#forgot">ลืมรหัสผ่าน</a></div></div>
    <div class="card small muted">เจ้าหน้าที่ประจำจุด (ตำรวจ/ทีมเส้นทาง/แพทย์) ไม่ต้องสมัคร ใช้ลิงก์เช็กอินที่หัวหน้าทีมแจก</div>`;
  const go = async () => { $('#err').textContent = ''; try { await api('/api/v/login', 'POST', { nid: val('nid'), password: $('#pw').value }); me = await api('/api/v/me'); nav('home'); } catch (e) { $('#err').textContent = e.message; } };
  $('#go').onclick = go; $('#pw').onkeydown = (e) => { if (e.key === 'Enter') go(); };
}
function viewForgot() {
  app.innerHTML = `<div class="card"><h1>ลืมรหัสผ่าน</h1><div class="small muted">ใส่อีเมลที่สมัครไว้ ระบบจะส่งลิงก์ตั้งรหัสใหม่</div>
    <label class="f">อีเมล <input id="email" type="email"></label><button class="btn primary block" id="go">ส่งลิงก์</button><div class="err" id="err"></div><div class="small"><a href="#login">กลับ</a></div></div>`;
  $('#go').onclick = async () => { $('#err').textContent = ''; try { const r = await api('/api/v/forgot', 'POST', { email: val('email') }); app.innerHTML = `<div class="card"><h1>ส่งแล้ว</h1><div>${esc(r.message)}</div><a class="btn" href="#login">กลับไปเข้าสู่ระบบ</a></div>`; } catch (e) { $('#err').textContent = e.message; } };
}
function viewReset(token) {
  app.innerHTML = `<div class="card"><h1>ตั้งรหัสผ่านใหม่</h1><label class="f">รหัสผ่านใหม่ <input id="pw" type="password" autocomplete="new-password"></label><button class="btn primary block" id="go">บันทึก</button><div class="err" id="err"></div></div>`;
  $('#go').onclick = async () => { try { await api('/api/v/reset', 'POST', { token, password: $('#pw').value }); history.replaceState(null, '', '/v'); me = await api('/api/v/me'); toast('ตั้งรหัสใหม่แล้ว'); nav('home'); } catch (e) { $('#err').textContent = e.message; } };
}

// ---------- หน้าหลัก: งานของฉัน + สถิติ ----------
function viewHome() {
  if (!me) return viewLogin();
  const { assignments, stats, now } = me;
  const upcoming = assignments.filter((a) => ['pending', 'confirmed', 'checked_in'].includes(a.status) && (!a.date || a.date >= new Date(now + 7 * 3600e3).toISOString().slice(0, 10) || a.status !== 'checked_in'));
  const past = assignments.filter((a) => !upcoming.includes(a));
  app.innerHTML = `<div class="tabs"><a class="btn sm active" href="#home">งานของฉัน</a><a class="btn sm" href="#events">งานที่เปิดรับ</a></div>
    <div class="card"><h2>สถิติการช่วยงาน</h2><div class="stats">
      <div class="stat"><b>${stats.events}</b><span>งานที่มาช่วย</span></div><div class="stat"><b>${stats.on_time}</b><span>มาตรงเวลา</span></div><div class="stat"><b>${stats.late}</b><span>มาสาย</span></div>
      <div class="stat"><b>${stats.cancelled_late}</b><span>ยกเลิกช้า</span></div><div class="stat"><b>${stats.no_show}</b><span>ไม่มา</span></div></div>
      ${Object.keys(stats.kinds).length ? `<div class="small muted">เคยทำ: ${Object.entries(stats.kinds).map(([k, n]) => `${KIND_ICON[k] || ''} ${n}`).join(' · ')}</div>` : ''}</div>
    ${me.user.consent_version !== me.user.consent_current ? `<div class="card meet"><b>อัปเดตความยินยอมข้อมูล</b><div class="small">ให้ทีมอาสาบนแพลตฟอร์ม 3210 เห็นชื่อ เบอร์โทร และประวัติการช่วยงานของคุณ เพื่อโทรหรือทัก LINE ชวนไปช่วยงานวิ่งอื่น ๆ (ไม่แชร์บัญชีธนาคาร) · ไม่ยินยอมก็สมัครงานได้ตามปกติ</div><button class="btn sm primary" id="consentOk" type="button">ยินยอม ให้ทีมอาสาชวนได้</button></div>` : ''}
    <div class="card"><h2>งานที่กำลังจะถึง</h2>${upcoming.map((a) => itemHtml(a, now)).join('') || '<div class="muted small">ยังไม่มี กด "งานที่เปิดรับ" เพื่อสมัคร</div>'}</div>
    ${past.length ? `<div class="card"><h2>ที่ผ่านมา</h2>${past.map((a) => itemHtml(a, now, true)).join('')}</div>` : ''}`;
  app.querySelectorAll('[data-cancel]').forEach((b) => b.onclick = () => cancel(+b.dataset.cancel, b.dataset.late === '1'));
  if ($('#consentOk')) $('#consentOk').onclick = async () => { try { await api('/api/v/consent', 'POST'); me = await api('/api/v/me'); toast('ขอบคุณครับ บันทึกแล้ว'); viewHome(); } catch (e) { toast(e.message); } };
}
// ช่วงวันงาน (เวลาไทย): ตั้งแต่ 00:00 วันก่อนงาน ถึง 23:59 วันงาน (รองรับงาน 2 วัน เช่น 21K วันเสาร์)
const thToday = (now) => new Date(now + 7 * 3600e3).toISOString().slice(0, 10);
const dayBefore = (d) => new Date(Date.parse(d + 'T00:00:00Z') - 864e5).toISOString().slice(0, 10);
// ลงทะเบียนหน้างาน (source walkup): เช็กอินที่หน้า /j/<งาน> ของตัวเอง (GPS เลือกจุด · เช็กอินแทนได้เฉพาะหัวหน้าจุด)
//   ไม่ใช้หน้า /c (หน้าแบบเลือกชื่อในจุด ใครเปิดก็กดชื่อคนอื่นได้) · walkup ไม่จำเป็นต้องมีจุดล่วงหน้า
const isCrew = (a) => a.source === 'walkup';
const onDuty = (a, now) => a.date && (a.point_id || isCrew(a)) && ['confirmed', 'checked_in'].includes(a.status) && thToday(now) >= dayBefore(a.date) && thToday(now) <= a.date;
const ckUrl = (a) => isCrew(a) ? `/j/${a.event_id}` : `/c/${a.event_id}?a=${a.id}`;
function ckHtml(a, now) {
  if ((!a.point_id && !isCrew(a)) || !['confirmed', 'checked_in'].includes(a.status)) return '';
  if (!onDuty(a, now)) return a.status === 'confirmed' ? `<div class="small muted">📍 ปุ่มเช็กอินจะขึ้นตรงนี้ในวันงาน${a.shift_start ? ` · รายงานตัว ${esc(a.shift_start)} น.` : ''}${a.point_code ? ` ที่จุด ${esc(a.point_code)}` : ''}</div>` : '';
  return a.status === 'checked_in'
    ? `<a class="btn primary block" href="${ckUrl(a)}">🏁 เช็กเอาต์ (เลิกงาน)</a>`
    : `<a class="btn primary block" href="${ckUrl(a)}">📍 เช็กอินตอนนี้${a.point_code ? ` (จุด ${esc(a.point_code)})` : ''}</a>`;
}
// เมนู LINE "เช็กอิน/เช็กเอาต์": มีงานวันนี้ 1 งาน → เข้าหน้าเช็กอินเลย
function viewCheckin() {
  if (!me) { try { sessionStorage.setItem('vnext', 'checkin'); } catch {} return viewLogin(); }
  const list = me.assignments.filter((a) => onDuty(a, me.now));
  if (list.length === 1) { location.href = ckUrl(list[0]); return; }
  app.innerHTML = `<div class="card"><h1>เช็กอิน / เช็กเอาต์</h1>${list.length ? `<div class="small muted">วันนี้คุณมี ${list.length} งาน เลือกงานที่จะเช็กอิน</div>${list.map((a) => `<div class="item"><b>${esc(a.event_name)}</b><div>${KIND_ICON[a.kind] || ''} ${esc(a.point_code ? a.point_code + ' · ' : '')}${esc(a.point_name || '')}</div>${ckHtml(a, me.now)}</div>`).join('')}`
    : `<div class="muted">วันนี้ไม่มีงานที่ต้องเช็กอิน ปุ่มเช็กอินจะขึ้นในวันงานเมื่อผู้จัดยืนยันตำแหน่งแล้ว</div><a class="btn block" href="#home">ดูงานของฉัน</a>`}</div>`;
}
function itemHtml(a, now, past) {
  const [label, cls] = STATUS[a.status] || [a.status, ''];
  const canCancel = !past && ['pending', 'confirmed'].includes(a.status);
  const late = a.deadline != null && now > a.deadline && a.status === 'confirmed';
  return `<div class="item"><div class="head"><div><b>${esc(a.event_name)}</b><br><span class="small muted">${thDate(a.date)}${a.venue ? ' · ' + esc(a.venue) : ''}</span></div><span class="pill ${cls}">${label}</span></div>
    ${a.point_id ? `<div>${KIND_ICON[a.kind] || ''} <b>${esc(a.point_code ? a.point_code + ' · ' : '')}${esc(a.point_name)}</b>${a.shift_start ? ` <span class="small muted">· รายงานตัว ${a.shift_start} น.</span>` : ''}</div>` : a.prefs?.length ? `<div class="small muted">ตำแหน่งที่ขอ: ${a.prefs.map((p) => esc(p.code ? p.code + ' ' : '') + esc(p.name)).join(' › ')}</div>` : ''}
    ${!past ? meetHtml(a) : ''}
    ${a.pay_amount != null ? `<div class="small">💰 ค่าตอบแทน ${Number(a.pay_amount).toLocaleString('th-TH')} บาท · ${a.paid_at ? `<span class="pill ok">${a.pay_method === 'cash' ? 'รับเงินสดแล้ว' : 'โอนแล้ว'} ${thDate(a.paid_at.slice(0, 10))}</span>${a.has_slip ? ` <a href="/api/v/assignments/${a.id}/slip" target="_blank">ดูสลิป</a>` : ''}` : '<span class="pill warn">รอโอน</span>'}</div>` : ''}
    ${!past ? ckHtml(a, now) : ''}
    ${canCancel ? `<div class="acts">
      <button class="btn sm danger" data-cancel="${a.id}" data-late="${late ? 1 : 0}" type="button">ยกเลิก</button>
      <span class="small muted" style="align-self:center">${a.deadline != null ? (late ? 'เลยเส้นตายแล้ว ยกเลิกจะบันทึกเป็น "ยกเลิกช้า"' : 'ยกเลิกได้ถึง ' + thDT(a.deadline)) : ''}</span></div>` : ''}</div>`;
}
async function cancel(id, late) {
  const reason = window.prompt(late ? 'เลยเส้นตายยกเลิกแล้ว ระบบจะบันทึกเป็น "ยกเลิกช้า" ในสถิติ\nเหตุผล (ถ้ามี):' : 'เหตุผลที่ยกเลิก (ถ้ามี):');
  if (reason === null) return;
  try { await api(`/api/v/assignments/${id}/cancel`, 'POST', { reason }); me = await api('/api/v/me'); toast('ยกเลิกแล้ว'); viewHome(); } catch (e) { toast(e.message); }
}

// ---------- งานที่เปิดรับ ----------
async function viewEvents() {
  const evs = await api('/api/v/events');
  app.innerHTML = `<div class="tabs"><a class="btn sm" href="#home">งานของฉัน</a><a class="btn sm active" href="#events">งานที่เปิดรับ</a></div>
    ${evs.map((e) => `<a class="item" href="${e.crew ? e.url : '#event/' + e.id}" style="text-decoration:none;color:inherit"><div class="head"><div><b>${esc(e.name)}</b><br><span class="small muted">${thDate(e.date)}${e.venue ? ' · ' + esc(e.venue) : ''}</span></div><span class="pill info">${e.crew ? 'ลงทะเบียนสตาฟ →' : `${e.n_positions} ตำแหน่ง · รับ ${e.need} คน`}</span></div>${e.volunteer_pay ? `<div class="small">💰 ${esc(e.volunteer_pay)}</div>` : ''}</a>`).join('') || '<div class="card muted">ยังไม่มีงานที่เปิดรับอาสาสมัครตอนนี้</div>'}`;
}
async function viewEvent(id) {
  const d = await api('/api/v/events/' + id);
  const picked = (d.mine && ['pending', 'confirmed', 'checked_in', 'done'].includes(d.mine.status)) ? d.mine : null;
  let prefs = [];
  app.innerHTML = `<div class="card"><h1>${esc(d.event.name)}</h1><div class="muted">${thDate(d.event.date, true)}${d.event.venue ? ' · ' + esc(d.event.venue) : ''}</div>
    ${d.event.volunteer_note ? `<div>${esc(d.event.volunteer_note)}</div>` : ''}${meetHtml(d.event)}${d.event.volunteer_pay ? `<div>💰 ${esc(d.event.volunteer_pay)}</div>` : ''}
    <div class="small muted">ยกเลิกได้ถึง ${d.event.cancel_hours} ชม. ก่อนเวลารายงานตัว · ${d.event.auto_approve ? 'ยืนยันทันทีถ้าตำแหน่งว่าง (ครั้งแรกกับผู้จัดรายนี้ รอผู้จัดอนุมัติก่อน)' : 'รอผู้จัดอนุมัติ'}</div></div>
    ${picked ? `<div class="card"><h2>คุณสมัครงานนี้แล้ว</h2><div><span class="pill ${STATUS[picked.status][1]}">${STATUS[picked.status][0]}</span> ${picked.point_id ? esc(d.positions.find((p) => p.id === picked.point_id)?.name || '') : ''}</div><a class="btn" href="#home">ดูงานของฉัน</a></div>`
    : `<div class="card"><h2>เลือกตำแหน่งที่อยากทำ</h2><div class="small muted">แตะเพื่อเรียงลำดับที่อยากได้ 1 → 3 (แตะซ้ำเพื่อเอาออก)</div>
      <div id="pos">${d.positions.map((p) => `<div class="pos ${p.taken >= p.need_count ? 'full' : ''}" data-id="${p.id}"><div class="rank">${KIND_ICON[p.kind] || '●'}</div><div><b>${esc(p.code ? p.code + ' · ' : '')}${esc(p.name)}</b><small>${p.shift_start ? `${p.shift_start}–${p.shift_end || ''} น. · ` : ''}${p.km_mark != null ? `กม. ${p.km_mark} · ` : ''}รับ ${p.need_count} คน${p.note ? ' · ' + esc(p.note) : ''}</small></div><span class="pill ${p.taken >= p.need_count ? 'bad' : 'ok'}">${p.taken >= p.need_count ? 'เต็ม' : `ว่าง ${p.need_count - p.taken}`}</span></div>`).join('') || '<div class="muted">ยังไม่เปิดตำแหน่ง</div>'}</div>
      ${me ? `<button class="btn primary block" id="apply" type="button" disabled>สมัครตำแหน่งที่เลือก</button>` : `<a class="btn primary block" href="#login">เข้าสู่ระบบเพื่อสมัคร</a> <div class="small muted" style="text-align:center">ยังไม่มีบัญชี? <a href="#register">สมัครอาสาสมัคร</a></div>`}
      <div class="err" id="err"></div></div>`}`;
  if (picked) return;
  const render = () => { app.querySelectorAll('.pos').forEach((el) => { const i = prefs.indexOf(+el.dataset.id); const r = el.querySelector('.rank'); r.className = 'rank' + (i >= 0 ? ' r' + (i + 1) : ''); r.textContent = i >= 0 ? i + 1 : (KIND_ICON[d.positions.find((p) => p.id === +el.dataset.id).kind] || '●'); }); if ($('#apply')) $('#apply').disabled = !prefs.length; };
  app.querySelectorAll('.pos').forEach((el) => el.onclick = () => { const id = +el.dataset.id; const i = prefs.indexOf(id); if (i >= 0) prefs.splice(i, 1); else if (prefs.length < 3) prefs.push(id); else toast('เลือกได้สูงสุด 3 ตำแหน่ง'); render(); });
  if ($('#apply')) $('#apply').onclick = async () => { $('#err').textContent = ''; try { const r = await api(`/api/v/events/${id}/apply`, 'POST', { prefs }); me = await api('/api/v/me'); toast(r.status === 'confirmed' ? `ยืนยันแล้ว: ${r.point.code || ''} ${r.point.name}` : (r.first_time ? 'ส่งคำขอแล้ว ครั้งแรกกับผู้จัดรายนี้ รอผู้จัดอนุมัติ (ครั้งต่อไปเร็วขึ้น)' : 'ส่งคำขอแล้ว รอผู้จัดอนุมัติ')); nav('home'); } catch (e) { $('#err').textContent = e.message; } };
}

// ---------- โปรไฟล์ ----------
// โปรไฟล์: หน้าดูอย่างเดียว · กด "แก้ไขโปรไฟล์" ถึงจะแก้ได้
function viewProfile() {
  if (!me) return viewLogin();
  const u = me.user;
  const v = (x) => x ? esc(x) : '<span class="muted">ยังไม่ได้กรอก</span>';
  const age = u.birth_year ? `${new Date().getFullYear() - u.birth_year} ปี (เกิด พ.ศ. ${u.birth_year + 543})` : '';
  const acc = u.bank_account ? '•••• ' + esc(String(u.bank_account).replace(/\D/g, '').slice(-4)) : '';
  app.innerHTML = `<div class="card"><div class="pvhead"><span class="avimg">${u.avatar_url ? `<img src="${esc(u.avatar_url)}" alt="">` : '🙋'}</span><div><h1>${esc(u.name)}</h1><div class="small muted">เลขบัตร ****${esc(u.nid_last4)}</div></div></div>
    ${!u.has_avatar ? `<div class="meet">📷 ${u.avatar_url ? 'ตอนนี้ใช้รูปจาก LINE · อัปโหลดรูปหน้าชัดๆ จะดีกว่า' : 'ยังไม่มีรูปโปรไฟล์ · ผู้จัดใช้รูปจำหน้าวันงาน'} กด "แก้ไขโปรไฟล์"</div>` : ''}
    <dl class="pv"><dt>เบอร์โทร</dt><dd>${v(u.phone)}</dd><dt>อีเมล</dt><dd>${v(u.email)}</dd><dt>อายุ</dt><dd>${v(age)}</dd><dt>ไซซ์เสื้อ</dt><dd>${v(u.shirt_size)}</dd>
      <dt>ผู้ติดต่อฉุกเฉิน</dt><dd>${u.emergency_name || u.emergency_phone ? esc([u.emergency_name, u.emergency_phone].filter(Boolean).join(' · ')) : v('')}</dd>
      <dt>บัญชีรับค่าตอบแทน</dt><dd>${u.bank_name || acc ? esc(u.bank_name || '') + ' ' + acc + (u.bank_holder ? ' · ' + esc(u.bank_holder) : '') : v('')}</dd>
      <dt>QR รับเงิน</dt><dd>${u.bank_qr_url ? `<a href="${esc(u.bank_qr_url)}" target="_blank" rel="noopener"><img class="qrthumb" src="${esc(u.bank_qr_url)}" alt="QR รับเงิน"></a>` : v('')}</dd></dl>
    <button class="btn primary block" id="edit" type="button">✏️ แก้ไขโปรไฟล์</button>
    ${LINE.enabled ? `<h2 style="margin-top:14px">LINE</h2>${u.line_linked ? `<div class="lineid">${u.line_picture ? `<img src="${esc(u.line_picture)}" alt="">` : ''}<div><b>เชื่อม LINE แล้ว${u.line_name ? ': ' + esc(u.line_name) : ''}</b><span class="small muted">${u.line_friend === false ? 'ยังไม่ได้เพิ่มเพื่อน LINE ' + esc(LINE.oa) : 'เข้าระบบด้วย LINE ได้'}</span></div></div>${u.line_friend === false ? `<a class="btn line block" href="${esc(LINE.add_url)}" target="_blank" rel="noopener">${LINE_LOGO} เพิ่มเพื่อน LINE ${esc(LINE.oa)}</a>` : ''}`
      : `<div class="small muted">เชื่อมแล้วครั้งหน้ากดเข้าระบบด้วย LINE ได้เลย และได้รับข่าวงานทาง LINE ${esc(LINE.oa)}</div>${lineBtn('เชื่อมบัญชี LINE', 'link')}`}` : ''}
    <a href="#home" class="small">กลับ</a></div>`;
  $('#edit').onclick = viewProfileEdit;
}
function viewProfileEdit() {
  if (!me) return viewLogin();
  const u = me.user; const AVF = avatarField(u.avatar_url);
  app.innerHTML = `<div class="card"><h1>แก้ไขโปรไฟล์</h1><div class="small muted">เลขบัตร ****${esc(u.nid_last4)} (แก้ไม่ได้)</div>
    ${AVF.html}${!u.has_avatar && u.avatar_url ? '<div class="small muted">ตอนนี้ใช้รูปจาก LINE · อัปโหลดรูปหน้าชัดๆ จะดีกว่า</div>' : ''}
    <label class="f">ชื่อ-นามสกุล <input id="name" value="${esc(u.name)}"></label>
    <div class="row"><label class="f">เบอร์โทร <input id="phone" value="${esc(u.phone || '')}"></label><label class="f">อีเมล <input id="email" type="email" value="${esc(u.email || '')}"></label></div>
    <div class="row"><label class="f">ปีเกิด (พ.ศ.) <input id="birth" value="${u.birth_year ? u.birth_year + 543 : ''}"></label><label class="f">ไซซ์เสื้อ <select id="shirt"><option value="">-</option>${['XS', 'S', 'M', 'L', 'XL', '2XL', '3XL'].map((s) => `<option ${u.shirt_size === s ? 'selected' : ''}>${s}</option>`).join('')}</select></label></div>
    <div class="row"><label class="f">ผู้ติดต่อฉุกเฉิน <input id="ename" value="${esc(u.emergency_name || '')}"></label><label class="f">เบอร์ผู้ติดต่อฉุกเฉิน <input id="ephone" value="${esc(u.emergency_phone || '')}"></label></div>
    <h2 style="margin-top:14px">บัญชีรับค่าตอบแทน</h2><div class="small muted">ใช้โอนค่าตอบแทนหลังงาน เห็นเฉพาะผู้จัด</div>
    <div class="row"><label class="f">ธนาคาร <select id="bank"><option value="">-</option>${['พร้อมเพย์', 'กสิกรไทย', 'ไทยพาณิชย์', 'กรุงเทพ', 'กรุงไทย', 'กรุงศรี', 'ทหารไทยธนชาต', 'ออมสิน', 'ธ.ก.ส.', 'ยูโอบี', 'ซีไอเอ็มบี', 'แลนด์แอนด์เฮ้าส์', 'เกียรตินาคิน', 'ทิสโก้', 'อื่นๆ'].map((s) => `<option ${u.bank_name === s ? 'selected' : ''}>${s}</option>`).join('')}</select></label><label class="f">เลขบัญชี / พร้อมเพย์ <input id="bankacc" inputmode="numeric" value="${esc(u.bank_account || '')}"></label></div>
    <label class="f">ชื่อบัญชี (ถ้าไม่ใช่ชื่อตัวเอง) <input id="bankholder" value="${esc(u.bank_holder || '')}" placeholder="${esc(u.name)}"></label>
    <div class="f">QR รับเงิน (พร้อมเพย์ / แอปธนาคาร) <span class="small muted">แคปหน้าจอ QR รับเงินจากแอปธนาคาร ผู้จัดสแกนจ่ายได้เลย</span>
      <div class="qrrow"><span id="qrPrev">${u.bank_qr_url ? `<img class="qrthumb" src="${esc(u.bank_qr_url)}" alt="">` : '<span class="muted small">ยังไม่ได้แนบ</span>'}</span>
        <label class="btn sm" for="qrIn">${u.bank_qr_url ? 'เปลี่ยนรูป QR' : '📎 แนบรูป QR'}</label>${u.bank_qr_url ? '<button class="btn sm" id="qrDel" type="button">ลบ</button>' : ''}<input id="qrIn" type="file" accept="image/*" hidden></div></div>
    <label class="f">รหัสผ่านใหม่ (เว้นว่างถ้าไม่เปลี่ยน) <input id="pw" type="password" autocomplete="new-password"></label>
    <button class="btn primary block" id="save" type="button">บันทึก</button><button class="btn block" id="cancel" type="button">ยกเลิก</button><div class="err" id="err"></div></div>`;
  $('#cancel').onclick = viewProfile;
  let qrData = null, qrDel = false;
  $('#qrIn').onchange = async (e) => { const f = e.target.files[0]; if (!f) return; try { qrData = await shrinkKeep(f, 1200); qrDel = false; $('#qrPrev').innerHTML = `<img class="qrthumb" src="${qrData}" alt="">`; } catch { toast('อ่านรูปไม่ได้ ลองรูปอื่น'); } };
  if ($('#qrDel')) $('#qrDel').onclick = () => { qrDel = true; qrData = null; $('#qrPrev').innerHTML = '<span class="muted small">จะลบเมื่อกดบันทึก</span>'; };
  AVF.bind();
  $('#save').onclick = async () => { $('#err').textContent = ''; try { const birthBE = parseInt(val('birth'), 10); await api('/api/v/me', 'PUT', { name: val('name'), phone: val('phone'), email: val('email'), birth_year: birthBE ? (birthBE > 2300 ? birthBE - 543 : birthBE) : null, shirt_size: val('shirt'), emergency_name: val('ename'), emergency_phone: val('ephone'), bank_name: val('bank'), bank_account: val('bankacc'), bank_holder: val('bankholder'), password: $('#pw').value || undefined, avatar: AVF.get() || undefined, bank_qr: qrData || undefined, bank_qr_remove: qrDel || undefined }); me = await api('/api/v/me'); toast('บันทึกแล้ว'); viewProfile(); window.scrollTo(0, 0); } catch (e) { $('#err').textContent = e.message; } };
}

boot().catch((e) => { app.innerHTML = `<div class="card">โหลดไม่สำเร็จ: ${esc(e.message)}</div>`; });
