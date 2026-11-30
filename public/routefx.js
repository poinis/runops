'use strict';
// เอฟเฟกต์เส้นทางวิ่งบน MapLibre: ลูกศรบอกทิศทางตามเส้น + เส้นประวิ่งไหล + ป้าย START/FINISH + ป้ายกิโล
// ใช้: RouteFx.install(map, 'routes')  หลัง map.on('load') และหลังสร้าง source/layer 'routes-line' แล้ว
//      RouteFx.setMarks(map, features)  อัปเดตป้าย START/FINISH/กม. (features = GeoJSON point features)
window.RouteFx = (() => {
  // รูปลูกศรสีขาวขอบเข้ม วาดด้วย canvas (SDF ไม่ได้เพราะต้องการ 2 สี)
  function arrowImage(size = 36) {
    const c = document.createElement('canvas'); c.width = c.height = size; const g = c.getContext('2d');
    const s = size / 36;
    g.translate(size / 2, size / 2);
    g.beginPath(); g.moveTo(-8 * s, -10 * s); g.lineTo(10 * s, 0); g.lineTo(-8 * s, 10 * s); g.lineTo(-3 * s, 0); g.closePath();
    g.fillStyle = '#ffffff'; g.fill(); g.lineWidth = 2.2 * s; g.strokeStyle = 'rgba(15,23,42,.75)'; g.lineJoin = 'round'; g.stroke();
    return g.getImageData(0, 0, size, size);
  }
  function pinImage(text, bg, size = 64) {
    const c = document.createElement('canvas'); c.width = size * 2; c.height = size; const g = c.getContext('2d');
    g.font = `bold ${size * 0.34}px Kanit, system-ui, sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle';
    const w = Math.min(size * 2 - 4, g.measureText(text).width + size * 0.5), h = size * 0.56, x = size - w / 2, y = (size - h) / 2 - size * 0.08;
    g.beginPath(); g.roundRect(x, y, w, h, h / 2); g.fillStyle = bg; g.fill(); g.lineWidth = 3; g.strokeStyle = '#fff'; g.stroke();
    g.fillStyle = '#fff'; g.fillText(text, size, y + h / 2);
    // หางชี้ลง
    g.beginPath(); g.moveTo(size - 7, y + h - 1); g.lineTo(size + 7, y + h - 1); g.lineTo(size, y + h + 9); g.closePath(); g.fillStyle = bg; g.fill();
    return g.getImageData(0, 0, size * 2, size);
  }

  function install(map, source = 'routes', before) {
    if (!map.hasImage('route-arrow')) map.addImage('route-arrow', arrowImage(36), { pixelRatio: 2 });
    if (!map.hasImage('pin-start')) map.addImage('pin-start', pinImage('START', '#16a34a'), { pixelRatio: 2 });
    if (!map.hasImage('pin-finish')) map.addImage('pin-finish', pinImage('FINISH', '#dc2626'), { pixelRatio: 2 });
    if (!map.hasImage('pin-startfinish')) map.addImage('pin-startfinish', pinImage('START · FINISH', '#0f172a'), { pixelRatio: 2 });
    // เส้นประสีขาววิ่งไหลไปตามทิศทาง ทับบนเส้นหลัก
    if (!map.getLayer('routes-flow')) map.addLayer({ id: 'routes-flow', type: 'line', source, layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': '#ffffff', 'line-width': ['case', ['boolean', ['get', 'active'], true], 2.2, 1.4], 'line-opacity': ['case', ['boolean', ['get', 'active'], true], .95, .5], 'line-dasharray': [0, 4, 3] } }, before);
    // ลูกศรบอกทิศ ทุก ~90px ของหน้าจอ
    if (!map.getLayer('routes-arrows')) map.addLayer({ id: 'routes-arrows', type: 'symbol', source,
      layout: { 'symbol-placement': 'line', 'symbol-spacing': 90, 'icon-image': 'route-arrow', 'icon-size': ['interpolate', ['linear'], ['zoom'], 12, .6, 15, .9, 18, 1.1], 'icon-rotation-alignment': 'map', 'icon-allow-overlap': true, 'icon-ignore-placement': true },
      paint: { 'icon-opacity': ['case', ['boolean', ['get', 'active'], true], 1, .35] } }, before);
    // ป้าย START/FINISH + กิโล
    if (!map.getSource('route-marks')) map.addSource('route-marks', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
    if (!map.getLayer('route-km')) map.addLayer({ id: 'route-km', type: 'circle', source: 'route-marks', filter: ['==', ['get', 'kind'], 'km'],
      paint: { 'circle-radius': 10, 'circle-color': ['get', 'color'], 'circle-stroke-color': '#fff', 'circle-stroke-width': 2 } });
    if (!map.getLayer('route-km-label')) map.addLayer({ id: 'route-km-label', type: 'symbol', source: 'route-marks', filter: ['==', ['get', 'kind'], 'km'],
      layout: { 'text-field': ['get', 'label'], 'text-size': 10, 'text-font': ['Noto Sans Bold'], 'text-allow-overlap': true }, paint: { 'text-color': '#fff' } });
    if (!map.getLayer('route-pins')) map.addLayer({ id: 'route-pins', type: 'symbol', source: 'route-marks', filter: ['==', ['get', 'kind'], 'pin'],
      layout: { 'icon-image': ['get', 'icon'], 'icon-size': .75, 'icon-anchor': 'bottom', 'icon-allow-overlap': true, 'icon-ignore-placement': true } });
    animate(map);
  }

  // เลื่อน dasharray ทีละเฟรม = เส้นประไหลไปข้างหน้า (รูปแบบจากตัวอย่างของ MapLibre)
  const STEPS = [[0, 4, 3], [0.5, 4, 2.5], [1, 4, 2], [1.5, 4, 1.5], [2, 4, 1], [2.5, 4, .5], [3, 4, 0], [0, .5, 3, 3.5], [0, 1, 3, 3], [0, 1.5, 3, 2.5], [0, 2, 3, 2], [0, 2.5, 3, 1.5], [0, 3, 3, 1], [0, 3.5, 3, .5]];
  function animate(map) {
    if (map.__routeFxAnim) return; map.__routeFxAnim = true;
    const reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let step = 0, last = 0;
    const tick = (t) => {
      if (!map.getLayer('routes-flow')) return;
      if (!reduce && t - last > 70) { step = (step + 1) % STEPS.length; map.setPaintProperty('routes-flow', 'line-dasharray', STEPS[step]); last = t; }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }

  const R = 6371;
  const segKm = (a, b) => { const r = Math.PI / 180, dLat = (b[1] - a[1]) * r, dLng = (b[0] - a[0]) * r; const s = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * r) * Math.cos(b[1] * r) * Math.sin(dLng / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(s)); };
  // ป้ายกิโลทุก 1 กม. ของเส้นหนึ่ง + START/FINISH
  function marksFor(coords, color, withKm = true) {
    const out = []; if (!coords || coords.length < 2) return out;
    if (withKm) { let acc = 0, next = 1;
      for (let i = 1; i < coords.length; i++) { const d = segKm(coords[i - 1], coords[i]);
        while (acc + d >= next) { const t = (next - acc) / d; out.push({ type: 'Feature', properties: { kind: 'km', label: String(next), color }, geometry: { type: 'Point', coordinates: [coords[i - 1][0] + (coords[i][0] - coords[i - 1][0]) * t, coords[i - 1][1] + (coords[i][1] - coords[i - 1][1]) * t] } }); next++; }
        acc += d; } }
    const a = coords[0], b = coords[coords.length - 1], loop = segKm(a, b) < 0.05;
    if (loop) out.push({ type: 'Feature', properties: { kind: 'pin', icon: 'pin-startfinish' }, geometry: { type: 'Point', coordinates: a } });
    else { out.push({ type: 'Feature', properties: { kind: 'pin', icon: 'pin-start' }, geometry: { type: 'Point', coordinates: a } }); out.push({ type: 'Feature', properties: { kind: 'pin', icon: 'pin-finish' }, geometry: { type: 'Point', coordinates: b } }); }
    return out;
  }
  function setMarks(map, features) { const s = map.getSource('route-marks'); if (s) s.setData({ type: 'FeatureCollection', features }); }
  return { install, setMarks, marksFor };
})();
