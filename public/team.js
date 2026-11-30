'use strict';
// หน้าทีมงาน: รายชื่อ นำเข้า Excel มอบหมายลงจุด และสรุปจุดที่ยังขาดคน
const $ = (s) => document.querySelector(s);
const eventId = Number(location.pathname.match(/^\/e\/(\d+)/)[1]);
const KIND_ICON = { water: '💧', medical: '✚', traffic: '👮', patrol: '🚔', marshal: '🚩', baggage: '🎒', food: '🍌', finish: '🏁', cheer: '📣', other: '●' };
let ev = null, staff = [], filter = '', query = '', pointFilter = null;

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const toast = (msg) => { const t = $('#toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(toast.h); toast.h = setTimeout(() => t.classList.remove('show'), 2600); };
const api = async (url, method = 'GET', body, raw) => {
  const r = await fetch(url, { method, headers: raw ? raw.headers : body ? { 'Content-Type': 'application/json' } : {}, body: raw ? raw.body : body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || r.status); return j;
};

async function load() {
  [ev, staff] = await Promise.all([api('/api/events/' + eventId), api(`/api/events/${eventId}/staff`)]);
  Teams.set(ev.teams);
  const ts = Teams.list();
  $('#teamFilter').innerHTML = `<button class="btn sm ${filter === '' ? 'active' : ''}" data-team="" type="button">ทั้งหมด</button>` + ts.map((t) => `<button class="btn sm ${filter === t.id ? 'active' : ''}" data-team="${t.id}" type="button">${t.icon} ${esc(t.name)}</button>`).join('');
  $('#importTeam').innerHTML = ts.map((t) => `<option value="${t.id}">ไฟล์นี้เป็น${esc(t.name)}</option>`).join('');
  $('#a_team').innerHTML = ts.map((t) => `<option value="${t.id}">${t.icon} ${esc(t.name)}</option>`).join('');
  document.title = 'RunOps · ทีมงาน · ' + ev.name;
  $('#title').textContent = 'ทีมงาน · ' + ev.name;
  const KIND = ev.kind; if (window.EvNav) EvNav.setKind(KIND); if (false) { for (const id of ['navPlan', 'navSupply', 'navPrint', 'navPres']) { const el = document.getElementById(id); if (el) el.hidden = true; } const mp = document.getElementById('navMap'); if (mp) mp.textContent = 'ข้อมูลงาน'; }
  $('#navMap').href = '/e/' + eventId; $('#navCtl').href = `/e/${eventId}/control`; $('#navPres').href = `/e/${eventId}/present`; $('#navPlan').href = `/e/${eventId}/plan`;
  $('#crewBtn').href = `/crew/${eventId}`;
  $('#exportBtn').href = `/api/events/${eventId}/staff.csv`; $('#printLink').href = $('#navPrint').href = `/e/${eventId}/print`; $('#navSupply').href = `/e/${eventId}/supply`;
  renderAll();
}
function renderAll() { renderTiles(); renderTable(); renderPoints(); fillPointSelect($('#a_point')); renderApplications(); renderReview(); }

// ---------- คำขอของอาสาสมัครที่สมัครเอง ----------
let applications = [];
async function renderApplications() {
  try { applications = await api(`/api/events/${eventId}/applications`); } catch { applications = []; }
  const host = $('#apps'); if (!host) return;
  const pending = applications.filter((a) => a.status === 'pending');
  $('#appsCard').hidden = !applications.length;
  $('#appsCount').textContent = pending.length ? `รออนุมัติ ${pending.length}` : '';
  host.innerHTML = applications.map((a) => `<div class="prow approw ${a.status === 'pending' ? '' : 'muted'}" data-id="${a.id}">
    <span class="pi" style="--c:#0284c7;width:44px">${a.avatar_url ? `<a href="${esc(a.avatar_url)}" target="_blank" rel="noopener"><img class="avt" src="${esc(a.avatar_url)}" alt="" loading="lazy"></a>` : '<span class="avt none">🙋</span>'}</span>
    <span class="pn"><b>${esc(a.name)}</b> <small>${esc(a.phone || '')}${a.shirt_size ? ' · เสื้อ ' + a.shirt_size : ''} · เคยมา ${a.past_events} งาน${a.past_bad ? ` · <span style="color:var(--danger)">ยกเลิกช้า/ไม่มา ${a.past_bad}</span>` : ''}</small>
      <small>${a.status === 'pending' ? 'ขอ: ' + a.prefs.map((p) => esc(p.code ? p.code + ' ' : '') + esc(p.name)).join(' › ') : a.status === 'cancelled' ? 'อาสายกเลิกเอง' : 'ยกเลิกช้า'}</small></span>
    <span class="pc">${a.status === 'pending' ? `<select class="appsel" title="เลือกจุดเพื่ออนุมัติ"></select> <button class="btn sm primary" data-act="approve" type="button">อนุมัติ</button> <button class="btn sm" data-act="reject" type="button">ปฏิเสธ</button>` : ''}</span></div>`).join('');
  host.querySelectorAll('.approw').forEach((row) => {
    const a = applications.find((x) => x.id === +row.dataset.id); const sel = row.querySelector('.appsel'); if (!sel) return;
    sel.innerHTML = a.prefs.map((p, i) => `<option value="${p.id}">${i + 1}. ${esc(p.code ? p.code + ' ' : '')}${esc(p.name)}</option>`).join('') + '<option value="">— จุดอื่น —</option>';
    sel.onchange = () => { if (sel.value === '') { const s2 = document.createElement('select'); fillPointSelect(s2); s2.className = 'appsel'; sel.replaceWith(s2); } };
    row.querySelector('[data-act=approve]').onclick = async () => { const s2 = row.querySelector('.appsel'); if (!s2.value) return toast('เลือกจุดก่อน'); try { await api(`/api/assignments/${a.id}/approve`, 'POST', { point_id: +s2.value }); staff = await api(`/api/events/${eventId}/staff`); toast('อนุมัติแล้ว'); renderAll(); } catch (e) { toast(e.message); } };
    row.querySelector('[data-act=reject]').onclick = async () => { const reason = window.prompt('เหตุผล (เก็บไว้ภายใน):'); if (reason === null) return; try { await api(`/api/assignments/${a.id}/reject`, 'POST', { reason }); staff = await api(`/api/events/${eventId}/staff`); renderAll(); } catch (e) { toast(e.message); } };
  });
}

// ---------- สรุป ----------
function assignedCount(pid) { return staff.filter((s) => s.point_id === pid && !['cancelled', 'cancelled_late', 'organizer_cancelled', 'no_show'].includes(s.status)).length; }
function renderTiles() {
  const noPoint = staff.filter((s) => !s.point_id).length;
  const short = ev.points.filter((p) => assignedCount(p.id) < p.need_count);
  const byTeam = Teams.ids().map((t) => `${Teams.name(t)} ${staff.filter((s) => s.team === t).length}`).join(' · ');
  $('#tiles').innerHTML = `<div class="tile"><b>${staff.length}</b><span>คนทั้งหมด</span><small>${byTeam}</small></div>
    <div class="tile ${noPoint ? 'warn' : ''}"><b>${noPoint}</b><span>ยังไม่มีจุด</span></div>
    <div class="tile ${short.length ? 'bad' : 'good'}"><b>${short.length}</b><span>จุดที่ยังขาดคน</span><small>จาก ${ev.points.length} จุด</small></div>`;
}

// ---------- ตารางรายชื่อ ----------
function pointLabel(p) { return `${p.code ? p.code + ' · ' : ''}${p.name}`; }
function fillPointSelect(sel, current) {
  const groups = {};
  ev.points.forEach((p) => { (groups[p.team] = groups[p.team] || []).push(p); });
  sel.innerHTML = '<option value="">— ยังไม่มีจุด —</option>' + Object.entries(groups).map(([t, ps]) => `<optgroup label="${Teams.label(t)}">` +
    ps.map((p) => `<option value="${p.id}" ${p.id === current ? 'selected' : ''}>${KIND_ICON[p.kind] || ''} ${esc(pointLabel(p))} (${assignedCount(p.id)}/${p.need_count})</option>`).join('') + '</optgroup>').join('');
}
function visible() {
  const qn = query.toLowerCase();
  return staff.filter((s) => (!filter || s.team === filter) && (pointFilter == null || s.point_id === pointFilter)
    && (!qn || [s.name, s.rank, s.unit, s.phone, s.point_code, s.point_name].some((v) => String(v || '').toLowerCase().includes(qn))));
}
function renderTable() {
  const rows = visible();
  $('#emptyStaff').hidden = staff.length > 0;
  $('#staff tbody').innerHTML = rows.map((s) => `<tr data-id="${s.id}" class="${s.point_id ? '' : 'nopoint'}">
    <td>${s.avatar_url ? `<a href="${esc(s.avatar_url)}" target="_blank" rel="noopener"><img class="avt" src="${esc(s.avatar_url)}" alt="" loading="lazy"></a>` : '<span class="avt none">🙋</span>'} <b>${esc(s.name)}</b>${ctBadge(s)} <button type="button" class="leadbtn${s.role === 'lead' ? ' on' : ''}" title="${s.role === 'lead' ? 'กดเพื่อถอดออกจากหัวหน้าจุด' : 'กดเพื่อตั้งเป็นหัวหน้าจุด'}">${s.role === 'lead' ? '★ หัวหน้า' : '☆ ตั้งหัวหน้า'}</button></td>
    <td class="muted">${esc([s.rank, s.unit].filter(Boolean).join(' · '))}</td>
    <td class="num">${esc(s.phone || '')}</td>
    <td><select class="team">${Teams.list().map((t) => `<option value="${t.id}" ${s.team === t.id ? 'selected' : ''}>${t.icon} ${esc(t.name)}</option>`).join('')}</select></td>
    <td><select class="point"></select></td>
    <td><button class="x" title="เอาออกจากงาน" type="button">×</button></td></tr>`).join('');
  $('#staff tbody').querySelectorAll('tr').forEach((tr) => {
    const s = staff.find((x) => x.id === +tr.dataset.id);
    fillPointSelect(tr.querySelector('.point'), s.point_id);
    tr.querySelector('.point').onchange = (e) => update(s, { point_id: e.target.value ? +e.target.value : null });
    tr.querySelector('.leadbtn').onclick = () => update(s, { role: s.role === 'lead' ? 'staff' : 'lead' });
    tr.querySelector('.team').onchange = (e) => update(s, { team: e.target.value });
    tr.querySelector('.x').onclick = () => { if (window.confirm(`เอา ${s.name} ออกจากงานนี้?`)) remove(s); };
  });
}
async function update(s, patch) {
  try { const ns = await api('/api/assignments/' + s.id, 'PUT', patch); Object.assign(s, ns); renderAll(); }
  catch (e) { toast('บันทึกไม่สำเร็จ: ' + e.message); renderTable(); }
}
async function remove(s) {
  try { await api('/api/assignments/' + s.id, 'DELETE'); staff = staff.filter((x) => x.id !== s.id); renderAll(); } catch (e) { toast(e.message); }
}

// ---------- จุด ----------
function renderPoints() {
  const ps = ev.points.slice().sort((a, b) => (a.team > b.team ? 1 : a.team < b.team ? -1 : 0) || (a.km_mark ?? 999) - (b.km_mark ?? 999));
  const need = ev.points.reduce((n, p) => n + p.need_count, 0), have = staff.filter((s) => s.point_id).length;
  $('#pointsSummary').textContent = `มีคน ${have} / ต้องการ ${need}`;
  $('#plist').innerHTML = ps.map((p) => { const n = assignedCount(p.id); const names = staff.filter((s) => s.point_id === p.id).map((s) => esc(s.name)).join(', ');
    return `<button type="button" class="prow ${n < p.need_count ? 'short' : n > p.need_count ? 'over' : 'ok'} ${pointFilter === p.id ? 'sel' : ''}" data-id="${p.id}">
      <span class="pi">${KIND_ICON[p.kind] || '●'}</span>
      <span class="pn"><b>${esc(pointLabel(p))}</b><small>${names || '<i>ยังไม่มีคน</i>'}</small></span>
      <span class="pc num">${n}/${p.need_count}</span></button>`; }).join('') || '<div class="small muted">ยังไม่มีจุด วางจุดได้ที่หน้าแผนที่</div>';
  $('#plist').querySelectorAll('.prow').forEach((b) => b.onclick = () => { pointFilter = pointFilter === +b.dataset.id ? null : +b.dataset.id; renderTable(); renderPoints(); });
}

// ---------- ตัวกรอง / ค้นหา ----------
$('#teamFilter').onclick = (e) => { const b = e.target.closest('button'); if (!b) return; filter = b.dataset.team; $('#teamFilter .active')?.classList.remove('active'); b.classList.add('active'); renderTable(); };
$('#q').oninput = () => { query = $('#q').value.trim(); renderTable(); };

// ---------- เพิ่มคน ----------
$('#addBtn').onclick = () => { $('#addRow').hidden = false; $('#a_name').focus(); };

// ---------- เพิ่มจากคลังอาสาของบริษัท (เฉพาะคนที่อนุมัติแล้ว และยังไม่อยู่ในงานนี้) ----------
let poolRows = [], poolSel = new Set();
function poolRender() {
  const inEvent = new Set(staff.filter((s) => !['cancelled', 'cancelled_late', 'organizer_cancelled'].includes(s.status)).map((s) => s.user_id));
  const qn = $('#poolQ').value.trim().toLowerCase();
  const list = poolRows.filter((r) => r.status === 'approved' && !inEvent.has(r.id) && (!qn || [r.name, r.phone, r.tags].some((v) => String(v || '').toLowerCase().includes(qn))));
  $('#poolList').innerHTML = list.map((r) => `<label style="display:flex;gap:10px;align-items:center;padding:8px 0;border-bottom:1px solid var(--line);cursor:pointer"><input type="checkbox" data-id="${r.id}" ${poolSel.has(r.id) ? 'checked' : ''}>
    <span style="flex:1;min-width:0"><b>${esc(r.name)}</b> <small class="muted">${esc(r.phone || '')}</small><br><small class="muted">${esc(r.tags || '')}${r.tags ? ' · ' : ''}มา ${r.n_came} งาน${r.avg_score ? ' · ★ ' + r.avg_score : ''}${r.n_bad ? ' · ไม่มา/ยกเลิกช้า ' + r.n_bad : ''}</small></span></label>`).join('')
    || `<div class="small muted" style="padding:16px 0">${poolRows.length ? 'ไม่มีคนที่อนุมัติแล้วและยังไม่อยู่ในงานนี้' : 'คลังยังว่าง'} · จัดการคลังที่เมนู "อาสาสมัคร"</div>`;
  $('#poolList').querySelectorAll('input[type=checkbox]').forEach((c) => c.onchange = () => { c.checked ? poolSel.add(+c.dataset.id) : poolSel.delete(+c.dataset.id); $('#poolN').textContent = poolSel.size ? `เลือก ${poolSel.size} คน` : ''; });
  $('#poolN').textContent = poolSel.size ? `เลือก ${poolSel.size} คน` : '';
}
$('#poolBtn').onclick = async () => {
  try { const orgQ = ev.org_id ? '?org=' + ev.org_id : ''; poolRows = await api('/api/org/volunteers' + orgQ); } catch (e) { return toast(e.message); }
  poolSel.clear(); $('#poolQ').value = '';
  const pts = ev.points.filter((p) => p.team === 'volunteer');
  $('#poolPoint').innerHTML = '<option value="">ยังไม่ลงจุด</option>' + pts.map((p) => `<option value="${p.id}">${esc(p.code ? p.code + ' · ' : '')}${esc(p.name)} (${assignedCount(p.id)}/${p.need_count})</option>`).join('');
  $('#poolDlg').hidden = false; poolRender();
};
$('#poolQ').oninput = poolRender;
$('#poolClose').onclick = () => { $('#poolDlg').hidden = true; };
$('#poolAdd').onclick = async () => {
  if (!poolSel.size) return toast('เลือกอย่างน้อย 1 คน');
  try { const r = await api(`/api/events/${eventId}/staff/from-pool`, 'POST', { user_ids: [...poolSel], point_id: $('#poolPoint').value ? +$('#poolPoint').value : null });
    staff = await api(`/api/events/${eventId}/staff`); renderAll(); $('#poolDlg').hidden = true; toast(`เพิ่ม ${r.added} คน${r.skipped ? ` (ข้าม ${r.skipped})` : ''}`); } catch (e) { toast(e.message); }
};
$('#a_cancel').onclick = () => { $('#addRow').hidden = true; };
$('#a_team').onchange = () => fillPointSelect($('#a_point'));
$('#a_save').onclick = async () => {
  const body = { name: $('#a_name').value.trim(), rank: $('#a_rank').value.trim() || null, unit: $('#a_unit').value.trim() || null, phone: $('#a_phone').value.trim() || null,
    team: $('#a_team').value, point_id: $('#a_point').value ? +$('#a_point').value : null };
  if (!body.name) return toast('ใส่ชื่อก่อน');
  try {
    const s = await api(`/api/events/${eventId}/staff`, 'POST', body);
    staff.push(s); ['a_name', 'a_rank', 'a_unit', 'a_phone'].forEach((id) => $('#' + id).value = ''); $('#a_point').value = '';
    renderAll(); toast('เพิ่ม ' + s.name + ' แล้ว'); $('#a_name').focus();
  } catch (e) { toast(e.message); }
};
$('#a_name').onkeydown = (e) => { if (e.key === 'Enter') $('#a_save').click(); };

// ---------- นำเข้า ----------
$('#file').onchange = async (e) => {
  const f = e.target.files[0]; if (!f) return;
  toast('กำลังนำเข้า ' + f.name + '…');
  try {
    const rep = await api(`/api/events/${eventId}/staff/import?team=${$('#importTeam').value}`, 'POST', null, { headers: { 'Content-Type': 'application/octet-stream', 'X-Filename': encodeURIComponent(f.name) }, body: f });
    staff = await api(`/api/events/${eventId}/staff`); renderAll();
    const msg = `นำเข้าแล้ว: เพิ่ม ${rep.added} อัปเดต ${rep.updated}` + (rep.skipped ? ` ข้าม ${rep.skipped}` : '') + (rep.unmatched.length ? ` · หาจุดไม่เจอ ${rep.unmatched.length} คน (${rep.unmatched.slice(0, 3).map((u) => u.point).join(', ')}${rep.unmatched.length > 3 ? '…' : ''})` : '');
    toast(msg); console.log('import report', rep);
  } catch (err) { toast('นำเข้าไม่สำเร็จ: ' + err.message); }
  e.target.value = '';
};

load().catch((e) => toast('โหลดไม่สำเร็จ: ' + e.message));

// ---------- หลังงาน: มา/ไม่มา + ให้คะแนนอาสา 1–5 + ประวัติเดิม ----------
const thTime = (iso) => iso ? new Date(iso.replace(' ', 'T') + 'Z').toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' }) : '';
const ctBadge = (s) => (s.crew_type ? ` <span class="ctb ${s.crew_type}">${s.crew_type === 'kys' ? 'กยส.' : s.crew_type === 'medic' ? 'ทีมแพทย์' : 'Staff'}</span>` : '') + (s.crew_group ? ` <span class="ctb grp" title="${esc(s.crew_group)}">${esc(s.crew_group.split(/[ (]/)[0])}</span>` : '');
function payTiles(rows) {
  if (!rows.some((s) => 'pay_amount' in s)) return '';   // ไม่มีสิทธิ์ข้อมูลเงิน
  const sum = (arr) => arr.reduce((n, s) => n + (Number(s.pay_amount) || 0), 0), fmt = (n) => n.toLocaleString('th-TH');
  const cash = rows.filter((s) => s.paid_at && s.pay_method === 'cash'), tr = rows.filter((s) => s.paid_at && s.pay_method !== 'cash');
  const due = rows.filter((s) => !s.paid_at && (s.checked_at || ['checked_in', 'done'].includes(s.status)));
  return `<div class="tile good"><b>${fmt(sum(cash))}</b><span>💵 จ่ายสดแล้ว ${cash.length} คน</span></div><div class="tile good"><b>${fmt(sum(tr))}</b><span>💸 โอนแล้ว ${tr.length} คน</span></div><div class="tile ${due.length ? 'warn' : ''}"><b>${due.length}</b><span>มาทำงานแต่ยังไม่จ่าย</span></div>`;
}
function renderReview() {
  const rows = staff.filter((s) => s.team === 'volunteer' || s.source === 'self').filter((s) => !['cancelled', 'organizer_cancelled'].includes(s.status));
  $('#reviewCard').hidden = !rows.length; if (!rows.length) return;
  const came = rows.filter((s) => s.checked_at || ['checked_in', 'done'].includes(s.status)), noShow = rows.filter((s) => s.status === 'no_show');
  const scored = rows.filter((s) => s.score);
  const avg = scored.length ? (scored.reduce((n, s) => n + s.score, 0) / scored.length).toFixed(1) : '–';
  $('#reviewTiles').innerHTML = `<div class="tile"><b>${rows.length}</b><span>อาสาในงาน</span></div><div class="tile good"><b>${came.length}</b><span>มาทำงาน</span></div>
    <div class="tile ${noShow.length ? 'bad' : ''}"><b>${noShow.length}</b><span>ไม่มา</span></div><div class="tile"><b>${scored.length}/${rows.length}</b><span>ให้คะแนนแล้ว</span></div><div class="tile"><b>${avg}</b><span>คะแนนเฉลี่ย</span></div>${payTiles(rows)}`;
  $('#review tbody').innerHTML = rows.map((s) => {
    const hrs = s.checked_at && s.checkout_at ? (Date.parse(s.checkout_at.replace(' ', 'T') + 'Z') - Date.parse(s.checked_at.replace(' ', 'T') + 'Z')) / 3600e3 : null;
    const att = s.checked_at ? `<span class="st ok">เข้า ${thTime(s.checked_at)}${s.checkout_at ? ` · ออก ${thTime(s.checkout_at)}` : ''} น.</span>${hrs != null ? `<br><small class="muted">ทำงาน ${hrs.toFixed(1)} ชม.</small>` : '<br><small class="muted">ยังไม่เช็กเอาต์</small>'}` :
      `<select class="att"><option value="confirmed" ${s.status === 'confirmed' || s.status === 'pending' ? 'selected' : ''}>ยังไม่ระบุ</option><option value="done" ${s.status === 'done' ? 'selected' : ''}>มา</option><option value="no_show" ${s.status === 'no_show' ? 'selected' : ''}>ไม่มา</option>${s.status === 'cancelled_late' ? '<option value="cancelled_late" selected>ยกเลิกช้า</option>' : ''}</select>`;
    const hist = s.past_events || s.past_bad || s.past_avg ? `มา ${s.past_events} งาน${s.past_bad ? ` · <span class="st outside">ไม่มา/ยกเลิกช้า ${s.past_bad}</span>` : ''}${s.past_avg ? ` · เฉลี่ย ★ ${s.past_avg}` : ''}` : '<span class="muted">งานแรก</span>';
    return `<tr data-id="${s.id}"><td><b>${esc(s.name)}</b>${ctBadge(s)}<br><small class="muted num">${esc(s.phone || '')}</small></td><td>${esc(s.point_code ? s.point_code + ' · ' : '')}${esc(s.point_name || '—')}</td>
      <td>${att}</td><td><span class="stars" title="คลิกดาวเพื่อให้คะแนน คลิกซ้ำเพื่อล้าง">${[1, 2, 3, 4, 5].map((n) => `<button type="button" class="star ${s.score >= n ? 'on' : ''}" data-n="${n}">★</button>`).join('')}</span></td>
      <td><input class="snote" value="${esc(s.score_note || '')}" placeholder="เช่น ตรงเวลา ขยัน / มาสาย"></td><td class="small">${hist}</td>
      <td class="pay"><div class="payline"><input class="amt num" inputmode="decimal" value="${s.pay_amount ?? ''}" placeholder="บาท"><select class="paidsel" title="สถานะจ่าย"><option value="" ${!s.paid_at ? 'selected' : ''}>ยังไม่จ่าย</option><option value="transfer" ${s.paid_at && s.pay_method !== 'cash' ? 'selected' : ''}>💸 โอนแล้ว</option><option value="cash" ${s.paid_at && s.pay_method === 'cash' ? 'selected' : ''}>💵 จ่ายเงินสดแล้ว</option></select></div>
        <div class="payline small">${s.bank_account ? `${esc(s.bank_name || '')} ${esc(s.bank_account)}${s.bank_holder ? ` (${esc(s.bank_holder)})` : ''}` : '<span class="st outside">ยังไม่กรอกบัญชี</span>'}${s.has_bank_qr ? ` <a class="btn sm" href="/api/users/${s.user_id}/bank-qr" target="_blank" rel="noopener">📱 QR สแกนจ่าย</a>` : ''}</div>
        <div class="payline">${s.has_slip ? `<a class="btn sm" href="/api/assignments/${s.id}/slip" target="_blank">📎 สลิป</a><button class="btn sm slipdel" type="button" title="ลบสลิป">×</button>` : `<label class="btn sm">📎 แนบสลิป<input type="file" accept="image/*" class="slipfile" hidden></label>`}${s.paid_at ? `<small class="muted">${thTime(s.paid_at)} น. ${s.paid_at.slice(0, 10)}${s.paid_by ? ' · ' + esc(s.paid_by) : ''}</small>` : ''}</div></td></tr>`;
  }).join('');
  $('#review tbody').querySelectorAll('tr').forEach((tr) => {
    const s = staff.find((x) => x.id === +tr.dataset.id);
    tr.querySelectorAll('.star').forEach((b) => b.onclick = async () => { const n = +b.dataset.n; const score = s.score === n ? null : n;
      try { await api(`/api/assignments/${s.id}/score`, 'POST', { score, note: tr.querySelector('.snote').value }); s.score = score; renderReview(); } catch (e) { toast(e.message); } });
    const note = tr.querySelector('.snote'); note.onchange = async () => { try { await api(`/api/assignments/${s.id}/score`, 'POST', { score: s.score, note: note.value }); s.score_note = note.value; toast('บันทึกแล้ว'); } catch (e) { toast(e.message); } };
    const att = tr.querySelector('.att'); if (att) att.onchange = async () => { try { await api(`/api/assignments/${s.id}/status`, 'POST', { status: att.value }); s.status = att.value; renderReview(); } catch (e) { toast(e.message); } };
    // ค่าตอบแทน: ยอด / โอนแล้ว / สลิป
    const pay = async (body) => { try { const r = await api(`/api/assignments/${s.id}/pay`, 'POST', body); Object.assign(s, { pay_amount: r.pay_amount, paid_at: r.paid_at, pay_note: r.pay_note, pay_method: r.pay_method, paid_by: r.paid_by, has_slip: r.has_slip }); renderReview(); } catch (e) { toast(e.message); } };
    tr.querySelector('.amt').onchange = (e) => pay({ amount: e.target.value });
    tr.querySelector('.paidsel').onchange = (e) => pay(e.target.value ? { paid: true, method: e.target.value } : { paid: false });
    const sf = tr.querySelector('.slipfile'); if (sf) sf.onchange = async () => { const f = sf.files[0]; if (!f) return; toast('กำลังอัปโหลดสลิป…'); pay({ slip: await shrinkImage(f), paid: true }); };
    const sd = tr.querySelector('.slipdel'); if (sd) sd.onclick = () => { if (window.confirm('ลบสลิปนี้?')) pay({ slip: null }); };
  });
  $('#payoutCsv').href = `/api/events/${eventId}/payout.csv`; $('#cashDesk').href = `/e/${eventId}/pay`;
  $('#payApply').onclick = async () => { const v = parseFloat($('#payDefault').value); if (!v) return toast('ใส่ยอดก่อน');
    const ty = $('#payType').value; const targets = rows.filter((s) => (s.checked_at || ['checked_in', 'done'].includes(s.status)) && s.pay_amount == null && (!ty || s.crew_type === ty));
    if (!targets.length) return toast('ทุกคนที่มาทำงานมียอดแล้ว');
    if (!window.confirm(`ใส่ยอด ${v} บาท ให้ ${targets.length} คน${ty ? ` (${ty === 'kys' ? 'กยส.' : 'Staff'})` : ''} ที่มาทำงานและยังไม่มียอด?`)) return;
    for (const s of targets) { const r = await api(`/api/assignments/${s.id}/pay`, 'POST', { amount: v }); s.pay_amount = r.pay_amount; }
    renderReview(); toast(`ใส่ยอดแล้ว ${targets.length} คน`); };
}
// ย่อรูปสลิปก่อนส่ง (ด้านยาวสุด 1400px, jpeg) → data URL
function shrinkImage(file) {
  return new Promise((resolve, reject) => { const img = new Image(); const url = URL.createObjectURL(file);
    img.onload = () => { const k = Math.min(1, 1400 / Math.max(img.width, img.height)); const c = document.createElement('canvas'); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height); URL.revokeObjectURL(url); resolve(c.toDataURL('image/jpeg', .85)); };
    img.onerror = () => reject(new Error('อ่านรูปไม่ได้')); img.src = url; });
}
