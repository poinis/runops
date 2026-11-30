// พื้นหลังดาวเทียม (Esri World Imagery) ใช้ร่วมหน้าแผนที่งาน + ผู้ควบคุม · จำค่าไว้ในเครื่อง (localStorage ro_sat)
(function () {
  const TILES = 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}';
  const HIDE = /^(landuse|landcover|park|water|building|boundary|place|poi)/;   // พื้นผิว positron ที่จะทับภาพ
  function apply(map, on) {
    if (!map.getSource('sat')) {
      map.addSource('sat', { type: 'raster', tiles: [TILES], tileSize: 256, maxzoom: 19, attribution: 'Imagery © Esri, Maxar, Earthstar Geographics' });
      const first = map.getStyle().layers.find((l) => l.type !== 'background')?.id;
      map.addLayer({ id: 'sat-layer', type: 'raster', source: 'sat', layout: { visibility: 'none' } }, first);
    }
    map.setLayoutProperty('sat-layer', 'visibility', on ? 'visible' : 'none');
    for (const l of map.getStyle().layers) if (HIDE.test(l.id) && !/label|name/.test(l.id) && l.id !== 'buildings-3d') map.setLayoutProperty(l.id, 'visibility', on ? 'none' : 'visible');
  }
  function saved() { try { return localStorage.getItem('ro_sat') === '1'; } catch { return false; } }
  function save(on) { try { localStorage.setItem('ro_sat', on ? '1' : '0'); } catch {} }
  // ผูกปุ่ม: เปิดตามค่าที่จำไว้เมื่อแผนที่โหลดเสร็จ
  window.Sat = {
    bind(map, btn) {
      let on = saved();
      const set = (v) => { on = v; save(v); btn.classList.toggle('active', v); if (map.isStyleLoaded()) apply(map, v); };
      btn.onclick = () => set(!on);
      btn.classList.toggle('active', on);
      const init = () => { if (on) apply(map, true); };
      if (map.isStyleLoaded()) init(); else map.once('load', init);
    },
  };
})();
