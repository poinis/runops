'use strict';
// ระบบอาสาสมัครสมัครเอง: สมัคร (เลขบัตร+อีเมล) · login · ลืมรหัส (อีเมล) · เลือกงาน/ตำแหน่ง · ยกเลิก · สถิติ
// ติดตั้งจาก server.js: const vol = require('./volunteer')(ctx); vol.api(req, res, url)
const crypto = require('crypto');
const db = require('./db');
const pool = require('./pool');

module.exports = (ctx) => {
  const { json, fail, readJson, makeToken, verifyToken, cookies, ENV, normPhone } = ctx;
  const NID_SALT = ENV.NID_SALT || ENV.SESSION_SECRET || 'runops';
  const CONSENT_VERSION = '2026-11-02';   // เพิ่ม: ทีมอาสาบนแพลตฟอร์มเห็นชื่อ/เบอร์/ประวัติ เพื่อชวนร่วมงาน (2026-10-28: แชร์ให้บริษัทผู้จัด)   // เพิ่ม: แชร์ข้อมูลให้บริษัทผู้จัดของงานที่สมัคร
  const SHIRTS = ['XS', 'S', 'M', 'L', 'XL', '2XL', '3XL'];

  // ---------- เลขบัตรประชาชน ----------
  const nidClean = (s) => String(s || '').replace(/\D/g, '');
  function nidValid(n) {
    if (!/^\d{13}$/.test(n)) return false;
    let sum = 0; for (let i = 0; i < 12; i++) sum += Number(n[i]) * (13 - i);
    return (11 - (sum % 11)) % 10 === Number(n[12]);
  }
  const nidHash = (n) => crypto.createHash('sha256').update(NID_SALT + ':' + n).digest('hex');
  const hashPw = (pw) => { const salt = crypto.randomBytes(16); return salt.toString('hex') + ':' + crypto.scryptSync(pw, salt, 64).toString('hex'); };
  const checkPw = (pw, stored) => { if (!stored || !stored.includes(':')) return false; const [s, h] = stored.split(':'); const d = crypto.scryptSync(String(pw || ''), Buffer.from(s, 'hex'), 64); const k = Buffer.from(h, 'hex'); return d.length === k.length && crypto.timingSafeEqual(d, k); };
  const emailOk = (e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(e || ''));

  // ---------- queries ----------
  const q = {
    byNid: db.prepare('SELECT * FROM users WHERE nid_hash = ?'),
    byEmail: db.prepare('SELECT * FROM users WHERE lower(email) = lower(?) AND password_hash IS NOT NULL LIMIT 1'),
    byReset: db.prepare("SELECT * FROM users WHERE reset_token = ? AND reset_expires > datetime('now')"),
    user: db.prepare('SELECT * FROM users WHERE id = ?'),
    insUser: db.prepare('INSERT INTO users (name,phone,email,team,nid_hash,nid_last4,password_hash,birth_year,shirt_size,emergency_name,emergency_phone,consent_at,consent_version) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)'),
    claimUser: db.prepare('UPDATE users SET nid_hash=?,nid_last4=?,password_hash=?,email=?,phone=?,birth_year=?,shirt_size=?,emergency_name=?,emergency_phone=?,consent_at=datetime(\'now\'),consent_version=? WHERE id=?'),
    updProfile: db.prepare('UPDATE users SET name=?,phone=?,email=?,birth_year=?,shirt_size=?,emergency_name=?,emergency_phone=? WHERE id=?'),
    updBank: db.prepare('UPDATE users SET bank_name=?,bank_account=?,bank_holder=? WHERE id=?'),
    setPw: db.prepare('UPDATE users SET password_hash=?, reset_token=NULL, reset_expires=NULL WHERE id=?'),
    setReset: db.prepare("UPDATE users SET reset_token=?, reset_expires=datetime('now', '+1 hour') WHERE id=?"),
    touchLogin: db.prepare("UPDATE users SET last_login=datetime('now') WHERE id=?"),
    byLine: db.prepare('SELECT * FROM users WHERE line_user_id = ?'),
    setLine: db.prepare("UPDATE users SET line_user_id=?, line_name=?, line_picture=?, line_friend=?, line_linked_at=COALESCE(line_linked_at, datetime('now')) WHERE id=?"),
    updLineProfile: db.prepare('UPDATE users SET line_name=?, line_picture=?, line_friend=COALESCE(?, line_friend) WHERE id=?'),
    openEvents: db.prepare(`SELECT e.id, e.name, e.date, e.venue, e.volunteer_note, e.volunteer_pay, e.cancel_hours, e.checkin_open, e.checkin_close,
        (SELECT COUNT(*) FROM points p WHERE p.event_id = e.id AND p.open_volunteer = 1) AS n_positions,
        (SELECT COALESCE(SUM(need_count),0) FROM points p WHERE p.event_id = e.id AND p.open_volunteer = 1) AS need
      FROM events e WHERE e.volunteer_open = 1 AND e.status IN ('draft','open') AND (e.date IS NULL OR e.date >= date('now','localtime','-1 day')) ORDER BY e.date`),
    event: db.prepare('SELECT * FROM events WHERE id = ?'),
    positions: db.prepare(`SELECT p.id, p.code, p.name, p.kind, p.km_mark, p.shift_start, p.shift_end, p.need_count, p.note,
        (SELECT COUNT(*) FROM assignments a WHERE a.point_id = p.id AND a.status IN ('confirmed','checked_in','done')) AS taken
      FROM points p WHERE p.event_id = ? AND p.open_volunteer = 1 ORDER BY p.sort, p.km_mark, p.id`),
    myAssign: db.prepare('SELECT * FROM assignments WHERE event_id = ? AND user_id = ?'),
    insAssign: db.prepare("INSERT INTO assignments (event_id,user_id,point_id,team,role,status,source,applied_at) VALUES (?,?,?,'volunteer','staff',?,'self',datetime('now'))"),
    reopen: db.prepare("UPDATE assignments SET point_id=?, status=?, source='self', applied_at=datetime('now'), approved_at=NULL, cancelled_at=NULL, cancel_reason=NULL WHERE id=?"),
    setPrefs: db.prepare('INSERT INTO assignment_prefs (assignment_id, point_id, rank) VALUES (?,?,?)'),
    delPrefs: db.prepare('DELETE FROM assignment_prefs WHERE assignment_id = ?'),
    prefs: db.prepare('SELECT ap.rank, p.id, p.code, p.name FROM assignment_prefs ap JOIN points p ON p.id = ap.point_id WHERE ap.assignment_id = ? ORDER BY ap.rank'),
    point: db.prepare('SELECT * FROM points WHERE id = ?'),
    approveAssign: db.prepare("UPDATE assignments SET point_id=?, status='confirmed', approved_at=datetime('now') WHERE id=?"),
    cancelAssign: db.prepare("UPDATE assignments SET status=?, cancelled_at=datetime('now'), cancel_reason=? WHERE id=?"),
    mine: db.prepare(`SELECT a.id, a.event_id, a.point_id, a.status, a.source, a.applied_at, a.approved_at, a.cancelled_at, a.pay_amount, a.paid_at, a.pay_method, a.pay_slip IS NOT NULL AS has_slip,
        e.name AS event_name, e.date, e.venue, e.cancel_hours, e.checkin_open, e.checkin_close, e.status AS event_status, e.meet_lng, e.meet_lat, e.meet_time, e.meet_note,
        p.code AS point_code, p.name AS point_name, p.kind, p.shift_start, p.shift_end, p.lat, p.lng,
        (SELECT at FROM checkins c WHERE c.assignment_id = a.id ORDER BY c.id LIMIT 1) AS first_checkin
      FROM assignments a JOIN events e ON e.id = a.event_id LEFT JOIN points p ON p.id = a.point_id
      WHERE a.user_id = ? ORDER BY e.date DESC, a.id DESC`),
  };

  // รูปโปรไฟล์: data/photos/avatars/u<id>-<ts>.jpg (ลบไฟล์เก่า)
  const fs = require('fs'), path = require('path');
  function setAvatar(uid, dataUrl) {
    const old = q.user.get(uid).avatar;
    const rel = ctx.savePhoto(dataUrl, 'avatars', `u${uid}-${Date.now()}`); if (!rel) throw new Error('รูปไม่ถูกต้อง (ใช้ JPG/PNG)');
    db.prepare('UPDATE users SET avatar = ? WHERE id = ?').run(rel, uid);
    if (old && old !== rel) { try { fs.unlinkSync(path.join(__dirname, 'data', 'photos', old)); } catch {} }
  }
  // ไฟล์รูปของผู้ใช้ (QR รับเงิน ฯลฯ): data/photos/<dir>/u<id>-<ts>.jpg · null = ลบ
  function setFile(uid, col, dir, dataUrl) {
    const old = q.user.get(uid)[col]; let rel = null;
    if (dataUrl) { rel = ctx.savePhoto(dataUrl, dir, `u${uid}-${Date.now()}`); if (!rel) throw new Error('รูปไม่ถูกต้อง (ใช้ JPG/PNG)'); }
    db.prepare(`UPDATE users SET ${col} = ? WHERE id = ?`).run(rel, uid);
    if (old && old !== rel) { try { fs.unlinkSync(path.join(__dirname, 'data', 'photos', old)); } catch {} }
  }
  // ---------- เส้นตาย/สถิติ ----------
  // เวลารายงานตัว (UTC ms) = วันงาน + เวลาเข้าของจุด หรือเวลาเปิดเช็กอิน (เวลาไทย)
  function reportTime(a) {
    const hm = a.shift_start || a.checkin_open; if (!a.date || !hm) return null;
    return Date.parse(`${a.date}T${hm}:00+07:00`);
  }
  function cancelDeadline(a) { const t = reportTime(a); return t == null ? null : t - (a.cancel_hours ?? 48) * 3600e3; }
  function stats(rows) {
    const done = rows.filter((a) => ['checked_in', 'done'].includes(a.status));
    let onTime = 0, late = 0;
    for (const a of done) { const t = reportTime(a); if (!a.first_checkin || t == null) continue; const at = Date.parse(a.first_checkin.replace(' ', 'T') + 'Z'); if (at <= t + 5 * 60e3) onTime++; else late++; }
    const kinds = {}; for (const a of done) if (a.kind) kinds[a.kind] = (kinds[a.kind] || 0) + 1;
    return { events: done.length, on_time: onTime, late, cancelled_late: rows.filter((a) => a.status === 'cancelled_late').length, no_show: rows.filter((a) => a.status === 'no_show').length, kinds };
  }
  const publicUser = (u) => ({ id: u.id, name: u.name, phone: u.phone, email: u.email, nid_last4: u.nid_last4, birth_year: u.birth_year, shirt_size: u.shirt_size, emergency_name: u.emergency_name, emergency_phone: u.emergency_phone, consent_at: u.consent_at, bank_name: u.bank_name, bank_account: u.bank_account, bank_holder: u.bank_holder, line_linked: !!u.line_user_id, line_name: u.line_name, line_picture: u.line_picture, line_friend: u.line_friend == null ? null : !!u.line_friend, consent_version: u.consent_version, consent_current: CONSENT_VERSION, avatar_url: u.avatar ? '/api/v/me/avatar?' + u.avatar : (u.line_picture || null), has_avatar: !!u.avatar, bank_qr_url: u.bank_qr ? '/api/v/me/bank-qr?' + u.bank_qr : null });

  // ---------- auth ----------
  const me = (req) => { const t = verifyToken(cookies(req).ro_vol || ''); return t && t.k === 'vol' ? q.user.get(t.u) : null; };
  const setCookie = (res, req, token, days) => `ro_vol=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${days * 86400}${req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : ''}`;
  const attempts = new Map();

  // ---------- อีเมล (Resend) ----------
  async function sendMail(to, subject, html) {
    if (!ENV.RESEND_API_KEY) throw new Error('ระบบยังไม่ได้ตั้งค่าส่งอีเมล');
    const r = await fetch('https://api.resend.com/emails', { method: 'POST', headers: { Authorization: 'Bearer ' + ENV.RESEND_API_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: ENV.MAIL_FROM || 'RunOps <runops@example.com>', to: [to], subject, html }) });
    if (!r.ok) throw new Error('ส่งอีเมลไม่สำเร็จ (' + r.status + ')');
  }

  // ---------- LINE Login (ให้สมัคร/เข้าระบบด้วย LINE + ชวนเพิ่มเพื่อน OA ผ่าน bot_prompt) ----------
  // ต้องเป็น LINE Login channel ใต้ provider เดียวกับ OA (3210) และตั้ง Linked OA ไว้ ถึงจะขึ้นหน้าชวนเพิ่มเพื่อน
  const E = (k) => ENV[k] || process.env[k] || '';
  const LINE = { id: E('LINE_LOGIN_CHANNEL_ID'), secret: E('LINE_LOGIN_CHANNEL_SECRET'), oa: E('LINE_OA_ID') || '@022qzouf' };
  const LINE_FAKE = E('LINE_FAKE') === '1';   // ทดสอบในเครื่องเท่านั้น: code รูปแบบ fake:<sub>:<ชื่อ> ข้ามการคุยกับ LINE
  const lineOn = () => !!(LINE.id && LINE.secret);
  const BASE = () => ENV.BASE_URL || 'http://localhost:3110';
  const secure = (req) => req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
  const redirect = (res, loc, setCookies = []) => { res.writeHead(302, { Location: loc, 'Set-Cookie': setCookies, 'Cache-Control': 'no-store' }); res.end(); };
  const linePending = (req) => { const t = verifyToken(cookies(req).ro_line || ''); return t && t.k === 'lpend' ? t : null; };
  async function lineProfile(code) {
    if (LINE_FAKE && code.startsWith('fake:')) { const [, sub, name] = code.split(':'); return { sub, name: decodeURIComponent(name || 'ทดสอบ LINE'), picture: null, friend: 0 }; }
    const tok = await fetch('https://api.line.me/oauth2/v2.1/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: BASE() + '/api/v/line/callback', client_id: LINE.id, client_secret: LINE.secret }) }).then((r) => r.json());
    if (!tok.id_token) throw new Error('LINE token: ' + (tok.error_description || tok.error || 'ไม่ได้รับ id_token'));
    const idt = await fetch('https://api.line.me/oauth2/v2.1/verify', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ id_token: tok.id_token, client_id: LINE.id }) }).then((r) => r.json());
    if (!idt.sub) throw new Error('LINE verify: ' + (idt.error_description || idt.error || 'ไม่ผ่าน'));
    let friend = null;
    try { const f = await fetch('https://api.line.me/friendship/v1/status', { headers: { Authorization: 'Bearer ' + tok.access_token } }).then((r) => r.json()); if (typeof f.friendFlag === 'boolean') friend = f.friendFlag ? 1 : 0; } catch {}
    return { sub: idt.sub, name: String(idt.name || '').slice(0, 100), picture: String(idt.picture || '').slice(0, 500) || null, friend };
  }

  async function api(req, res, url) {
    const p = url.pathname, m = (re) => p.match(re); let r;

    if (p === '/api/v/line/config') return json(res, 200, { enabled: lineOn(), oa: LINE.oa, add_url: `https://line.me/R/ti/p/${encodeURIComponent(LINE.oa)}` });
    if (p === '/api/v/line/pending') { const lp = linePending(req); return json(res, 200, lp ? { name: lp.name, picture: lp.picture } : null); }
    if (p === '/api/v/line/start' && req.method === 'GET') {
      if (!lineOn()) return redirect(res, '/v#login');
      const state = crypto.randomBytes(12).toString('base64url'), mode = url.searchParams.get('mode') === 'link' ? 'link' : 'login';
      const q2 = new URLSearchParams({ response_type: 'code', client_id: LINE.id, redirect_uri: BASE() + '/api/v/line/callback', state, scope: 'profile openid', bot_prompt: 'aggressive', nonce: crypto.randomBytes(8).toString('hex') });
      return redirect(res, 'https://access.line.me/oauth2/v2.1/authorize?' + q2, [`ro_lstate=${makeToken({ k: 'lstate', s: state, m: mode }, 1 / 96)}; Path=/api/v/line; HttpOnly; SameSite=Lax; Max-Age=900${secure(req)}`]);
    }
    if (p === '/api/v/line/callback' && req.method === 'GET') {
      const st = verifyToken(cookies(req).ro_lstate || ''); const clear = `ro_lstate=; Path=/api/v/line; Max-Age=0`;
      if (url.searchParams.get('error') || !url.searchParams.get('code')) return redirect(res, '/v#login', [clear]);
      if (!st || st.k !== 'lstate' || st.s !== url.searchParams.get('state')) return redirect(res, '/v#login', [clear]);
      let lp; try { lp = await lineProfile(url.searchParams.get('code')); } catch (e) { console.error('LINE login:', e.message); return redirect(res, '/v#login', [clear]); }
      const found = q.byLine.get(lp.sub), cur = me(req);
      const login = (uid, hash) => { q.touchLogin.run(uid); return redirect(res, '/v' + hash, [clear, setCookie(res, req, makeToken({ k: 'vol', u: uid }, 30), 30), 'ro_line=; Path=/; Max-Age=0']); };
      if (found) { q.updLineProfile.run(lp.name, lp.picture, lp.friend, found.id); return login(found.id, cur && cur.id !== found.id ? '#profile' : '#home'); }
      if (cur) { q.setLine.run(lp.sub, lp.name, lp.picture, lp.friend, cur.id); return login(cur.id, '#profile'); }   // เข้าระบบอยู่แล้ว → ผูก LINE กับบัญชีนี้
      // ยังไม่มีบัญชี → จำโปรไฟล์ LINE ไว้ 30 นาที แล้วให้กรอกข้อมูลที่เหลือ (เลขบัตร เบอร์ ฯลฯ)
      return redirect(res, '/v#register', [clear, `ro_line=${makeToken({ k: 'lpend', sub: lp.sub, name: lp.name, picture: lp.picture, friend: lp.friend }, 1 / 48)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=1800${secure(req)}`]);
    }


    if (p === '/api/v/register' && req.method === 'POST') {
      const b = await readJson(req);
      const nid = nidClean(b.nid); if (!nidValid(nid)) return fail(res, 400, 'เลขบัตรประชาชนไม่ถูกต้อง (13 หลัก)');
      const name = String(b.name || '').trim(); if (name.length < 3) return fail(res, 400, 'กรอกชื่อ-นามสกุล');
      const lp = linePending(req);   // สมัครด้วย LINE: อีเมลและรหัสผ่านไม่บังคับ (เข้าระบบด้วย LINE)
      if (!lp && lineOn()) return fail(res, 400, 'สมัครด้วย LINE เท่านั้น — กดปุ่ม "สมัครด้วย LINE"');   // 2026-11-21 บังคับ LINE
      if (lp && q.byLine.get(lp.sub)) return fail(res, 409, 'LINE นี้สมัครไว้แล้ว กดเข้าสู่ระบบด้วย LINE');
      if ((!lp || b.email) && !emailOk(b.email)) return fail(res, 400, 'อีเมลไม่ถูกต้อง (ใช้รีเซ็ตรหัสผ่าน)');
      const phone = normPhone(b.phone); if (!phone || phone.length < 9) return fail(res, 400, 'เบอร์โทรไม่ถูกต้อง');
      if ((!lp || b.password) && String(b.password || '').length < 6) return fail(res, 400, 'รหัสผ่านอย่างน้อย 6 ตัว');
      if (!b.password) b.password = crypto.randomBytes(18).toString('hex');   // บัญชี LINE ล้วน: ตั้งรหัสสุ่ม (ตั้งเองทีหลังได้ในโปรไฟล์)
      b.email = String(b.email || '').trim();
      if (!b.consent) return fail(res, 400, 'กรุณายอมรับการเก็บข้อมูลส่วนบุคคล');
      if (!b.avatar && !(lp && lp.picture)) return fail(res, 400, 'ใส่รูปโปรไฟล์ (เห็นหน้าชัด ใช้ให้ผู้จัดจำได้)');
      const h = nidHash(nid);
      if (q.byNid.get(h)) return fail(res, 409, lp ? 'เลขบัตรนี้สมัครไว้แล้ว เข้าสู่ระบบด้วยเลขบัตรก่อน แล้วกด "เชื่อมบัญชี LINE" ในโปรไฟล์' : 'เลขบัตรนี้สมัครไว้แล้ว กดเข้าสู่ระบบหรือลืมรหัสผ่าน');
      const birth = parseInt(b.birth_year, 10) || null, shirt = SHIRTS.includes(b.shirt_size) ? b.shirt_size : null;
      // ถ้าผู้จัดเคยนำเข้าชื่อ+เบอร์นี้ไว้ ให้ผูกบัญชีกับคนเดิม (ประวัติไม่หาย)
      let u = db.prepare("SELECT * FROM users WHERE name = ? AND phone = ? AND password_hash IS NULL AND nid_hash IS NULL LIMIT 1").get(name, phone);
      if (u) q.claimUser.run(h, nid.slice(-4), hashPw(b.password), b.email || null, phone, birth, shirt, b.emergency_name || null, normPhone(b.emergency_phone), CONSENT_VERSION, u.id);
      else u = q.user.get(Number(q.insUser.run(name, phone, b.email || null, 'volunteer', h, nid.slice(-4), hashPw(b.password), birth, shirt, b.emergency_name || null, normPhone(b.emergency_phone), new Date().toISOString().slice(0, 19).replace('T', ' '), CONSENT_VERSION).lastInsertRowid));
      if (lp) q.setLine.run(lp.sub, lp.name, lp.picture, lp.friend ?? null, u.id);
      if (b.avatar) { try { setAvatar(u.id, b.avatar); } catch (e) { return fail(res, 400, e.message); } }
      const token = makeToken({ k: 'vol', u: u.id }, 30);
      res.writeHead(201, { 'Content-Type': 'application/json; charset=utf-8', 'Set-Cookie': [setCookie(res, req, token, 30), ...(lp ? ['ro_line=; Path=/; Max-Age=0'] : [])] });
      return res.end(JSON.stringify({ ok: true, user: publicUser(q.user.get(u.id)) }));
    }
    if (p === '/api/v/login' && req.method === 'POST') {
      const ip = req.socket.remoteAddress || '?'; const la = attempts.get(ip) || { n: 0, until: 0 };
      if (la.until > Date.now()) return fail(res, 429, 'ผิดหลายครั้ง รอ 10 นาที');
      const b = await readJson(req); const nid = nidClean(b.nid);
      const u = nid.length === 13 ? q.byNid.get(nidHash(nid)) : null;
      if (!u || !checkPw(b.password, u.password_hash)) { la.n++; if (la.n >= 5) { la.n = 0; la.until = Date.now() + 10 * 60e3; } attempts.set(ip, la); return fail(res, 401, 'เลขบัตรหรือรหัสผ่านไม่ถูกต้อง'); }
      attempts.delete(ip); q.touchLogin.run(u.id);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Set-Cookie': setCookie(res, req, makeToken({ k: 'vol', u: u.id }, 30), 30) });
      return res.end(JSON.stringify({ ok: true, user: publicUser(u) }));
    }
    if (p === '/api/v/logout') { res.writeHead(200, { 'Content-Type': 'application/json', 'Set-Cookie': 'ro_vol=; Path=/; Max-Age=0' }); return res.end('{"ok":true}'); }
    if (p === '/api/v/forgot' && req.method === 'POST') {
      const b = await readJson(req);
      const u = emailOk(b.email) ? q.byEmail.get(b.email.trim()) : null;
      // ตอบเหมือนกันเสมอ ไม่บอกว่ามีอีเมลนี้ไหม
      if (u) {
        const tok = crypto.randomBytes(24).toString('base64url'); q.setReset.run(tok, u.id);
        const link = `${ENV.BASE_URL || 'http://localhost:3110'}/v?reset=${tok}`;
        try { await sendMail(u.email, 'RunOps · ตั้งรหัสผ่านใหม่', `<p>สวัสดีคุณ ${u.name}</p><p>กดลิงก์นี้เพื่อตั้งรหัสผ่านใหม่ (ใช้ได้ 1 ชั่วโมง):</p><p><a href="${link}">${link}</a></p><p>ถ้าไม่ได้ขอ ไม่ต้องทำอะไร</p>`); }
        catch (e) { return fail(res, 503, e.message); }
      }
      return json(res, 200, { ok: true, message: 'ถ้าอีเมลนี้มีในระบบ จะได้รับลิงก์ตั้งรหัสใหม่ภายในไม่กี่นาที' });
    }
    if (p === '/api/v/reset' && req.method === 'POST') {
      const b = await readJson(req); const u = q.byReset.get(String(b.token || ''));
      if (!u) return fail(res, 400, 'ลิงก์หมดอายุหรือไม่ถูกต้อง ขอใหม่อีกครั้ง');
      if (String(b.password || '').length < 6) return fail(res, 400, 'รหัสผ่านอย่างน้อย 6 ตัว');
      q.setPw.run(hashPw(b.password), u.id);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Set-Cookie': setCookie(res, req, makeToken({ k: 'vol', u: u.id }, 30), 30) });
      return res.end(JSON.stringify({ ok: true }));
    }
    if (p === '/api/v/events' && req.method === 'GET') {
      // + งานที่เปิดลงทะเบียนหน้างาน (/j/<id>, crew.js) — กดแล้วไปหน้า /j ไม่ใช่สมัครผ่านระบบนี้ (เฉพาะงานที่ไม่ใช่ร่าง)
      let crew = [];
      try { crew = db.prepare(`SELECT e.id, e.name, e.date, e.venue, 1 AS crew, '/j/' || e.id AS url,
          (SELECT COUNT(*) FROM points p WHERE p.event_id = e.id AND p.team = 'volunteer') AS n_positions,
          (SELECT COALESCE(SUM(need_count),0) FROM points p WHERE p.event_id = e.id AND p.team = 'volunteer') AS need
        FROM events e JOIN crew_events c ON c.event_id = e.id WHERE c.open = 1 AND e.status IN ('open','live')
          AND (e.date IS NULL OR e.date >= date('now','localtime')) ORDER BY e.date`).all(); } catch { crew = []; }
      const seen = new Set(crew.map((e) => e.id));
      return json(res, 200, [...crew, ...q.openEvents.all().filter((e) => !seen.has(e.id))].sort((a, b) => String(a.date || '').localeCompare(String(b.date || ''))));
    }
    if ((r = m(/^\/api\/v\/events\/(\d+)$/)) && req.method === 'GET') {
      const ev = q.event.get(Number(r[1])); if (!ev || !ev.volunteer_open) return fail(res, 404, 'งานนี้ไม่เปิดรับอาสา');
      const u = me(req); const mine = u ? q.myAssign.get(ev.id, u.id) : null;
      return json(res, 200, { event: { id: ev.id, name: ev.name, date: ev.date, venue: ev.venue, volunteer_note: ev.volunteer_note, volunteer_pay: ev.volunteer_pay, cancel_hours: ev.cancel_hours, auto_approve: !!ev.auto_approve, checkin_open: ev.checkin_open, checkin_close: ev.checkin_close, meet_lng: ev.meet_lng, meet_lat: ev.meet_lat, meet_time: ev.meet_time, meet_note: ev.meet_note },
        positions: q.positions.all(ev.id), mine: mine ? { ...mine, prefs: q.prefs.all(mine.id) } : null });
    }

    // ---- ต้อง login ----
    const u = me(req); if (!u) return fail(res, 401, 'กรุณาเข้าสู่ระบบอาสาสมัคร');
    if (p === '/api/v/me' && req.method === 'GET') {
      const rows = q.mine.all(u.id).map((a) => ({ ...a, deadline: cancelDeadline(a), report_at: reportTime(a), prefs: q.prefs.all(a.id) }));
      return json(res, 200, { user: publicUser(u), assignments: rows, stats: stats(rows), now: Date.now() });
    }
    // เช็กอินกดครั้งเดียว: ได้ token จุดของตำแหน่งตัวเอง (เหมือนพิมพ์รหัสจุด) + เลือกชื่อให้เลย
    if ((r = m(/^\/api\/v\/assignments\/(\d+)\/checkin-session$/)) && req.method === 'POST') {
      const a = db.prepare('SELECT * FROM assignments WHERE id = ?').get(Number(r[1]));
      if (!a || a.user_id !== u.id) return fail(res, 404, 'ไม่พบงานของคุณ');
      if (!['confirmed', 'checked_in', 'done'].includes(a.status)) return fail(res, 400, 'ตำแหน่งนี้ยังไม่ได้รับการยืนยันจากผู้จัด');
      if (a.source === 'walkup') return fail(res, 400, `งานนี้เช็กอินที่หน้า /j/${a.event_id}`);   // หน้า /c ให้เลือกชื่อคนอื่นได้ → ลงทะเบียนหน้างานใช้ /j เท่านั้น
      if (!a.point_id) return fail(res, 400, 'ผู้จัดยังไม่ได้ลงจุดให้คุณ');
      const b = await readJson(req);
      return json(res, 200, { token: makeToken({ k: 'point', e: a.event_id, p: a.point_id, d: String(b.device || '').slice(0, 64) }), assignment_id: a.id, event_id: a.event_id });
    }
    if (p === '/api/v/consent' && req.method === 'POST') { db.prepare("UPDATE users SET consent_at = datetime('now'), consent_version = ? WHERE id = ?").run(CONSENT_VERSION, u.id); return json(res, 200, { ok: true, user: publicUser(q.user.get(u.id)) }); }
    if (p === '/api/v/me/bank-qr' && req.method === 'GET') { const x = q.user.get(u.id); return x.bank_qr ? ctx.sendPhoto(res, x.bank_qr) : fail(res, 404, 'ไม่มี QR'); }
    if (p === '/api/v/me/avatar' && req.method === 'GET') { const x = q.user.get(u.id); return x.avatar ? ctx.sendPhoto(res, x.avatar) : fail(res, 404, 'ไม่มีรูป'); }
    if (p === '/api/v/me' && req.method === 'PUT') {
      const b = await readJson(req);
      const name = String(b.name ?? u.name).trim() || u.name; const phone = b.phone !== undefined ? normPhone(b.phone) : u.phone;
      if (b.email !== undefined && String(b.email).trim() && !emailOk(b.email)) return fail(res, 400, 'อีเมลไม่ถูกต้อง');
      q.updProfile.run(name, phone, b.email !== undefined ? (String(b.email).trim() || null) : u.email, parseInt(b.birth_year ?? u.birth_year, 10) || null, SHIRTS.includes(b.shirt_size) ? b.shirt_size : u.shirt_size, b.emergency_name ?? u.emergency_name, b.emergency_phone !== undefined ? normPhone(b.emergency_phone) : u.emergency_phone, u.id);
      if (b.bank_name !== undefined || b.bank_account !== undefined || b.bank_holder !== undefined) q.updBank.run(String(b.bank_name ?? u.bank_name ?? '').trim().slice(0, 60) || null, String(b.bank_account ?? u.bank_account ?? '').replace(/[^0-9-]/g, '').slice(0, 30) || null, String(b.bank_holder ?? u.bank_holder ?? '').trim().slice(0, 100) || null, u.id);
      if (b.avatar) { try { setAvatar(u.id, b.avatar); } catch (e) { return fail(res, 400, e.message); } }
      if (b.bank_qr) { try { setFile(u.id, 'bank_qr', 'bankqr', b.bank_qr); } catch (e) { return fail(res, 400, e.message); } }
      if (b.bank_qr_remove) setFile(u.id, 'bank_qr', 'bankqr', null);
      if (b.password) { if (String(b.password).length < 6) return fail(res, 400, 'รหัสผ่านอย่างน้อย 6 ตัว'); q.setPw.run(hashPw(b.password), u.id); }
      return json(res, 200, { ok: true, user: publicUser(q.user.get(u.id)) });
    }
    if ((r = m(/^\/api\/v\/assignments\/(\d+)\/slip$/)) && req.method === 'GET') {   // สลิปของตัวเอง
      const a = db.prepare('SELECT user_id, pay_slip FROM assignments WHERE id = ?').get(Number(r[1]));
      if (!a || a.user_id !== u.id || !a.pay_slip) return fail(res, 404, 'ไม่มีสลิป');
      return ctx.sendPhoto(res, a.pay_slip);
    }
    if ((r = m(/^\/api\/v\/events\/(\d+)\/apply$/)) && req.method === 'POST') {
      const ev = q.event.get(Number(r[1])); if (!ev || !ev.volunteer_open) return fail(res, 404, 'งานนี้ไม่เปิดรับอาสา');
      const b = await readJson(req);
      const prefs = [...new Set((b.prefs || []).map(Number))].slice(0, 3).map((id) => q.point.get(id)).filter((pt) => pt && pt.event_id === ev.id && pt.open_volunteer);
      if (!prefs.length) return fail(res, 400, 'เลือกตำแหน่งอย่างน้อย 1');
      const existing = q.myAssign.get(ev.id, u.id);
      if (existing && ['pending', 'confirmed', 'checked_in', 'done'].includes(existing.status)) return fail(res, 409, 'คุณสมัครงานนี้แล้ว');
      // คลังอาสาของบริษัท: ไม่รับ = สมัครไม่ได้ · ยังไม่เคยอนุมัติ = รอผู้จัดอนุมัติครั้งแรก · อนุมัติแล้ว + งานเปิดอนุมัติอัตโนมัติ = ลงตำแหน่งแรกที่ว่าง
      const poolSt = pool.statusIn(pool.orgOfEvent(ev.id), u.id);
      if (poolSt === 'rejected') return fail(res, 403, 'ยังสมัครงานของผู้จัดรายนี้ไม่ได้ ติดต่อผู้จัดงาน');
      let point = null, status = 'pending';
      if (ev.auto_approve && poolSt === 'approved') { const pos = q.positions.all(ev.id); for (const pt of prefs) { const row = pos.find((x) => x.id === pt.id); if (row && row.taken < row.need_count) { point = pt; break; } } status = point ? 'confirmed' : 'pending'; }
      let id;
      if (existing) { q.reopen.run(point ? point.id : null, status, existing.id); id = existing.id; q.delPrefs.run(id); }
      else id = Number(q.insAssign.run(ev.id, u.id, point ? point.id : null, status).lastInsertRowid);
      if (status === 'confirmed') db.prepare("UPDATE assignments SET approved_at=datetime('now') WHERE id=?").run(id);
      prefs.forEach((pt, i) => q.setPrefs.run(id, pt.id, i + 1));
      pool.ensure(ev.id, u.id, false);
      return json(res, 201, { ok: true, status, first_time: poolSt !== 'approved', point: point ? { id: point.id, code: point.code, name: point.name } : null });
    }
    if ((r = m(/^\/api\/v\/assignments\/(\d+)\/cancel$/)) && req.method === 'POST') {
      const a = q.mine.all(u.id).find((x) => x.id === Number(r[1])); if (!a) return fail(res, 404, 'ไม่พบรายการ');
      if (!['pending', 'confirmed'].includes(a.status)) return fail(res, 400, 'รายการนี้ยกเลิกไม่ได้แล้ว');
      const b = await readJson(req); const dl = cancelDeadline(a);
      const late = dl != null && Date.now() > dl && a.status === 'confirmed';
      q.cancelAssign.run(late ? 'cancelled_late' : 'cancelled', String(b.reason || '').slice(0, 200) || null, a.id);
      return json(res, 200, { ok: true, late });
    }
    return fail(res, 404, 'not found');
  }

  // ---------- ฝั่งผู้จัด (เรียกจาก server.js หลังตรวจ admin แล้ว) ----------
  const applications = db.prepare(`SELECT a.id, a.status, a.applied_at, a.point_id, u.id AS user_id, u.name, u.phone, u.shirt_size, u.nid_last4, CASE WHEN u.avatar IS NOT NULL THEN '/api/users/' || u.id || '/avatar?' || u.avatar ELSE u.line_picture END AS avatar_url,
      (SELECT COUNT(*) FROM assignments x WHERE x.user_id = u.id AND x.status IN ('checked_in','done')) AS past_events,
      (SELECT COUNT(*) FROM assignments x WHERE x.user_id = u.id AND x.status IN ('no_show','cancelled_late')) AS past_bad
    FROM assignments a JOIN users u ON u.id = a.user_id WHERE a.event_id = ? AND a.source = 'self' AND a.status IN ('pending','cancelled','cancelled_late') ORDER BY a.status = 'pending' DESC, a.applied_at`);
  function listApplications(eventId) { return applications.all(eventId).map((a) => ({ ...a, prefs: q.prefs.all(a.id) })); }
  function approve(aid, pointId) { const pt = q.point.get(pointId); if (!pt) throw new Error('ไม่พบจุด'); q.approveAssign.run(pt.id, aid); }
  function reject(aid, reason) { q.cancelAssign.run('organizer_cancelled', reason || null, aid); }

  return { api, listApplications, approve, reject, nidValid };
};
