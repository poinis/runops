// EMS Run — ตัวช่วยร่วมทุกหน้า
window.EM = (() => {
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const SEVERITY = { 1: 'ฉุกเฉิน', 2: 'เร่งด่วน', 3: 'ทั่วไป' };
  const STATUS = { new: 'รอมอบหมาย', assigned: 'รอทีมรับ', accepted: 'ทีมกำลังไป', onscene: 'ถึงตัวแล้ว', transport: 'กำลังส่ง รพ.', closed: 'ปิดเคส' };
  const TEAM_STATUS = { available: 'ว่าง', dispatched: 'กำลังไป', onscene: 'อยู่หน้างาน', transport: 'ส่ง รพ.', offduty: 'พัก' };
  const TEAM_KIND = { foot: 'เดินเท้า', moto: 'มอเตอร์ไซค์', ambulance: 'รถพยาบาล', bike: 'จักรยาน' };
  const OUTCOME = { treated: 'รักษาหน้างาน', transport: 'ส่งโรงพยาบาล', refused: 'ปฏิเสธการรักษา', not_found: 'หาตัวไม่พบ', false_alarm: 'แจ้งผิด/ไม่มีเหตุ', auto_closed: 'ปิดอัตโนมัติ (ค้างเกินเวลา)' };
  const SYMPTOMS = [['หมดสติ', 1], ['เจ็บหน้าอก', 1], ['หายใจลำบาก', 1], ['ชัก', 1], ['ล้ม ไม่ขยับ', 1], ['เลือดออกมาก', 1], ['ฮีทสโตรก/ตัวร้อนจัด', 1],
    ['วิงเวียน/หน้ามืด', 2], ['คลื่นไส้อาเจียน', 2], ['ตะคริว', 2], ['ข้อเท้าพลิก', 2], ['เดินไม่ไหว', 2], ['ปวดท้องรุนแรง', 2], ['หนาวสั่น', 2],
    ['แผลถลอก', 3], ['เสียดสี/รองเท้ากัด', 3], ['ขอยา/ขอน้ำ', 3], ['ขอรถรับกลับ', 3], ['อื่นๆ', 3]];
  const parseIso = (s) => s ? Date.parse(String(s).replace(' ', 'T') + (String(s).endsWith('Z') ? '' : 'Z')) : null;
  const thai = (s, withDate = false) => { const t = parseIso(s); if (!t) return ''; const d = new Date(t); const hm = d.toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Bangkok' }); return withDate ? d.toLocaleDateString('th-TH', { day: 'numeric', month: 'short', timeZone: 'Asia/Bangkok' }) + ' ' + hm : hm; };
  const fmtSecs = (s) => { if (s == null) return '–'; s = Math.max(0, Math.round(s)); const m = Math.floor(s / 60), r = s % 60; return m >= 60 ? `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}:${String(r).padStart(2, '0')}` : `${m}:${String(r).padStart(2, '0')}`; };
  const elapsedSince = (s) => { const t = parseIso(s); return t ? (Date.now() - t) / 1000 : null; };
  const dist = (m) => m == null ? '' : m >= 1000 ? (m / 1000).toFixed(1) + ' กม.' : Math.round(m) + ' ม.';
  const deviceId = () => { try { let id = localStorage.getItem('em_device'); if (!id) { id = Math.random().toString(36).slice(2) + Date.now().toString(36); localStorage.setItem('em_device', id); } return id; } catch { return ''; } };
  async function api(url, opts = {}) {
    const headers = { 'Content-Type': 'application/json', ...(opts.headers || {}) };
    const token = opts.token || (window.EM_TOKEN || null); if (token) headers['x-token'] = token;
    const r = await fetch(url, { method: opts.method || (opts.body ? 'POST' : 'GET'), headers, body: opts.body ? JSON.stringify(opts.body) : undefined, credentials: 'same-origin' });
    let j = null; try { j = await r.json(); } catch {}
    if (!r.ok) throw new Error((j && j.error) || `HTTP ${r.status}`);
    return j;
  }
  let toastT; function toast(msg, err) { let el = $('.toast'); if (!el) { el = document.createElement('div'); el.className = 'toast'; document.body.appendChild(el); } el.textContent = msg; el.classList.toggle('err', !!err); el.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => { el.hidden = true; }, err ? 5000 : 2600); }
  // เสียงเตือนจาก WebAudio (ไม่ต้องมีไฟล์) — ต้องเรียกหลังผู้ใช้แตะหน้าจอแล้ว
  let ctx; function beep(kind = 'alert') {
    try { ctx = ctx || new (window.AudioContext || window.webkitAudioContext)(); if (ctx.state === 'suspended') ctx.resume(); const t = ctx.currentTime;
      const notes = kind === 'alert' ? [[880, 0, .18], [660, .22, .18], [880, .44, .18], [660, .66, .18]] : kind === 'ok' ? [[660, 0, .12], [990, .14, .18]] : [[520, 0, .25]];
      for (const [f, dt, dur] of notes) { const o = ctx.createOscillator(), g = ctx.createGain(); o.type = 'square'; o.frequency.value = f; g.gain.setValueAtTime(.0001, t + dt); g.gain.exponentialRampToValueAtTime(.25, t + dt + .01); g.gain.exponentialRampToValueAtTime(.0001, t + dt + dur); o.connect(g).connect(ctx.destination); o.start(t + dt); o.stop(t + dt + dur + .02); }
    } catch {}
  }
  const html = (strings, ...vals) => strings.reduce((a, s, i) => a + s + (i < vals.length ? (vals[i] instanceof Raw ? vals[i].s : esc(vals[i])) : ''), '');
  class Raw { constructor(s) { this.s = s; } }
  const raw = (s) => new Raw(s);
  const sevTag = (s) => raw(`<span class="tag sev${s}">${SEVERITY[s] || ''}</span>`);
  const stTag = (s) => raw(`<span class="tag st-${s}">${STATUS[s] || s}</span>`);
  const gmaps = (lat, lng) => `https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}&travelmode=driving`;
  function geolocate(opts = {}) {
    return new Promise((resolve) => {
      if (!navigator.geolocation) return resolve(null);
      navigator.geolocation.getCurrentPosition((p) => resolve({ lat: p.coords.latitude, lng: p.coords.longitude, accuracy_m: p.coords.accuracy }), () => resolve(null), { enableHighAccuracy: true, timeout: opts.timeout || 8000, maximumAge: 15000 });
    });
  }
  // ธีมแผนที่+หน้าจอ: 'night' (ค่าเริ่ม) หรือ 'day' จำไว้ใน localStorage em_theme
  const MAP_STYLE = { night: 'https://tiles.openfreemap.org/styles/dark', day: 'https://tiles.openfreemap.org/styles/positron' };
  const theme = () => { try { return localStorage.getItem('em_theme') === 'day' ? 'day' : 'night'; } catch { return 'night'; } };
  const setTheme = (t) => { try { localStorage.setItem('em_theme', t); } catch {} document.documentElement.setAttribute('data-theme', t === 'day' ? 'day' : 'night'); };
  // อัปเดต class ของหมุดโดยเก็บ class maplibregl-* ไว้ (ถ้าลบ หมุดจะหลุดตำแหน่งตอนซูม)
  const setMk = (marker, cls) => { const el = marker.getElement(); const keep = [...el.classList].filter((c) => c.startsWith('maplibregl-')); el.className = [cls, ...keep].join(' '); };
  // ข้อความบนหมุดเคส: เลขบิบเต็ม หรือ ! ถ้าไม่ทราบ
  const pinLabel = (bib) => bib ? String(bib) : '!';
  return { $, $$, esc, html, raw, MAP_STYLE, theme, setTheme, setMk, pinLabel, SEVERITY, STATUS, TEAM_STATUS, TEAM_KIND, OUTCOME, SYMPTOMS, thai, fmtSecs, elapsedSince, dist, deviceId, api, toast, beep, sevTag, stTag, gmaps, geolocate, parseIso };
})();
