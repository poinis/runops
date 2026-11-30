'use strict';
// หน้าคำนวณของใช้: ตารางต่อจุดน้ำ + ระดับงาน + สูตรแก้ได้ + ส่งออก CSV
const $ = (s) => document.querySelector(s);
const eventId = Number(location.pathname.match(/^\/e\/(\d+)/)[1]);
const KIND_ICON = { water: '💧', medical: '✚', traffic: '👮', patrol: '🚔', marshal: '🚩', baggage: '🎒', food: '🍌', finish: '🏁', cheer: '📣', other: '●' };
let D = null, ev = null;
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const toast = (m) => { const t = $('#toast'); t.textContent = m; t.classList.add('show'); clearTimeout(toast.h); toast.h = setTimeout(() => t.classList.remove('show'), 2500); };
const api = async (url, method = 'GET', body) => { const r = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined, cache: 'no-store' }); const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || r.status); return j; };
const n = (v) => v == null ? '' : Number(v).toLocaleString('th-TH');

async function load(put) {
  [ev, D] = await Promise.all([ev || api('/api/events/' + eventId), put ? api(`/api/events/${eventId}/plan`, 'PUT', put) : api(`/api/events/${eventId}/plan`)]);
  document.title = 'RunOps · คำนวณของใช้ · ' + ev.name; $('#title').textContent = 'คำนวณของใช้ · ' + ev.name;
  for (const [id, path] of [['navMap', ''], ['navTeam', '/team'], ['navCtl', '/control'], ['navPres', '/present'], ['navPrint', '/print'], ['navSupply', '/supply']]) $('#' + id).href = `/e/${eventId}${path}`;
  if (load.viewer === undefined) { const me = await api('/api/me'); load.viewer = me.viewer || false;
    if (load.viewer) {   // ผู้ดูจากลิงก์: อ่านอย่างเดียว ซ่อนหน้าที่เข้าไม่ได้และปุ่มแก้สูตร
      const v = load.viewer; $('#navMap').hidden = $('#navTeam').hidden = $('#navPrint').hidden = true; $('#navSupply').hidden = !v.pages.includes('supply'); document.querySelector('nav a[href="/"]').hidden = true;
      $('#navCtl').hidden = !v.pages.includes('control'); $('#navPres').hidden = !v.pages.includes('present');
      $('#applyNeed').hidden = $('#reset').hidden = $('#genSupply').hidden = true; } }
  render();
}
function render() {
  const { points, totals, event, params, defaults, saved, missing_water_km } = D;
  $('#evTiles').innerHTML = `<div class="tile"><b>${n(event.runners)}</b><span>นักวิ่งรวม</span></div><div class="tile"><b>${event.longest_km}</b><span>กม. ระยะยาวสุด</span></div><div class="tile ${totals.water_points < event.water_points_suggested ? 'warn' : 'good'}"><b>${totals.water_points}/${event.water_points_suggested}</b><span>จุดน้ำ มี/ควรมี</span></div>`;
  const noRoute = !ev.distances.some((d) => d.route && d.route.coords.length > 1);
  const noRunners = !event.runners;
  const warns = [];
  if (noRoute) warns.push('ยังไม่มีเส้นทาง → นับนักวิ่งที่ผ่านแต่ละจุดไม่ได้ (วาดเส้นทางที่หน้าแผนที่ก่อน)');
  if (noRunners) warns.push('ยังไม่ใส่จำนวนนักวิ่งต่อระยะ (หน้าแผนที่ → ระยะและนักวิ่ง)');
  if (missing_water_km.length) warns.push(`ตามระยะยาวสุดควรมีจุดน้ำเพิ่มที่ กม. ${missing_water_km.join(', ')} (กดสร้างได้ที่หน้าแผนที่ "💧 จุดน้ำทุก ${params.water_interval_km} กม.")`);
  $('#warn').hidden = !warns.length; $('#warn').innerHTML = warns.map((w) => '⚠️ ' + esc(w)).join('<br>');

  const water = points.filter((p) => p.kind === 'water').sort((a, b) => (a.km_mark ?? 999) - (b.km_mark ?? 999));
  $('#empty').hidden = !!water.length;
  const cell = (v, cls) => `<td class="${!v ? 'zero' : ''} ${cls || ''}">${n(v)}</td>`;
  $('#tbl tbody').innerHTML = water.map((p) => `<tr><td><b>${esc(p.code ? p.code + ' · ' : '')}${esc(p.name)}</b>${p.km_mark != null ? ` <span class="small muted">กม. ${p.km_mark}</span>` : ''}<span class="through">${p.through.map((t) => `${esc(t.name)} ${n(t.runners)}${t.passes > 1 ? ' ×' + t.passes : ''}`).join(' · ') || 'เส้นทางไม่ผ่านจุดนี้'}</span></td>
    ${cell(p.runners_through)}${cell(p.cups)}${cell(p.water_l)}${cell(p.elec_l)}${cell(p.bottles)}${cell(p.ice_kg)}${cell(p.tables)}${cell(p.tents)}${cell(p.bins)}${cell(p.bags)}<td><b>${n(p.vol)}</b>${p.need_count !== p.vol ? ` <span class="small muted">(ตั้งไว้ ${p.need_count})</span>` : ''}</td></tr>`).join('');
  $('#tbl tfoot').innerHTML = water.length ? `<tr><td>รวม ${water.length} จุด</td><td></td>${['cups', 'water_l', 'elec_l', 'bottles', 'ice_kg', 'tables', 'tents', 'bins', 'bags', 'vol'].map((k) => `<td>${n(totals[k])}</td>`).join('')}</tr>` : '';
  $('#note').textContent = `สูตร: แก้ว = ผ่าน × ${params.cups_per_runner} × (1+${params.reserve_pct}%) · ${params.cup_ml} มล./แก้ว · เกลือแร่ ${params.electrolyte_pct}% ตั้งแต่ กม. ${params.electrolyte_from_km}`;

  $('#evCalc').innerHTML = [['จุดพยาบาลที่ควรมี', event.medical_points_suggested, `ทุก ${params.medical_interval_km} กม. + เส้นชัย`], ['รถพยาบาล', event.ambulances, `1 คันต่อ ${n(params.runners_per_ambulance)} คน`], ['จักรยานแพทย์', event.medic_bikes, `1 คันต่อ ${params.bike_per_km} กม.`],
    ['ห้องน้ำจุดปล่อยตัว', event.toilets, `1 ห้องต่อ ${params.runners_per_toilet} คน`], ['ช่างภาพ', event.photographers, `${params.photographers_base} เส้นชัย + ${params.photographers_per_1000}/1,000 คน`], ['กรวย (ต่อ 1 กม. ปิดเลน)', Math.ceil(1000 / params.cone_spacing_m), `ทุก ${params.cone_spacing_m} ม.`]]
    .map(([l, v, s]) => `<div class="tile"><b>${n(v)}</b><span>${l}</span><small>${esc(s)}</small></div>`).join('');

  // สูตร
  const ICON = { 'น้ำ': '💧', 'อุปกรณ์': '🪑', 'คน': '🙋', 'แพทย์': '✚', 'เส้นชัย': '🏁', 'จราจร': '🚧', 'ระบบ': '⚙️' };
  const groups = []; for (const [k, [def, label, g]] of Object.entries(defaults)) { let grp = groups.find((x) => x.g === g); if (!grp) groups.push(grp = { g, items: [] }); grp.items.push({ k, def, label }); }
  // ป้าย: ประโยคหลัก + วงเล็บเป็นคำอธิบายบรรทัดเล็ก
  const split = (label) => { const m = label.match(/^(.*?)\s*\((.*)\)\s*$/); return m ? [m[1], m[2]] : [label, '']; };
  $('#params').innerHTML = groups.map(({ g, items }) => `<div class="pgroup"><h3>${ICON[g] || ''} ${esc(g)}</h3>${items.map(({ k, def, label }) => { const changed = saved[k] != null && Number(saved[k]) !== def; const [main, sub] = split(label);
    return `<label class="param ${changed ? 'changed' : ''}"><span>${esc(main)}${sub ? `<small>${esc(sub)}</small>` : ''}${changed ? `<small>ค่าตั้งต้น ${def} · <button type="button" class="undo" data-k="${k}">คืนค่า</button></small>` : ''}</span><input data-k="${k}" value="${params[k]}" inputmode="decimal" title="ค่าตั้งต้น ${def}"${load.viewer ? ' disabled' : ''}></label>`; }).join('')}</div>`).join('');
  $('#params').querySelectorAll('.undo').forEach((b) => b.onclick = (e) => { e.preventDefault(); load({ params: { [b.dataset.k]: '' } }).then(() => toast('คืนค่าแล้ว')); });
  if (load.viewer) $('#title').textContent += ` · ดูอย่างเดียว (${load.viewer.label})`;
  $('#params').querySelectorAll('input').forEach((inp) => { const save = () => { const v = inp.value.trim(); if (String(params[inp.dataset.k]) === v) return; load({ params: { [inp.dataset.k]: v } }).then(() => toast('คำนวณใหม่แล้ว')).catch((e) => toast(e.message)); }; inp.onchange = save; inp.onkeydown = (e) => { if (e.key === 'Enter') inp.blur(); }; });
}
$('#reset').onclick = () => { if (window.confirm('คืนค่าสูตรทั้งหมดเป็นค่าตั้งต้น?')) load({ reset: true }).then(() => toast('คืนค่าแล้ว')); };
$('#packAll').href = `/e/${eventId}/packlist`; $('#packIce').href = `/e/${eventId}/packlist#ice`;
$('#genSupply').onclick = async () => { try { const r = await api(`/api/events/${eventId}/deliveries/generate`, 'POST', {}); toast(`สร้าง/อัปเดตรายการส่งของ ${r.updated} รายการ`); if (window.confirm('ไปหน้า 🚚 ส่งของ เลยไหม?')) location.href = `/e/${eventId}/supply`; } catch (e) { toast(e.message); } };
$('#applyNeed').onclick = async () => { try { const r = await api(`/api/events/${eventId}/plan/apply-need`, 'POST', {}); ev = null; await load(); toast(`อัปเดตจำนวนคนที่ต้องการ ${r.updated} จุด`); } catch (e) { toast(e.message); } };
$('#csv').onclick = () => {
  const water = D.points.filter((p) => p.kind === 'water');
  const head = ['จุด', 'ชื่อ', 'กม.', 'นักวิ่งผ่าน', 'แก้ว', 'น้ำเปล่า (ล.)', 'เกลือแร่ (ล.)', 'ขวด', 'น้ำแข็ง (กก.)', 'โต๊ะ', 'เต็นท์', 'ถังขยะ', 'ถุงขยะ', 'อาสา', 'ส่งถึงแล้ว (ติ๊ก)'];
  const rows = water.map((p) => [p.code, p.name, p.km_mark ?? '', p.runners_through, p.cups, p.water_l, p.elec_l, p.bottles, p.ice_kg, p.tables, p.tents, p.bins, p.bags, p.vol, '']);
  rows.push(['รวม', '', '', '', D.totals.cups, D.totals.water_l, D.totals.elec_l, D.totals.bottles, D.totals.ice_kg, D.totals.tables, D.totals.tents, D.totals.bins, D.totals.bags, D.totals.vol, '']);
  const csv = '﻿' + [head, ...rows].map((r) => r.map((c) => `"${String(c ?? '').replace(/"/g, '""')}"`).join(',')).join('\r\n');
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' })); a.download = `ใบส่งของ-${ev.slug || ev.id}.csv`; a.click();
};
load().catch((e) => toast('โหลดไม่สำเร็จ: ' + e.message));
