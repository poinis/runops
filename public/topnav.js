// เมนูบนหน้าหลัก (งาน / อาสาสมัคร / ผู้ดูแลระบบ / บัญชี) ชุดเดียวทุกหน้า
// ใช้: <nav data-topnav="home|vol|admin|acct"></nav><script src="/topnav.js"></script>
// แสดงทันทีจากค่าที่จำไว้ (สิทธิ์ล่าสุด) แล้วอัปเดตเมื่อโหลด /api/account/me เสร็จ — ไม่เพิ่ม/ลดเมนูระหว่างโหลด
(function () {
  var nav = document.querySelector('nav[data-topnav]'); if (!nav) return;
  var active = nav.getAttribute('data-topnav'), KEY = 'runops-topnav';
  var cache = null; try { cache = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch (e) {}
  function render(s) {
    var a = function (key, id, href, text, show) { return '<a id="' + id + '" href="' + href + '"' + (key === active ? ' class="active"' : '') + (show ? '' : ' hidden') + '>' + text + '</a>'; };
    nav.innerHTML = a('home', 'homeLink', '/', 'งาน', true) + a('vol', 'volLink', '/volunteers', 'อาสาสมัคร', s.vol) + a('admin', 'adminLink', '/admin', 'ผู้ดูแลระบบ', s.sup)
      + a('acct', 'acctLink', '/account', 'บัญชี', true) + '<a href="#" id="' + (active === 'home' ? 'authLink' : 'logout') + '">ออกจากระบบ</a>';
    var out = nav.querySelector('#authLink, #logout');
    out.onclick = function (e) { e.preventDefault(); try { localStorage.removeItem(KEY); } catch (x) {} fetch('/api/logout').then(function () { location.href = '/login'; }); };
  }
  render(cache || { vol: true, sup: false });
  fetch('/api/account/me', { cache: 'no-store' }).then(function (r) { return r.ok ? r.json() : null; }).then(function (me) {
    if (!me) return;
    var p = me.perms || [], s = { sup: me.role === 'super', vol: me.role === 'super' || p.indexOf('pool.view') >= 0 || p.indexOf('pool.manage') >= 0 };
    try { localStorage.setItem(KEY, JSON.stringify(s)); } catch (e) {}
    var v = document.getElementById('volLink'), ad = document.getElementById('adminLink');
    if (v) v.hidden = !s.vol; if (ad) ad.hidden = !s.sup;
  }).catch(function () {});
})();
