// เมนูบนของทุกหน้าในงาน (ชุดเดียว ลำดับเดียว ขึ้นครบทันที ไม่เพิ่ม/ลดตอนโหลด)
// ใช้: <nav data-evnav="team"></nav><script src="/evnav.js"></script>  (key: map | team | ctl | plan | supply | print | pres | med | report)
// id ของแต่ละลิงก์คงเดิม (navMap, navTeam, ...) หน้าที่มีโหมดดูอย่างเดียวยังซ่อนเองได้
(function () {
  var nav = document.querySelector('nav[data-evnav]'); if (!nav) return;
  var active = nav.getAttribute('data-evnav');
  var m = location.pathname.match(/^\/(?:e|ems\/admin|crew)\/(\d+)/), id = m ? m[1] : null;
  var kind = null; try { kind = id && localStorage.getItem('evkind-' + id); } catch (e) {}
  var FULL_ONLY = { plan: 1, supply: 1, print: 1, pres: 1, med: 1 };
  var items = [
    ['map', 'navMap', 'ข้อมูลงาน', '/e/' + id],
    ['team', 'navTeam', 'ทีมงาน', '/e/' + id + '/team'],
    ['plan', 'navPlan', 'คำนวณของใช้', '/e/' + id + '/plan'],
    ['supply', 'navSupply', '🚚 ส่งของ', '/e/' + id + '/supply'],
    ['print', 'navPrint', '🖨 พิมพ์ A3', '/e/' + id + '/print'],
    ['pres', 'navPres', '▶ นำเสนอ', '/e/' + id + '/present'],
    ['ctl', 'navCtl', 'ผู้ควบคุม', '/e/' + id + '/control'],
    ['med', 'navMed', '🚑 แพทย์', '/ems/admin/' + id],
    ['report', 'navReport', '📊 สรุปงาน', '/e/' + id + '/report'],
  ];
  var h = '<a href="/" id="homeLink">งาน</a>';
  if (!id) h += '<a class="active">' + (/kind=volunteer/.test(location.search) ? 'สร้างงานอาสา' : 'สร้างงาน') + '</a>';
  else items.forEach(function (it) {
    var hide = kind === 'volunteer' && FULL_ONLY[it[0]];
    h += '<a id="' + it[1] + '" href="' + it[3] + '"' + (it[0] === active ? ' class="active"' : '') + (hide ? ' hidden' : '') + '>' + it[2] + '</a>';
  });
  nav.innerHTML = h;
  // หน้าเรียกเมื่อรู้ประเภทงาน: งานอาสาซ่อนเมนูที่ใช้กับงานเต็ม (จำไว้ ครั้งหน้าไม่กระพริบ)
  window.EvNav = { setKind: function (k) { try { localStorage.setItem('evkind-' + id, k || 'full'); } catch (e) {}
    for (var key in FULL_ONLY) { var el = document.getElementById(items.filter(function (x) { return x[0] === key; })[0][1]); if (el) el.hidden = k === 'volunteer'; } } };
})();
