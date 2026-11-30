'use strict';
// กล่อง "ต้องเติมของ" (สต็อกหน้าจุดที่คนประจำจุดแจ้งว่าใกล้หมด/หมด) — ใช้ร่วมกันในหน้าผู้ควบคุมและหน้าส่งของ
// StockPanel.mount(boxEl, { eventId, byInput?, onFly?(lng,lat) }) → .load() เรียกซ้ำได้ (หน้าเรียกตามรอบรีเฟรชของตัวเอง)
window.StockPanel = (function () {
  const LV = { ok: '🟢', low: '🟡', out: '🔴' };
  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const thTime = (iso) => iso ? new Date(String(iso).replace(' ', 'T') + 'Z').toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' }) : '';
  const ago = (iso) => { const m = Math.round((Date.now() - new Date(String(iso).replace(' ', 'T') + 'Z')) / 60000); return m < 1 ? 'เมื่อกี้' : m < 60 ? `${m} นาทีก่อน` : `${Math.floor(m / 60)} ชม. ${m % 60} นาทีก่อน`; };
  const post = async (url, body) => { const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || r.status); return j; };
  function beep() { try { const ac = new (window.AudioContext || window.webkitAudioContext)(); const o = ac.createOscillator(), g = ac.createGain(); o.connect(g); g.connect(ac.destination); o.frequency.value = 520; g.gain.value = .15; o.start(); o.frequency.setValueAtTime(780, ac.currentTime + .12); o.stop(ac.currentTime + .3); } catch {} }
  function mount(box, opt) {
    let D = null, seen = null;
    async function load() {
      const r = await fetch(`/api/events/${opt.eventId}/stock`, { cache: 'no-store' }); if (!r.ok) { box.hidden = true; return null; }
      D = await r.json(); render();
      const keys = new Set(D.alerts.map((a) => `${a.point_id}:${a.item}:${a.at}`));
      if (seen && [...keys].some((k) => !seen.has(k))) beep();
      seen = keys; return D;
    }
    function render() {
      if (!D.points.length) { box.hidden = true; return; }
      box.hidden = false;
      const out = D.alerts.filter((a) => a.level === 'out').length, low = D.alerts.length - out;
      box.innerHTML = `<div class="stk-h"><b>📦 ต้องเติมของ</b><span class="small">${D.alerts.length ? `${out ? `<span class="stk-n out">🔴 หมด ${out}</span>` : ''}${low ? `<span class="stk-n low">🟡 ใกล้หมด ${low}</span>` : ''}` : '<span class="muted">ทุกจุดยังพอ</span>'}</span></div>
        <div class="stk-list">${D.alerts.map((a) => `<div class="stk ${a.level}${a.ack_at ? ' ack' : ''}" data-p="${a.point_id}" data-i="${a.item}">
          <div class="stk-t"><b>${LV[a.level]} ${esc(D.items[a.item])} ${esc(D.levels[a.level])}</b><span class="small muted">${ago(a.at)}</span></div>
          <div class="small">${esc(a.code ? a.code + ' · ' : '')}${esc(a.name)}${a.by ? ` · แจ้งโดย ${esc(a.by)}` : ''}</div>
          ${a.ack_at ? `<div class="small stk-ack">🚚 รับงานแล้ว ${thTime(a.ack_at)}${a.ack_by ? ' · ' + esc(a.ack_by) : ''}</div>` : ''}
          <div class="stk-a">${a.ack_at ? '' : '<button class="btn sm primary" data-act="ack" type="button">รับงาน</button>'}<button class="btn sm" data-act="refill" type="button">✓ เติมแล้ว</button>
            ${a.lat != null ? (opt.onFly ? '<button class="btn sm" data-act="fly" type="button">🗺 ดูจุด</button>' : `<a class="btn sm" href="https://www.google.com/maps/dir/?api=1&destination=${a.lat},${a.lng}" target="_blank" rel="noopener">🧭 นำทาง</a>`) : ''}</div></div>`).join('')}</div>`;
      box.querySelectorAll('.stk button').forEach((b) => b.onclick = async () => {
        const el = b.closest('.stk'), pid = +el.dataset.p, item = el.dataset.i;
        if (b.dataset.act === 'fly') { const a = D.alerts.find((x) => x.point_id === pid && x.item === item); return opt.onFly(a.lng, a.lat); }
        b.disabled = true;
        try { await post(`/api/events/${opt.eventId}/stock/${pid}/${b.dataset.act}`, { item, by: opt.byInput ? opt.byInput.value.trim() : '' }); await load(); }
        catch (e) { b.disabled = false; (opt.toast || alert)(e.message); }
      });
    }
    return { load };
  }
  return { mount };
})();
