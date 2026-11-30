'use strict';
// หน้าทีมส่งของวันงาน: รายการของต่อจุด (จากสูตรคำนวณหรือเพิ่มเอง) แตะเพื่อติ๊กว่าส่งถึงแล้ว
const $ = (s) => document.querySelector(s);
const eventId = Number(location.pathname.match(/^\/e\/(\d+)/)[1]);
const KIND_ICON = { water: '💧', medical: '✚', traffic: '👮', patrol: '🚔', marshal: '🚩', baggage: '🎒', food: '🍌', finish: '🏁', cheer: '📣', other: '●' };
let D = null, filter = '', open = new Set(), ADMIN = false;
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const toast = (m) => { const t = $('#toast'); t.textContent = m; t.classList.add('show'); clearTimeout(toast.h); toast.h = setTimeout(() => t.classList.remove('show'), 2200); };
const api = async (url, method = 'GET', body) => { const r = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined, cache: 'no-store' }); const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || r.status); return j; };
const thTime = (iso) => iso ? new Date(iso.replace(' ', 'T') + 'Z').toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' }) : '';
const fmt = (n) => n == null ? '' : Number(n).toLocaleString('th-TH');
const itemName = (k) => D.items[k] ? D.items[k] : [k.replace(/^other:/, ''), ''];

try { $('#by').value = localStorage.getItem('ro_supply_by') || ''; } catch {}
$('#by').onchange = () => { try { localStorage.setItem('ro_supply_by', $('#by').value.trim()); } catch {} };

async function load() {
  if (!load.me) { load.me = await api('/api/me'); ADMIN = !!load.me.admin; }
  D = await api(`/api/events/${eventId}/deliveries`);
  $('#title').textContent = '🚚 ส่งของถึงจุด · ' + D.event.name; document.title = 'RunOps · ส่งของ · ' + D.event.name;
  for (const [id, path] of [['navMap', ''], ['navTeam', '/team'], ['navCtl', '/control'], ['navPlan', '/plan'], ['navPrint', '/print'], ['navPres', '/present'], ['toPlan', '/plan']]) $('#' + id).href = `/e/${eventId}${path}`;
  if (load.me.viewer) { const v = load.me.viewer; document.querySelector('nav a[href="/"]').hidden = true; $('#navMap').hidden = $('#navTeam').hidden = $('#navPrint').hidden = true; $('#navCtl').hidden = !v.pages.includes('control'); $('#navPlan').hidden = !v.pages.includes('plan'); $('#navPres').hidden = !v.pages.includes('present'); }
  $('#sub').textContent = (load.me.viewer ? `ลิงก์ทีมส่งของ (${load.me.viewer.label}) · ` : '') + (D.event.status === 'draft' ? 'โหมดทดสอบ' : '');
  if (!window.STK) window.STK = StockPanel.mount($('#stkbox'), { eventId, byInput: $('#by'), toast });
  STK.load().catch(() => {});
  render(); $('#lastSync').textContent = 'อัปเดต ' + new Date().toLocaleTimeString('th-TH');
}
function render() {
  const s = D.summary; $('#progTxt').textContent = `ส่งถึงแล้ว ${s.done}/${s.total} รายการ`; $('#progPts').textContent = `· จุดครบ ${s.points_done}/${s.points}`;
  $('#prog').style.width = (s.total ? s.done / s.total * 100 : 0) + '%';
  $('#hint').hidden = !!s.total || !ADMIN;
  const pts = D.points.map((p) => ({ ...p, ds: D.deliveries.filter((d) => d.point_id === p.id) })).filter((p) => p.ds.length || ADMIN)
    .filter((p) => { const done = p.ds.length && p.ds.every((d) => d.delivered_at); return filter === 'todo' ? !done : filter === 'done' ? done : true; });
  $('#list').innerHTML = pts.map((p) => { const done = p.ds.filter((d) => d.delivered_at).length, all = p.ds.length && done === p.ds.length;
    return `<div class="pt ${all ? 'done' : done ? 'part' : ''}" data-id="${p.id}">
      <div class="pt-h"><span class="ico">${KIND_ICON[p.kind] || '●'}</span><div><b>${esc(p.code ? p.code + ' · ' : '')}${esc(p.name)}</b><small>${p.km_mark != null ? `กม. ${p.km_mark} · ` : ''}${p.ds.filter((d) => !d.delivered_at).map((d) => `${itemName(d.item)[0]} ${fmt(d.qty_plan)}`).join(' · ') || (p.ds.length ? 'ส่งครบแล้ว' : 'ยังไม่มีรายการ')}</small></div>
        <span class="cnt">${all ? '✓ ครบ' : `${done}/${p.ds.length}`}</span></div>
      <div class="items" ${open.has(p.id) ? '' : 'hidden'}>${p.ds.map((d) => { const [nm, unit] = itemName(d.item);
        return `<div class="it ${d.delivered_at ? 'on' : ''}" data-id="${d.id}"><span class="ck">${d.delivered_at ? '✓' : ''}</span>
          <div class="nm"><b>${esc(nm)}</b><small>${d.delivered_at ? `ส่งถึง ${thTime(d.delivered_at)} น.${d.delivered_by ? ' · ' + esc(d.delivered_by) : ''}${d.qty_sent != null && d.qty_sent !== d.qty_plan ? ` · ส่งจริง ${fmt(d.qty_sent)}` : ''}` : (d.source === 'manual' ? 'เพิ่มเอง' : 'จากสูตร')}${d.note ? ' · ' + esc(d.note) : ''}</small></div>
          <div class="qty">${fmt(d.qty_plan)}<small>${esc(unit)}</small></div></div>`; }).join('')}
        ${p.lat != null ? `<a class="nav btn sm" href="https://www.google.com/maps/dir/?api=1&destination=${p.lat},${p.lng}" target="_blank">🧭 นำทางไปจุดนี้</a>` : ''}
        ${ADMIN ? `<div class="addrow"><select class="addItem">${Object.entries(D.items).map(([k, [n, u]]) => `<option value="${k}">${n} (${u})</option>`).join('')}<option value="other">อื่นๆ (พิมพ์ชื่อ)</option></select><input class="addQty" inputmode="decimal" placeholder="จำนวน"><button class="btn sm" type="button" data-act="add">+ เพิ่ม</button></div>` : ''}
      </div></div>`; }).join('') || '<div class="card small muted">ไม่มีจุดตามตัวกรอง</div>';
  $('#list').querySelectorAll('.pt').forEach((el) => {
    const pid = +el.dataset.id;
    el.querySelector('.pt-h').onclick = () => { open.has(pid) ? open.delete(pid) : open.add(pid); el.querySelector('.items').hidden = !open.has(pid); };
    el.querySelectorAll('.it').forEach((it) => {
      it.onclick = async () => { const id = +it.dataset.id, d = D.deliveries.find((x) => x.id === id); const to = !d.delivered_at;
        if (!to && !window.confirm('ยกเลิกการติ๊ก "ส่งถึงแล้ว"?')) return;
        try { const r = await api(`/api/deliveries/${id}`, 'POST', { delivered: to, by: $('#by').value.trim() }); Object.assign(d, r); recount(); render(); } catch (e) { toast(e.message); } };
      it.oncontextmenu = async (e) => { if (!ADMIN) return; e.preventDefault(); const id = +it.dataset.id; if (window.confirm('ลบรายการนี้?')) { await api(`/api/deliveries/${id}`, 'DELETE'); D.deliveries = D.deliveries.filter((x) => x.id !== id); recount(); render(); } };
    });
    const add = el.querySelector('[data-act=add]'); if (add) add.onclick = async () => { let item = el.querySelector('.addItem').value; if (item === 'other') { item = window.prompt('ชื่อของ:'); if (!item) return; }
      try { await api(`/api/events/${eventId}/deliveries`, 'POST', { point_id: pid, item, qty: el.querySelector('.addQty').value }); await load(); open.add(pid); render(); toast('เพิ่มแล้ว'); } catch (e) { toast(e.message); } };
  });
}
function recount() { const rows = D.deliveries; D.summary = { total: rows.length, done: rows.filter((d) => d.delivered_at).length, points: new Set(rows.map((d) => d.point_id)).size, points_done: D.points.filter((p) => { const ds = rows.filter((d) => d.point_id === p.id); return ds.length && ds.every((d) => d.delivered_at); }).length }; }
document.querySelectorAll('.tabs button').forEach((b) => b.onclick = () => { filter = b.dataset.f; document.querySelector('.tabs .active').classList.remove('active'); b.classList.add('active'); render(); });
$('#refresh').onclick = () => load().then(() => toast('อัปเดตแล้ว')).catch((e) => toast(e.message));
load().catch((e) => { $('#title').textContent = 'โหลดไม่สำเร็จ'; $('#sub').textContent = e.message; });
setInterval(() => { if (!document.hidden) load().catch(() => {}); }, 30000);
setInterval(() => { if (!document.hidden && window.STK) STK.load().catch(() => {}); }, 15000);   // ของใกล้หมด: ถี่กว่ารายการส่งของ
