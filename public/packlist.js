'use strict';
// ใบจัดของ: หน้าสรุปยอดรวม (สำหรับสั่งซื้อ) + ใบต่อจุดแบบเช็กลิสต์ (ให้คนจัด/คนส่ง) + ใบน้ำแข็งแยกให้ supplier
// ข้อมูล: รายการส่งของ (deliveries) ถ้าสร้างแล้ว ไม่งั้นใช้ตัวเลขจากสูตร (plan) ตรง ๆ
const $ = (s) => document.querySelector(s);
const eventId = Number(location.pathname.match(/^\/e\/(\d+)/)[1]);
const ITEMS = { water_l: ['น้ำเปล่า', 'ลิตร'], elec_l: ['เกลือแร่ (ผสมแล้ว)', 'ลิตร'], bottles: ['น้ำขวด', 'ขวด'], ice_kg: ['น้ำแข็ง', 'กก.'], cups: ['แก้ว', 'ใบ'], tables: ['โต๊ะ', 'ตัว'], tents: ['เต็นท์', 'หลัง'], bins: ['ถังขยะ', 'ใบ'], bags: ['ถุงขยะ', 'ใบ'] };
const KIND_ICON = { water: '💧', medical: '✚', traffic: '👮', patrol: '🚔', marshal: '🚩', baggage: '🎒', food: '🍌', finish: '🏁', cheer: '📣', other: '●' };
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const fmt = (n) => Number(n || 0).toLocaleString('th-TH');
const thDate = (d) => d ? new Date(d + 'T00:00:00').toLocaleDateString('th-TH', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }) : '';
let mode = location.hash === '#ice' ? 'ice' : 'all', EV, ROWS = [];   // ROWS: [{point, items:[{key,name,unit,qty}]}]

async function load() {
  const [ev, plan, del] = await Promise.all([fetch('/api/events/' + eventId).then((r) => r.json()), fetch(`/api/events/${eventId}/plan`).then((r) => r.json()), fetch(`/api/events/${eventId}/deliveries`).then((r) => r.json()).catch(() => null)]);
  EV = ev; $('#back').href = `/e/${eventId}/plan`;
  const byId = Object.fromEntries(ev.points.map((p) => [p.id, p]));
  if (del && del.deliveries && del.deliveries.length) {
    const g = new Map();
    for (const d of del.deliveries) { const p = byId[d.point_id]; if (!p) continue; if (!g.has(p.id)) g.set(p.id, { point: p, items: [] }); const [name, unit] = ITEMS[d.item] || [d.item.replace(/^other:/, ''), '']; g.get(p.id).items.push({ key: d.item, name, unit, qty: d.qty_plan }); }
    ROWS = [...g.values()];
  } else {
    ROWS = plan.points.filter((r) => Object.keys(ITEMS).some((k) => r[k] > 0)).map((r) => ({ point: byId[r.id] || r, items: Object.keys(ITEMS).filter((k) => r[k] > 0).map((k) => ({ key: k, name: ITEMS[k][0], unit: ITEMS[k][1], qty: r[k] })) }));
  }
  ROWS.sort((a, b) => (a.point.sort ?? 0) - (b.point.sort ?? 0) || (a.point.km_mark ?? 999) - (b.point.km_mark ?? 999));
  render();
}
function render() {
  document.querySelectorAll('.tabs button').forEach((b) => b.classList.toggle('on', b.dataset.m === mode));
  const keep = (it) => mode === 'ice' ? it.key === 'ice_kg' : mode === 'all' ? it.key !== 'ice_kg' : true;
  const rows = ROWS.map((r) => ({ point: r.point, items: r.items.filter(keep) })).filter((r) => r.items.length);
  const stamp = 'ข้อมูล ณ ' + new Date().toLocaleString('th-TH');
  const head = (tag) => `<div class="head"><div><h1>${esc(EV.name)}</h1><div class="meta">${thDate(EV.date)} · ${esc(EV.venue || '')}</div></div><div class="tag">${tag}</div></div>`;
  const ptName = (p) => `${KIND_ICON[p.kind] || ''} ${p.code ? esc(p.code) + ' · ' : ''}${esc(p.name)}`;
  let html = '';
  if (mode === 'ice') {
    const total = rows.reduce((n, r) => n + r.items.reduce((m, it) => m + it.qty, 0), 0);
    const t = rows.map((r) => r.point.shift_start).filter(Boolean).sort()[0] || EV.checkin_open || '';
    html += `<section class="sheet">${head('ใบสั่งน้ำแข็ง')}
      <div class="ice-sum"><div class="big">${fmt(total)} กก.</div><div><span>น้ำแข็งรวมทั้งงาน (${rows.length} จุด)</span><br><b>ส่งถึงจุดก่อน ${t ? t + ' น.' : '—'} วัน${thDate(EV.date)}</b><br><span>ผู้ประสานงาน: ${esc(EV.organizer || '')}</span></div></div>
      <table><thead><tr><th style="width:60px">ลำดับ</th><th>จุด</th><th class="n">น้ำแข็ง (กก.)</th><th>ถุง 20 กก.</th><th class="ck">ส่งแล้ว</th></tr></thead><tbody>
      ${rows.map((r, i) => { const kg = r.items.reduce((m, it) => m + it.qty, 0); return `<tr><td>${i + 1}</td><td>${ptName(r.point)}${r.point.km_mark != null ? ` <small>กม. ${r.point.km_mark}</small>` : ''}</td><td class="n">${fmt(kg)}</td><td class="u">${Math.ceil(kg / 20)} ถุง</td><td class="ck"><span class="box"></span></td></tr>`; }).join('')}
      </tbody><tfoot><tr><td colspan="2">รวม</td><td class="n">${fmt(total)}</td><td class="u">${Math.ceil(total / 20)} ถุง</td><td></td></tr></tfoot></table>
      <div class="note">ตำแหน่งแต่ละจุดดูได้จากผังจุดประจำการ หรือหน้า ops.example.com/e/${eventId}/supply (นำทางได้)</div>
      <div class="sign"><div>ผู้สั่ง</div><div>supplier รับออเดอร์</div><div>ผู้รับของหน้างาน</div></div>
      <div class="note">${stamp}</div></section>`;
  } else {
    if ($('#optSummary').checked) {
      const sum = {}; for (const r of rows) for (const it of r.items) sum[it.key] = sum[it.key] || { name: it.name, unit: it.unit, qty: 0, pts: 0 }, sum[it.key].qty += it.qty, sum[it.key].pts++;
      html += `<section class="sheet">${head('สรุปยอดรวม (สั่งซื้อ/เบิกคลัง)')}
        <table><thead><tr><th>รายการ</th><th class="n">จำนวนรวม</th><th>หน่วย</th><th>จำนวนจุด</th><th class="ck">จัดแล้ว</th></tr></thead><tbody>
        ${Object.values(sum).map((s) => `<tr><td>${esc(s.name)}</td><td class="n">${fmt(s.qty)}</td><td class="u">${esc(s.unit)}</td><td class="u">${s.pts} จุด</td><td class="ck"><span class="box"></span></td></tr>`).join('')}</tbody></table>
        <h2>รายจุด <small>${rows.length} จุด</small></h2>
        <table><thead><tr><th>จุด</th>${Object.values(sum).map((s) => `<th class="n" style="font-size:10pt">${esc(s.name)}</th>`).join('')}</tr></thead><tbody>
        ${rows.map((r) => `<tr><td>${ptName(r.point)}</td>${Object.keys(sum).map((k) => { const it = r.items.find((x) => x.key === k); return `<td class="n" style="font-size:13pt">${it ? fmt(it.qty) : '–'}</td>`; }).join('')}</tr>`).join('')}</tbody></table>
        <div class="note">${stamp} · ตัวเลขจาก${ROWS.length && ROWS[0].items.some((i) => i.key.startsWith('other:')) ? 'รายการส่งของ' : 'สูตรคำนวณ'}ของงานนี้</div></section>`;
    }
    // ใบต่อจุด: 2 จุดต่อหน้าโดยประมาณ (page-break-inside: avoid)
    html += `<section class="sheet">${head('ใบจัดของรายจุด')}` + rows.map((r) => `<div class="pt"><div class="pt-h">${ptName(r.point)}<small>${r.point.km_mark != null ? `กม. ${r.point.km_mark} · ` : ''}${r.point.shift_start ? `ถึงจุดก่อน ${r.point.shift_start} น.` : ''}</small></div>
      <table><thead><tr><th>รายการ</th><th class="n">จำนวน</th><th>หน่วย</th><th class="ck">จัดแล้ว</th><th class="ck">ส่งแล้ว</th></tr></thead><tbody>
      ${r.items.map((it) => `<tr><td>${esc(it.name)}</td><td class="n">${fmt(it.qty)}</td><td class="u">${esc(it.unit)}</td><td class="ck"><span class="box"></span></td><td class="ck"><span class="box"></span></td></tr>`).join('')}</tbody></table></div>`).join('') +
      `<div class="sign"><div>ผู้จัดของ</div><div>คนส่งของ</div><div>ผู้รับที่จุด</div></div><div class="note">${stamp}</div></section>`;
  }
  $('#pages').innerHTML = html;
}
document.querySelectorAll('.tabs button').forEach((b) => b.onclick = () => { mode = b.dataset.m; location.hash = mode === 'ice' ? '#ice' : ''; render(); });
$('#optSummary').onchange = render;
$('#printBtn').onclick = () => window.print();
load().catch((e) => { $('#pages').innerHTML = `<div class="sheet">โหลดไม่สำเร็จ: ${esc(e.message)}</div>`; });
