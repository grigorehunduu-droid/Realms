// Winter Wonderland Map: kingdoms, empires, regions, cities, landmarks and roads on top of squaremap.
(function () {
  'use strict';

  var TYPES = ['kingdom', 'empire', 'region', 'city', 'landmark', 'road'];
  var AREA = ['kingdom', 'empire', 'region', 'city'];
  var LABEL = { kingdom: 'Kingdoms', empire: 'Empires', region: 'Regions', city: 'Cities', landmark: 'Landmarks', road: 'Roads' };
  var ONE = { kingdom: 'Kingdom', empire: 'Empire', region: 'Region', city: 'City', landmark: 'Landmark', road: 'Road' };
  var DEFCOLOR = { kingdom: '#8e24aa', empire: '#e53935', region: '#1e88e5', city: '#ffb300', landmark: '#ffffff', road: '#d7ccc8' };
  var STYLE = {
    kingdom: { weight: 4, fillOpacity: 0.12 },
    empire: { weight: 3, fillOpacity: 0.18 },
    region: { weight: 2, fillOpacity: 0.18, dashArray: '6 6' },
    city: { weight: 2, fillOpacity: 0.3 }
  };
  var ICONS = [['🏪', 'Shop'], ['🌀', 'Portal'], ['🌾', 'Farm'], ['💀', 'Dungeon'], ['🎄', 'Event'], ['🏰', 'Castle'],
    ['⛪', 'Church'], ['⚓', 'Port'], ['🏟️', 'Arena'], ['🏠', 'House'], ['⛏️', 'Mine'], ['⭐', 'Other']];
  var DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  var WALK = 4.3, SPRINT = 5.6; // blocks per second

  var map, L, layer, drawLayer, toolLayer, homeLayer, canvas;
  var realms = [], events = [], players = [], me = null;
  var lastJson = '';
  var world = 'minecraft:overworld';
  var editing = false;
  var pw = sessionStorage.getItem('realmsPw') || '';
  var draft = null;   // {type, mode:'shape'|'box'|'pin'|'line', points:[[x,z]...]}
  var reshape = null; // {realm, points}
  var measure = null; // {points:[]}
  var historyDay = null, historyDays = [];
  var small = window.innerWidth < 640;

  // personal link (?me=token) survives squaremap rewriting the address bar
  (function () {
    var t = new URLSearchParams(location.search).get('me');
    if (t) sessionStorage.setItem('realmsMe', t);
  })();
  var meToken = sessionStorage.getItem('realmsMe');

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function nice(n) { return String(n).replace(/_/g, ' '); }
  function scale() { return map.options.scale || 1; }
  function toLL(x, z) { return L.latLng(-z * scale(), x * scale()); }
  function toXZ(ll) { return [Math.round(ll.lng / scale()), Math.round(-ll.lat / scale())]; }
  function uid() { return 'r' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }
  function box(x1, z1, x2, z2) {
    var a = Math.min(x1, x2), b = Math.max(x1, x2), c = Math.min(z1, z2), d = Math.max(z1, z2);
    return [[a, c], [b, c], [b, d], [a, d]];
  }
  function byId(id) { return realms.find(function (x) { return x.id === id; }); }
  function hasPoly(r) { return r.points && r.points.length >= 3 && r.type !== 'road'; }
  function hasClaims(r) { return r.claims && r.claims.length > 0; }
  function isPin(r) { return !hasPoly(r) && !hasClaims(r) && r.type !== 'road'; }
  function title(r) { return (r.flag ? r.flag + ' ' : '') + (r.type === 'landmark' ? (r.icon || '⭐') + ' ' : '') + nice(r.name); }
  function worldParam(w) { return w.replace(':', '_'); }
  function readOnly() { return historyDay !== null; }

  function center(r) {
    if (r.type === 'road' || hasPoly(r)) {
      var sx = 0, sz = 0; r.points.forEach(function (p) { sx += p[0]; sz += p[1]; });
      return [sx / r.points.length, sz / r.points.length];
    }
    if (hasClaims(r)) {
      var cx = 0, cz = 0; r.claims.forEach(function (c) { cx += c[0] * 16 + 8; cz += c[1] * 16 + 8; });
      return [cx / r.claims.length, cz / r.claims.length];
    }
    return [r.x, r.z];
  }
  function bounds(r) {
    var pts = [];
    if (r.points) r.points.forEach(function (p) { pts.push(toLL(p[0], p[1])); });
    if (r.claims) r.claims.forEach(function (c) { pts.push(toLL(c[0] * 16, c[1] * 16)); pts.push(toLL(c[0] * 16 + 16, c[1] * 16 + 16)); });
    if (!pts.length) pts.push(toLL(r.x, r.z));
    return L.latLngBounds(pts);
  }

  // ------------------------------------------------------------------ look
  var css = document.createElement('style');
  css.textContent = [
    '.realm-label{background:none;border:none;box-shadow:none;font-weight:700;text-shadow:0 0 3px #000,0 0 6px #000;color:#fff;white-space:nowrap}',
    '.realm-label.kingdom{font-size:22px;letter-spacing:2px;text-transform:uppercase}',
    '.realm-label.empire{font-size:18px;letter-spacing:1px;text-transform:uppercase}',
    '.realm-label.region{font-size:13px;font-style:italic}',
    '.realm-label.city,.realm-label.landmark,.realm-label.road{font-size:12px}',
    '.realm-label:before{display:none}',
    '.realm-vtx{width:12px!important;height:12px!important;margin:-6px 0 0 -6px!important;background:#ffeb3b;border:2px solid #000;border-radius:50%;cursor:move}',
    '.realm-emoji{font-size:20px;line-height:24px;text-align:center;filter:drop-shadow(0 0 2px #000)}',
    '.realm-emoji .rp-in{display:inline-block}.realm-emoji .rp-in.pulse{animation:rpulse 1.2s ease-in-out infinite}',
    '@keyframes rpulse{0%,100%{transform:scale(1)}50%{transform:scale(1.6)}}',
    '.realm-rel{font-size:18px;background:none;border:none;box-shadow:none}.realm-rel:before{display:none}',
    '#ww-head{position:absolute;top:10px;left:50%;transform:translateX(-50%);z-index:1000;text-align:center;pointer-events:none;font-family:system-ui,sans-serif}',
    '#ww-head .t{display:inline-block;background:rgba(12,24,48,.85);color:#fff;padding:6px 16px;border-radius:20px;font-weight:800;font-size:17px;letter-spacing:.5px;box-shadow:0 2px 10px rgba(0,0,0,.5)}',
    '#ww-head .t img{width:22px;height:22px;vertical-align:-5px;margin-right:6px;border-radius:4px;image-rendering:pixelated}',
    '#ww-head .ev{margin-top:6px;display:inline-block;background:rgba(198,40,40,.9);color:#fff;padding:4px 12px;border-radius:14px;font-size:13px;pointer-events:auto}',
    '#ww-head .hist{margin-top:6px;display:inline-block;background:rgba(255,160,0,.95);color:#000;padding:4px 12px;border-radius:14px;font-size:13px;font-weight:700}',
    '.ww-snow{position:absolute;top:-10px;z-index:900;color:#fff;opacity:.7;pointer-events:none;animation:wwfall linear infinite}',
    '@keyframes wwfall{to{transform:translateY(105vh) translateX(30px)}}',
    '#realms-panel{position:absolute;left:10px;bottom:34px;z-index:1000;background:rgba(20,20,28,.92);color:#eee;border-radius:10px;padding:10px 12px;font:13px/1.4 system-ui,sans-serif;width:270px;max-height:62vh;overflow:auto;box-shadow:0 2px 10px rgba(0,0,0,.5)}',
    '#realms-panel h3{margin:0 0 6px;font-size:14px;display:flex;justify-content:space-between;align-items:center;cursor:pointer}',
    '#realms-panel button,#realms-panel select{background:#3a3f55;color:#fff;border:0;border-radius:6px;padding:5px 8px;margin:2px 2px 2px 0;cursor:pointer;font-size:12px}',
    '#realms-panel button:hover{background:#525a7a}',
    '#realms-panel button.red{background:#c62828}#realms-panel button.go{background:#2e7d32}#realms-panel button.on{background:#f9a825;color:#000}',
    '#realms-panel .rp-worlds{display:flex;gap:4px;margin-bottom:6px}#realms-panel .rp-worlds button{flex:1;margin:0;padding:5px 2px}',
    '#realms-panel input.search{width:100%;box-sizing:border-box;padding:6px 8px;border-radius:6px;border:1px solid #444;background:#111;color:#eee;margin-bottom:4px}',
    '#realms-panel .res{background:#111;border-radius:6px;margin-bottom:6px}',
    '#realms-panel .res div{padding:4px 8px;cursor:pointer}#realms-panel .res div:hover{background:#2a2f45}',
    '#realms-panel .row{padding:2px 0;display:flex;align-items:center;gap:6px}',
    '#realms-panel .row .nm{cursor:pointer;flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
    '#realms-panel .row .nm:hover{text-decoration:underline}',
    '#realms-panel .row button{padding:2px 6px;margin:0}',
    '#realms-panel .dot{width:10px;height:10px;border-radius:50%;flex:none}',
    '#realms-panel .grp{color:#999;font-size:11px;margin-top:6px;text-transform:uppercase}',
    '#realms-panel .hint{color:#ffcc80;font-size:12px;margin:4px 0}',
    '#realms-modal{position:fixed;inset:0;background:rgba(0,0,0,.55);z-index:2000;display:flex;align-items:center;justify-content:center}',
    '#realms-modal .box{background:#20232f;color:#eee;padding:16px;border-radius:10px;width:320px;max-width:92vw;max-height:88vh;overflow:auto;font:13px system-ui,sans-serif}',
    '#realms-modal input,#realms-modal textarea,#realms-modal select{width:100%;box-sizing:border-box;margin:4px 0 10px;padding:6px;border-radius:6px;border:1px solid #444;background:#111;color:#eee}',
    '#realms-modal input[type=color]{height:36px;padding:2px}',
    '#realms-modal input[type=checkbox]{width:auto;margin:0 6px 0 0}',
    '#realms-modal .two{display:flex;gap:8px;flex-wrap:wrap}',
    '#realms-modal button{background:#3a3f55;color:#fff;border:0;border-radius:6px;padding:7px 10px;margin:0 6px 6px 0;cursor:pointer}',
    '#realms-modal button.go{background:#2e7d32}',
    '#realms-modal button.big{display:block;width:100%;text-align:left}',
    '#realms-modal .icons button{font-size:18px;padding:4px 7px}#realms-modal .icons button.sel{background:#2e7d32}',
    '#realms-modal .rel{max-height:120px;overflow:auto;background:#111;border-radius:6px;padding:4px 8px;margin:4px 0 10px}',
    '.realm-pop b{font-size:14px}.realm-pop .t{color:#888;font-size:11px;text-transform:uppercase}.realm-pop button{margin:6px 4px 0 0}.realm-pop a{color:#64b5f6}',
    '@media (max-width:640px){#realms-panel{left:6px;right:6px;width:auto;bottom:30px;max-height:48vh;font-size:15px}',
    '#realms-panel button,#realms-panel select{font-size:15px;padding:8px 10px}#realms-panel input.search{font-size:16px;padding:9px}',
    '#ww-head .t{font-size:14px;padding:5px 12px}#ww-head{top:6px}}'
  ].join('\n');
  document.head.appendChild(css);

  var head = document.createElement('div');
  head.id = 'ww-head';
  var panel = document.createElement('div');
  panel.id = 'realms-panel';
  var open = !small;
  var searchText = '';

  function snow() {
    var n = small ? 12 : 28;
    for (var i = 0; i < n; i++) {
      var f = document.createElement('div');
      f.className = 'ww-snow';
      f.textContent = Math.random() < 0.5 ? '❄' : '•';
      f.style.left = (Math.random() * 100) + 'vw';
      f.style.fontSize = (8 + Math.random() * 10) + 'px';
      f.style.animationDuration = (8 + Math.random() * 12) + 's';
      f.style.animationDelay = (-Math.random() * 20) + 's';
      document.body.appendChild(f);
    }
  }

  // ------------------------------------------------------------------ events banner
  function nextEvents() {
    var now = new Date(), out = [];
    events.forEach(function (e) {
      var hm = String(e.time || '').split(':');
      if (hm.length < 2) return;
      for (var d = 0; d < 8; d++) {
        var t = new Date(now.getFullYear(), now.getMonth(), now.getDate() + d, +hm[0], +hm[1]);
        if (e.days && e.days.length && e.days.indexOf(t.getDay()) < 0) continue;
        if (t.getTime() < now.getTime() - 3600e3) continue; // still "on" for one hour after it starts
        out.push({ name: e.name, at: t });
        break;
      }
    });
    out.sort(function (a, b) { return a.at - b.at; });
    return out;
  }
  function eventSoon(name) {
    var n = nextEvents().find(function (e) { return e.name === name; });
    if (!n) return false;
    var diff = n.at - new Date();
    return diff < 3 * 3600e3 && diff > -3600e3;
  }
  function when(at) {
    var diff = at - new Date();
    if (diff < 0) return 'happening now!';
    var h = Math.floor(diff / 3600e3), m = Math.floor(diff % 3600e3 / 60e3);
    if (h < 24) return 'in ' + (h ? h + 'h ' : '') + m + 'm';
    return DAYS[at.getDay()] + ' ' + String(at.getHours()).padStart(2, '0') + ':' + String(at.getMinutes()).padStart(2, '0');
  }
  function renderHead() {
    var h = '<div class="t"><img src="realms/icon.png" onerror="this.remove()">❄️ Winter Wonderland Map</div>';
    if (historyDay) h += '<br><div class="hist">📜 Viewing the map as it was on ' + esc(historyDay) + '</div>';
    var ne = nextEvents().filter(function (e) { return !/reminder/i.test(e.name); })[0];
    if (ne && !historyDay) h += '<br><div class="ev">🎉 Next event: <b>' + esc(ne.name) + '</b>, ' + esc(when(ne.at)) + '</div>';
    head.innerHTML = h;
  }

  // ------------------------------------------------------------------ panel
  function searchResults() {
    var q = searchText.trim().toLowerCase();
    if (!q) return '';
    var res = [];
    realms.forEach(function (r) {
      if (nice(r.name).toLowerCase().indexOf(q) >= 0 || (r.king || '').toLowerCase().indexOf(q) >= 0)
        res.push('<div data-go="r:' + esc(r.id) + '">' + esc(title(r)) + ' <span style="color:#888">' + esc(ONE[r.type]) + '</span></div>');
    });
    players.forEach(function (p) {
      if ((p.name || '').toLowerCase().indexOf(q) >= 0)
        res.push('<div data-go="p:' + esc(p.name) + '">🧍 ' + esc(p.name) + ' <span style="color:#888">player</span></div>');
    });
    if (me) me.homes.forEach(function (h, i) {
      if (('home ' + h.name).toLowerCase().indexOf(q) >= 0) res.push('<div data-go="h:' + i + '">🏠 ' + esc(h.name) + ' <span style="color:#888">your home</span></div>');
    });
    var m = /^(-?\d+)[ ,]+(-?\d+)$/.exec(q);
    if (m) res.unshift('<div data-go="c:' + m[1] + ',' + m[2] + '">📍 Go to ' + m[1] + ', ' + m[2] + '</div>');
    return '<div class="res">' + (res.slice(0, 10).join('') || '<div style="color:#888">Nothing found</div>') + '</div>';
  }

  function renderPanel() {
    var here = realms.filter(function (r) { return r.world === world; });
    var h = '<h3 id="rp-toggle"><span>🗺️ Map menu</span><span>' + (open ? '▾' : '▸') + '</span></h3>';
    if (!open) { panel.innerHTML = h; return; }
    if (draft) {
      var msg = draft.mode === 'pin' ? 'Click on the map where it is.'
        : draft.mode === 'box' ? 'Click two opposite corners of the box (' + draft.points.length + '/2).'
        : draft.mode === 'line' ? 'Click along the road (' + draft.points.length + ' points). Double-click or Finish when done.'
        : 'Click the map to add corners (' + draft.points.length + ' so far). Double-click or Finish when done.';
      h += '<div class="hint">' + msg + '</div>';
      if (draft.mode === 'shape' || draft.mode === 'line') h += '<button class="go" id="rp-finish">✔ Finish</button><button id="rp-undo">↶ Undo</button>';
      h += '<button class="red" id="rp-cancel">✖ Cancel</button>';
      panel.innerHTML = h; return;
    }
    if (reshape) {
      h += '<div class="hint">Drag the yellow dots to move the points of ' + esc(nice(reshape.realm.name)) + '.</div>';
      h += '<button class="go" id="rp-rs-save">✔ Save</button><button class="red" id="rp-rs-cancel">✖ Cancel</button>';
      panel.innerHTML = h; return;
    }
    h += '<div class="rp-worlds">';
    [['minecraft:overworld', '🌍 Overworld'], ['minecraft:the_nether', '🔥 Nether'], ['minecraft:the_end', '🌌 End']].forEach(function (d) {
      h += '<button data-world="' + d[0] + '" class="' + (world === d[0] ? 'on' : '') + '">' + d[1] + '</button>';
    });
    h += '</div>';
    h += '<input class="search" id="rp-search" placeholder="🔎 Search places, players or X Z" value="' + esc(searchText) + '">';
    h += searchResults();
    h += '<div><button id="rp-measure" class="' + (measure ? 'on' : '') + '">📏 Measure</button>';
    if (historyDays.length) {
      h += '<select id="rp-history"><option value="">📜 Today</option>';
      historyDays.slice().reverse().forEach(function (d) { h += '<option value="' + esc(d) + '"' + (d === historyDay ? ' selected' : '') + '>📜 ' + esc(d) + '</option>'; });
      h += '</select>';
    }
    h += '</div>';
    if (measure) h += '<div class="hint">Click two spots on the map to measure.</div>';
    if (me) {
      h += '<div class="grp">🏠 ' + esc(me.name) + '\'s homes</div>';
      var mine = me.homes.filter(function (x) { return x.world === world; });
      if (!mine.length) h += '<div style="color:#999">No homes in this world.</div>';
      mine.forEach(function (x) { h += '<div class="row"><span class="nm" data-go="h:' + me.homes.indexOf(x) + '">🏠 ' + esc(x.name) + '</span></div>'; });
    }
    TYPES.forEach(function (t) {
      var list = here.filter(function (r) { return r.type === t; });
      if (!list.length) return;
      h += '<div class="grp">' + LABEL[t] + '</div>';
      list.forEach(function (r) {
        h += '<div class="row"><span class="dot" style="background:' + esc(r.color) + '"></span><span class="nm" data-go="r:' + esc(r.id) + '">' + esc(title(r)) + '</span>';
        if (editing && !readOnly()) h += '<button data-act="edit" data-rid="' + esc(r.id) + '" title="Edit">✏️</button><button data-act="del" data-rid="' + esc(r.id) + '" title="Delete">🗑️</button>';
        h += '</div>';
      });
    });
    if (!here.length) h += '<div style="color:#999;margin-top:6px">Nothing on the map in this world yet.</div>';
    h += '<div style="margin-top:8px">';
    if (readOnly()) h += '<div class="hint">Old map: editing is off. Pick "Today" to go back.</div>';
    else if (!editing) h += '<button id="rp-edit">✏️ Edit map</button>';
    else {
      TYPES.forEach(function (t) { h += '<button data-new="' + t + '">+ ' + ONE[t] + '</button>'; });
      h += '<div class="hint">✏️ edit, 🗑️ delete. Click things on the map for more.</div>';
      h += '<button id="rp-upload">🏗️ Upload build file</button><button class="red" id="rp-stop">Stop editing</button>';
    }
    panel.innerHTML = h + '</div>';
  }

  panel.addEventListener('input', function (e) {
    if (e.target.id === 'rp-search') {
      searchText = e.target.value;
      var pos = e.target.selectionStart;
      renderPanel();
      var s = document.getElementById('rp-search'); s.focus(); s.setSelectionRange(pos, pos);
    }
  });
  panel.addEventListener('change', function (e) {
    if (e.target.id === 'rp-history') showHistory(e.target.value || null);
  });
  panel.addEventListener('click', function (e) {
    var t = e.target.closest('[id],[data-go],[data-new],[data-act],[data-world]');
    if (!t) return;
    if (t.dataset.world) {
      if (t.dataset.world === world) return;
      // same spot on the other side: overworld <-> nether is 8:1, the end starts at its island
      var c = toXZ(map.getCenter()), x = c[0], z = c[1];
      if (t.dataset.world === 'minecraft:the_end') { x = 0; z = 0; }
      else if (world === 'minecraft:overworld' && t.dataset.world === 'minecraft:the_nether') { x /= 8; z /= 8; }
      else if (world === 'minecraft:the_nether' && t.dataset.world === 'minecraft:overworld') { x *= 8; z *= 8; }
      else if (world === 'minecraft:the_end') { x = 0; z = 0; }
      jump(t.dataset.world, x, z, 2);
      return;
    }
    if (t.id === 'rp-toggle' || t.closest('#rp-toggle')) { open = !open; renderPanel(); return; }
    if (t.dataset.act) return; // handled by the document listener
    if (t.dataset.go) { go(t.dataset.go); return; }
    if (t.dataset.new) { chooseMode(t.dataset.new); return; }
    if (t.id === 'rp-edit') login();
    if (t.id === 'rp-stop') { editing = false; draw(); }
    if (t.id === 'rp-upload') uploadBuild();
    if (t.id === 'rp-measure') { measure = measure ? null : { points: [] }; toolLayer.clearLayers(); map.closePopup(); draw(); }
    if (t.id === 'rp-finish') finishDraft();
    if (t.id === 'rp-undo' && draft) { draft.points.pop(); drawDraft(); renderPanel(); }
    if (t.id === 'rp-cancel') cancelDraft();
    if (t.id === 'rp-rs-save') {
      reshape.realm.points = reshape.points; delete reshape.realm.x; delete reshape.realm.z;
      reshape = null; drawLayer.clearLayers(); save();
    }
    if (t.id === 'rp-rs-cancel') { reshape = null; drawLayer.clearLayers(); draw(); }
  });
  ['mousedown', 'dblclick', 'wheel', 'touchstart', 'pointerdown'].forEach(function (ev) {
    panel.addEventListener(ev, function (e) { e.stopPropagation(); });
  });

  function jump(w, x, z, zoom) {
    if (w !== world) {
      location.href = '?world=' + encodeURIComponent(worldParam(w)) + '&x=' + Math.round(x) + '&z=' + Math.round(z) + '&zoom=' + (zoom == null ? 3 : zoom);
      return;
    }
    map.setView(toLL(x, z), zoom == null ? Math.max(map.getZoom(), map.getMaxZoom() - 1) : zoom);
  }
  function go(code) {
    var kind = code.slice(0, 1), v = code.slice(2);
    if (kind === 'r') { var r = byId(v); if (r) zoomTo(r); }
    if (kind === 'p') { var p = players.find(function (x) { return x.name === v; }); if (p) jump(p.world, p.x, p.z); }
    if (kind === 'h' && me) { var h = me.homes[+v]; if (h) jump(h.world, h.x, h.z); }
    if (kind === 'c') { var c = v.split(','); jump(world, +c[0], +c[1]); }
    if (small) { open = false; renderPanel(); }
  }
  function zoomTo(r) {
    if (r.world !== world) { var c = center(r); jump(r.world, c[0], c[1]); return; }
    if (isPin(r)) map.setView(toLL(r.x, r.z), Math.max(map.getZoom(), map.getMaxZoom() - 1));
    else map.fitBounds(bounds(r), { padding: [40, 40] });
  }

  // ------------------------------------------------------------------ drawing
  function popupHtml(r) {
    var h = '<div class="realm-pop"><div class="t">' + esc(ONE[r.type] || r.type) + '</div><b style="color:' + esc(r.color === '#ffffff' ? '#333' : r.color) + '">' + esc(title(r)) + '</b>';
    if (r.king) h += '<div>👑 Ruler: <b>' + esc(r.king) + '</b></div>';
    if (r.members && r.members.length) h += '<div>👥 ' + r.members.length + ' members: ' + esc(r.members.join(', ')) + '</div>';
    if (r.desc) h += '<div style="margin-top:4px">' + esc(r.desc) + '</div>';
    function names(ids) { return (ids || []).map(function (id) { var o = byId(id); return o ? title(o) : null; }).filter(Boolean); }
    var w = names(r.wars), a = names(r.allies);
    if (w.length) h += '<div>⚔️ At war with: ' + esc(w.join(', ')) + '</div>';
    if (a.length) h += '<div>🤝 Allies: ' + esc(a.join(', ')) + '</div>';
    if (r.event) {
      var ne = nextEvents().find(function (e) { return e.name === r.event; });
      h += '<div>🎉 ' + esc(r.event) + (ne ? ': ' + esc(when(ne.at)) : '') + '</div>';
    }
    if (isPin(r)) {
      h += '<div class="t" style="margin-top:4px">' + Math.round(r.x) + ', ' + Math.round(r.z) + '</div>';
      if (r.icon === '🌀' && r.world === 'minecraft:overworld') {
        var nx = Math.round(r.x / 8), nz = Math.round(r.z / 8);
        h += '<div>Nether side ≈ ' + nx + ', ' + nz + ' <a href="?world=minecraft_the_nether&x=' + nx + '&z=' + nz + '&zoom=3">open →</a></div>';
      } else if (r.icon === '🌀' && r.world === 'minecraft:the_nether') {
        var ox = r.x * 8, oz = r.z * 8;
        h += '<div>Overworld side ≈ ' + ox + ', ' + oz + ' <a href="?world=minecraft_overworld&x=' + ox + '&z=' + oz + '&zoom=3">open →</a></div>';
      }
    } else if (hasPoly(r)) {
      var xs = r.points.map(function (p) { return p[0]; }), zs = r.points.map(function (p) { return p[1]; });
      h += '<div class="t" style="margin-top:4px">' + (Math.max.apply(0, xs) - Math.min.apply(0, xs)) + ' × ' + (Math.max.apply(0, zs) - Math.min.apply(0, zs)) + ' blocks' +
        (hasClaims(r) ? ' + ' + r.claims.length + ' claimed chunks' : '') + '</div>';
    } else if (hasClaims(r)) h += '<div class="t" style="margin-top:4px">' + r.claims.length + ' claimed chunks</div>';
    else if (r.type === 'road') {
      var len = 0; for (var i = 1; i < r.points.length; i++) len += Math.hypot(r.points[i][0] - r.points[i - 1][0], r.points[i][1] - r.points[i - 1][1]);
      h += '<div class="t" style="margin-top:4px">' + Math.round(len) + ' blocks long</div>';
    }
    if (editing && !readOnly()) h += '<div><button data-act="edit" data-rid="' + esc(r.id) + '">✏️ Edit</button>' +
      (hasPoly(r) || r.type === 'road' ? '<button data-act="corners" data-rid="' + esc(r.id) + '">📐 Points</button>' : '') +
      '<button data-act="del" data-rid="' + esc(r.id) + '">🗑️ Delete</button></div>';
    return h + '</div>';
  }

  function busy() { return !!(measure || draft || reshape); }
  function put(s) { if (busy()) s.options.interactive = false; s.addTo(layer); return s; }

  function draw() {
    if (!layer) return;
    layer.clearLayers();
    var here = realms.filter(function (r) { return r.world === world && !(reshape && reshape.realm === r); });
    here.sort(function (a, b) { return TYPES.indexOf(a.type) - TYPES.indexOf(b.type); });
    here.forEach(function (r) {
      var labelled = false;
      var pop = function () { return popupHtml(r); };
      var st = STYLE[r.type] || STYLE.region;
      if (hasClaims(r)) {
        r.claims.forEach(function (c, i) {
          var rect = L.rectangle([toLL(c[0] * 16, c[1] * 16), toLL(c[0] * 16 + 16, c[1] * 16 + 16)],
            { renderer: canvas, stroke: false, fillColor: r.color, fillOpacity: Math.min(0.45, st.fillOpacity + 0.12) });
          rect.bindPopup(pop);
          put(rect);
        });
      }
      if (r.type === 'road') {
        var line = L.polyline(r.points.map(function (p) { return toLL(p[0], p[1]); }), { color: r.color, weight: 5, opacity: 0.9 });
        line.bindPopup(pop);
        line.bindTooltip(esc(title(r)), { sticky: true, className: 'realm-label road' });
        put(line);
        return;
      }
      if (hasPoly(r)) {
        var poly = L.polygon(r.points.map(function (p) { return toLL(p[0], p[1]); }),
          { color: r.color, fillColor: r.color, weight: st.weight, fillOpacity: st.fillOpacity, dashArray: st.dashArray || null });
        poly.bindTooltip(esc(title(r)), { permanent: true, direction: 'center', className: 'realm-label ' + r.type });
        poly.bindPopup(pop);
        put(poly);
        labelled = true;
      }
      if (!labelled && hasClaims(r)) {
        var c = center(r);
        L.marker(toLL(c[0], c[1]), { icon: L.divIcon({ className: '', html: '', iconSize: [0, 0] }), interactive: false })
          .bindTooltip(esc(title(r)), { permanent: true, direction: 'center', className: 'realm-label ' + r.type }).addTo(layer);
        labelled = true;
      }
      if (!labelled) {
        var m;
        if (r.type === 'landmark') {
          var pulse = r.event && eventSoon(r.event) ? ' pulse' : '';
          m = L.marker(toLL(r.x, r.z), { icon: L.divIcon({ className: 'realm-emoji', html: '<span class="rp-in' + pulse + '">' + esc(r.icon || '⭐') + '</span>', iconSize: [26, 26], iconAnchor: [13, 13] }) });
          m.bindTooltip(esc(nice(r.name)), { permanent: true, direction: 'right', offset: [12, 0], className: 'realm-label landmark' });
        } else {
          m = L.circleMarker(toLL(r.x, r.z), { radius: 7, color: '#000', weight: 2, fillColor: r.color, fillOpacity: 1 });
          m.bindTooltip(esc(title(r)), { permanent: true, direction: 'right', offset: [8, 0], className: 'realm-label city' });
        }
        m.bindPopup(pop);
        put(m);
      }
    });
    // wars and alliances: a line between the two realms
    var done = {};
    here.forEach(function (r) {
      [['wars', '#ff1744', '⚔️', '8 8'], ['allies', '#00e676', '🤝', null]].forEach(function (k) {
        (r[k[0]] || []).forEach(function (id) {
          var o = byId(id);
          if (!o || o.world !== world) return;
          var key = k[0] + [r.id, o.id].sort().join('|');
          if (done[key]) return; done[key] = 1;
          var a = center(r), b = center(o);
          var line = L.polyline([toLL(a[0], a[1]), toLL(b[0], b[1])], { color: k[1], weight: 3, opacity: 0.85, dashArray: k[3], interactive: false }).addTo(layer);
          L.marker(toLL((a[0] + b[0]) / 2, (a[1] + b[1]) / 2), { icon: L.divIcon({ className: 'realm-emoji', html: k[2], iconSize: [24, 24], iconAnchor: [12, 12] }), interactive: false }).addTo(layer);
        });
      });
    });
    drawHomes();
    renderPanel();
    renderHead();
  }

  function drawHomes() {
    homeLayer.clearLayers();
    if (!me) return;
    me.homes.forEach(function (h) {
      if (h.world !== world) return;
      L.marker(toLL(h.x, h.z), { icon: L.divIcon({ className: 'realm-emoji', html: '🏠', iconSize: [24, 24], iconAnchor: [12, 12] }) })
        .bindTooltip('Your home: ' + esc(h.name), { direction: 'top' }).addTo(homeLayer);
    });
  }

  function drawDraft() {
    drawLayer.clearLayers();
    if (!draft || !draft.points.length) return;
    var pts = draft.points.map(function (p) { return toLL(p[0], p[1]); });
    if (draft.mode === 'shape') L.polyline(pts.concat(pts.length > 2 ? [pts[0]] : []), { color: '#ffeb3b', weight: 2, dashArray: '4 4' }).addTo(drawLayer);
    if (draft.mode === 'line') L.polyline(pts, { color: '#ffeb3b', weight: 4 }).addTo(drawLayer);
    pts.forEach(function (ll) { L.circleMarker(ll, { radius: 4, color: '#ffeb3b', fillOpacity: 1 }).addTo(drawLayer); });
  }

  function drawReshape() {
    drawLayer.clearLayers();
    var r = reshape.realm, st = STYLE[r.type] || STYLE.region;
    var lls = function () { return reshape.points.map(function (q) { return toLL(q[0], q[1]); }); };
    var shape = r.type === 'road' ? L.polyline(lls(), { color: r.color, weight: 5 }).addTo(drawLayer)
      : L.polygon(lls(), { color: r.color, fillColor: r.color, weight: st.weight, fillOpacity: st.fillOpacity }).addTo(drawLayer);
    reshape.points.forEach(function (p, i) {
      var m = L.marker(toLL(p[0], p[1]), { draggable: true, icon: L.divIcon({ className: 'realm-vtx' }) }).addTo(drawLayer);
      m.on('drag', function (e) { reshape.points[i] = toXZ(e.target.getLatLng()); shape.setLatLngs(lls()); });
      m.bindTooltip(function () { return reshape.points[i][0] + ', ' + reshape.points[i][1]; }, { direction: 'top' });
    });
  }

  function drawMeasure() {
    toolLayer.clearLayers();
    if (!measure) return;
    var pts = measure.points.map(function (p) { return toLL(p[0], p[1]); });
    pts.forEach(function (ll) { L.circleMarker(ll, { radius: 5, color: '#00e5ff', fillOpacity: 1 }).addTo(toolLayer); });
    if (pts.length === 2) {
      var a = measure.points[0], b = measure.points[1];
      var d = Math.round(Math.hypot(b[0] - a[0], b[1] - a[1]));
      var txt = '📏 ' + d + ' blocks · 🚶 ' + fmt(d / WALK) + ' · 🏃 ' + fmt(d / SPRINT) + (world === 'minecraft:overworld' ? ' · Nether: ' + Math.round(d / 8) : '');
      L.polyline(pts, { color: '#00e5ff', weight: 3, dashArray: '6 6' }).addTo(toolLayer)
        .bindTooltip(txt, { permanent: true, direction: 'center' }).openTooltip();
    }
  }
  function fmt(s) { s = Math.round(s); return s < 60 ? s + 's' : Math.floor(s / 60) + 'm ' + (s % 60) + 's'; }

  // ------------------------------------------------------------------ build files for the Worker Nulls
  function uploadBuild() {
    modal('<div><b>🏗️ Upload a build file</b></div><div class="hint">.litematic (Litematica), .schem (WorldEdit) or .nbt (structure block), max 20 MB.</div>' +
      '<input id="rm-file" type="file" accept=".litematic,.schem,.nbt"><div id="rm-msg" class="hint"></div>' +
      '<button class="go" id="rm-ok">Upload</button><button id="rm-x">Close</button>', function (b) {
      b.querySelector('#rm-x').onclick = closeModal;
      b.querySelector('#rm-ok').onclick = function () {
        var f = b.querySelector('#rm-file').files[0], msg = b.querySelector('#rm-msg');
        if (!f) { msg.textContent = 'Pick a file first.'; return; }
        if (!/\.(litematic|schem|nbt)$/i.test(f.name)) { msg.textContent = 'Only .litematic, .schem or .nbt files.'; return; }
        if (f.size > 20000000) { msg.textContent = 'Too big (max 20 MB).'; return; }
        msg.textContent = 'Uploading...';
        fetch('realms/upload?name=' + encodeURIComponent(f.name), { method: 'POST', headers: { 'X-Realms-Password': pw }, body: f })
          .then(function (res) { return res.text().then(function (t) { msg.textContent = t; }); })
          .catch(function () { msg.textContent = 'Upload failed.'; });
      };
    });
  }

  // ------------------------------------------------------------------ editing
  function login() {
    if (pw) { checkPw(pw); return; }
    modal('<div><b>Editor password</b></div><input id="rm-pw" type="password" autocomplete="current-password">' +
      '<button class="go" id="rm-ok">Log in</button><button id="rm-x">Cancel</button>', function (b) {
      var go2 = function () { checkPw(b.querySelector('#rm-pw').value); closeModal(); };
      b.querySelector('#rm-ok').onclick = go2;
      b.querySelector('#rm-pw').onkeydown = function (e) { if (e.key === 'Enter') go2(); };
      b.querySelector('#rm-x').onclick = closeModal;
      b.querySelector('#rm-pw').focus();
    });
  }
  function checkPw(p) {
    fetch('realms/login', { method: 'POST', headers: { 'X-Realms-Password': p } }).then(function (res) {
      if (res.ok) { pw = p; sessionStorage.setItem('realmsPw', p); editing = true; draw(); }
      else { pw = ''; sessionStorage.removeItem('realmsPw'); res.text().then(function (t) { alert(t); }); }
    });
  }

  function chooseMode(type) {
    if (type === 'landmark') { startDraft(type, 'pin'); return; }
    if (type === 'road') { startDraft(type, 'line'); return; }
    modal('<div style="margin-bottom:8px"><b>New ' + ONE[type] + ': how do you want to mark the area?</b></div>' +
      '<button class="big" data-m="box">▭ Box: click 2 corners on the map</button>' +
      '<button class="big" data-m="shape">✏️ Shape: click every corner (any shape)</button>' +
      '<button class="big" data-m="coords">⌨️ Exact coordinates: type X and Z</button>' +
      (type === 'city' ? '<button class="big" data-m="pin">📍 Just a pin (no area)</button>' : '') +
      '<button id="rm-x">Cancel</button>', function (b) {
      b.querySelectorAll('[data-m]').forEach(function (btn) {
        btn.onclick = function () {
          closeModal();
          if (btn.dataset.m === 'coords') coordsForm(type); else startDraft(type, btn.dataset.m);
        };
      });
      b.querySelector('#rm-x').onclick = closeModal;
    });
  }

  function coordsForm(type) {
    modal('<div><b>' + ONE[type] + ' by coordinates</b></div><div style="color:#999;margin:4px 0 8px">Two opposite corners of the box.</div>' +
      '<div class="two"><div style="flex:1"><label>Corner 1 X</label><input id="c1x" type="number"></div><div style="flex:1"><label>Corner 1 Z</label><input id="c1z" type="number"></div></div>' +
      '<div class="two"><div style="flex:1"><label>Corner 2 X</label><input id="c2x" type="number"></div><div style="flex:1"><label>Corner 2 Z</label><input id="c2z" type="number"></div></div>' +
      '<button class="go" id="rm-ok">Next</button><button id="rm-x">Cancel</button>', function (b) {
      b.querySelector('#rm-ok').onclick = function () {
        var v = ['c1x', 'c1z', 'c2x', 'c2z'].map(function (k) { return parseFloat(b.querySelector('#' + k).value); });
        if (v.some(function (n) { return !isFinite(n); })) { alert('Fill in all 4 numbers.'); return; }
        if (v[0] === v[2] || v[1] === v[3]) { alert('The box needs a width and a height.'); return; }
        closeModal();
        newRealm(type, box(v[0], v[1], v[2], v[3]));
      };
      b.querySelector('#rm-x').onclick = closeModal;
    });
  }

  function startDraft(type, mode) {
    draft = { type: type, mode: mode, points: [] };
    measure = null; toolLayer.clearLayers();
    map.doubleClickZoom.disable();
    map.closePopup();
    open = true;
    draw();
  }
  function cancelDraft() { draft = null; drawLayer.clearLayers(); map.doubleClickZoom.enable(); draw(); }

  function finishDraft() {
    if (!draft) return;
    var d = draft;
    if (d.mode === 'shape' && d.points.length < 3) { alert('It needs at least 3 corners.'); return; }
    if (d.mode === 'line' && d.points.length < 2) { alert('A road needs at least 2 points.'); return; }
    cancelDraft();
    if (d.mode === 'pin') newRealm(d.type, null, d.points[0]);
    else if (d.mode === 'box') newRealm(d.type, box(d.points[0][0], d.points[0][1], d.points[1][0], d.points[1][1]));
    else newRealm(d.type, d.points);
  }

  function newRealm(type, points, pin) {
    form({ type: type, name: '', color: DEFCOLOR[type], desc: '', icon: type === 'landmark' ? '⭐' : null }, function (v) {
      var r = { id: uid(), type: v.type, world: world };
      apply(r, v);
      if (points) r.points = points; else { r.x = pin[0]; r.z = pin[1]; }
      realms.push(r);
      save();
      zoomTo(r);
    });
  }
  function apply(r, v) {
    ['name', 'color', 'desc', 'type', 'king', 'flag', 'icon', 'event', 'members', 'wars', 'allies'].forEach(function (k) {
      var x = v[k];
      if (x == null || x === '' || (Array.isArray(x) && !x.length)) delete r[k]; else r[k] = x;
    });
  }

  function form(r, done) {
    var area = AREA.indexOf(r.type) >= 0;
    var others = realms.filter(function (o) { return o.id !== r.id && AREA.indexOf(o.type) >= 0; });
    var typeSel = r.id && area && !isPin(r) ? '<label>Type</label><div class="two" id="rm-type">' + AREA.map(function (t) {
      return '<button data-t="' + t + '" style="' + (t === r.type ? 'background:#2e7d32' : '') + '">' + ONE[t] + '</button>';
    }).join('') + '</div>' : '';
    var chosen = r.type, icon = r.icon || '⭐';
    var h = '<div><b>' + (r.id ? 'Edit ' : 'New ') + esc(ONE[r.type]) + '</b></div>' +
      '<label>Name</label><input id="rm-name" maxlength="48" value="' + esc(nice(r.name || '')) + '">' + typeSel;
    if (r.type === 'landmark') {
      h += '<label>Icon</label><div class="two icons">' + ICONS.map(function (i) {
        return '<button data-i="' + i[0] + '" title="' + i[1] + '" class="' + (i[0] === icon ? 'sel' : '') + '">' + i[0] + '</button>';
      }).join('') + '</div>';
      h += '<label>Linked event (it pulses on the map before it starts)</label><select id="rm-event"><option value="">None</option>' +
        events.map(function (e) { return '<option' + (e.name === r.event ? ' selected' : '') + '>' + esc(e.name) + '</option>'; }).join('') + '</select>';
    }
    if (area) {
      h += '<div class="two"><div style="flex:1"><label>Flag (emoji)</label><input id="rm-flag" maxlength="16" value="' + esc(r.flag || '') + '" placeholder="🦁"></div>' +
        '<div style="flex:2"><label>👑 Ruler (player)</label><input id="rm-king" maxlength="20" value="' + esc(r.king || '') + '" placeholder="player name"></div></div>' +
        '<label>👥 Members (comma between names)</label><input id="rm-members" value="' + esc((r.members || []).join(', ')) + '">';
      if (others.length) {
        h += '<label>⚔️ At war with</label><div class="rel">' + others.map(function (o) {
          return '<label style="display:block"><input type="checkbox" data-war="' + esc(o.id) + '"' + ((r.wars || []).indexOf(o.id) >= 0 ? ' checked' : '') + '>' + esc(title(o)) + '</label>';
        }).join('') + '</div>';
        h += '<label>🤝 Allies</label><div class="rel">' + others.map(function (o) {
          return '<label style="display:block"><input type="checkbox" data-ally="' + esc(o.id) + '"' + ((r.allies || []).indexOf(o.id) >= 0 ? ' checked' : '') + '>' + esc(title(o)) + '</label>';
        }).join('') + '</div>';
      }
    }
    h += '<label>Color (shown see-through on the map)</label><input id="rm-color" type="color" value="' + esc(r.color) + '">' +
      '<label>Description (optional)</label><textarea id="rm-desc" maxlength="500" rows="3">' + esc(r.desc || '') + '</textarea>' +
      '<button class="go" id="rm-ok">Save</button><button id="rm-x">Cancel</button>';
    modal(h, function (b) {
      b.querySelectorAll('[data-t]').forEach(function (btn) {
        btn.onclick = function () { chosen = btn.dataset.t; b.querySelectorAll('[data-t]').forEach(function (x) { x.style.background = x === btn ? '#2e7d32' : ''; }); };
      });
      b.querySelectorAll('[data-i]').forEach(function (btn) {
        btn.onclick = function () { icon = btn.dataset.i; b.querySelectorAll('[data-i]').forEach(function (x) { x.className = x === btn ? 'sel' : ''; }); };
      });
      var val = function (id) { var el = b.querySelector('#' + id); return el ? el.value.trim() : ''; };
      b.querySelector('#rm-ok').onclick = function () {
        var name = val('rm-name').replace(/\s+/g, '_');
        if (!name) { alert('Give it a name.'); return; }
        if (realms.some(function (x) { return x.name.toLowerCase() === name.toLowerCase() && x.id !== r.id; })) { alert('That name is taken.'); return; }
        var king = val('rm-king');
        if (king && !/^[A-Za-z0-9_.]{1,20}$/.test(king)) { alert('The ruler must be a player name.'); return; }
        var members = val('rm-members').split(/[,\s]+/).filter(Boolean);
        if (members.some(function (m) { return !/^[A-Za-z0-9_.]{1,20}$/.test(m); })) { alert('Members must be player names.'); return; }
        var pick = function (attr) { return Array.prototype.map.call(b.querySelectorAll('[' + attr + ']:checked'), function (x) { return x.getAttribute(attr); }); };
        done({
          name: name, color: b.querySelector('#rm-color').value, desc: val('rm-desc'), type: chosen,
          king: king, flag: val('rm-flag'), members: members, wars: pick('data-war'), allies: pick('data-ally'),
          icon: r.type === 'landmark' ? icon : null, event: r.type === 'landmark' ? val('rm-event') : null
        });
        closeModal();
      };
      b.querySelector('#rm-x').onclick = closeModal;
      b.querySelector('#rm-name').focus();
    });
  }

  function modal(html, setup) {
    closeModal();
    var m = document.createElement('div');
    m.id = 'realms-modal';
    m.innerHTML = '<div class="box">' + html + '</div>';
    ['mousedown', 'dblclick', 'wheel', 'keydown', 'pointerdown', 'touchstart'].forEach(function (ev) { m.addEventListener(ev, function (e) { e.stopPropagation(); }); });
    m.addEventListener('click', function (e) { e.stopPropagation(); if (e.target === m) closeModal(); });
    document.body.appendChild(m);
    setup(m.querySelector('.box'));
  }
  function closeModal() { var m = document.getElementById('realms-modal'); if (m) m.remove(); }

  function save() {
    draw();
    fetch('realms/save', { method: 'POST', headers: { 'X-Realms-Password': pw, 'Content-Type': 'application/json' }, body: JSON.stringify(realms) })
      .then(function (res) {
        if (!res.ok) res.text().then(function (t) { alert('Not saved: ' + t); load(true); });
        else { lastJson = JSON.stringify(realms); loadHistoryDays(); }
      }).catch(function () { alert('Not saved: server unreachable.'); });
  }

  document.addEventListener('click', function (e) {
    var b = e.target.closest && e.target.closest('button[data-act]');
    if (!b || !editing || readOnly()) return;
    var r = byId(b.dataset.rid);
    if (!r) return;
    map.closePopup();
    if (b.dataset.act === 'del') {
      if (confirm('Delete ' + nice(r.name) + ' from the map?')) {
        realms = realms.filter(function (x) { return x !== r; });
        realms.forEach(function (o) { // remove it from wars/alliances too
          if (o.wars) o.wars = o.wars.filter(function (id) { return id !== r.id; });
          if (o.allies) o.allies = o.allies.filter(function (id) { return id !== r.id; });
        });
        save();
      }
    } else if (b.dataset.act === 'edit') {
      form(r, function (v) { apply(r, v); save(); });
    } else if (b.dataset.act === 'corners' && (hasPoly(r) || r.type === 'road')) {
      reshape = { realm: r, points: r.points.map(function (p) { return [p[0], p[1]]; }) };
      zoomTo(r); draw(); drawReshape();
    }
  });

  // ------------------------------------------------------------------ loading
  function load(force) {
    if ((draft || reshape || readOnly()) && !force) return;
    fetch('realms/data.json', { cache: 'no-store' }).then(function (r) { return r.json(); }).then(function (data) {
      var j = JSON.stringify(data);
      if (j === lastJson && !force) return;
      lastJson = j;
      realms = data || [];
      draw();
    }).catch(function () {});
  }
  function loadEvents() {
    fetch('realms/events.json', { cache: 'no-store' }).then(function (r) { return r.json(); }).then(function (d) { events = d || []; renderHead(); }).catch(function () {});
  }
  function loadPlayers() {
    fetch('tiles/players.json', { cache: 'no-store' }).then(function (r) { return r.json(); }).then(function (d) {
      players = (d && d.players) || [];
      players.forEach(function (p) { if (p.world && p.world.indexOf(':') < 0) p.world = p.world.replace('_', ':'); });
    }).catch(function () {});
  }
  function loadMe() {
    if (!meToken) return;
    fetch('realms/me.json?t=' + encodeURIComponent(meToken), { cache: 'no-store' }).then(function (r) { if (!r.ok) throw 0; return r.json(); })
      .then(function (d) { me = d; drawHomes(); renderPanel(); })
      .catch(function () { sessionStorage.removeItem('realmsMe'); meToken = null; });
  }
  function loadHistoryDays() {
    fetch('realms/history.json', { cache: 'no-store' }).then(function (r) { return r.json(); }).then(function (d) { historyDays = d || []; renderPanel(); }).catch(function () {});
  }
  function showHistory(day) {
    if (!day) { historyDay = null; editing = editing && !!pw; load(true); renderHead(); return; }
    fetch('realms/history/' + day + '.json', { cache: 'no-store' }).then(function (r) { return r.json(); }).then(function (d) {
      historyDay = day; realms = d || []; lastJson = ''; draw();
    });
  }

  function readWorld() {
    var w = new URLSearchParams(location.search).get('world');
    w = w ? w.replace('_', ':') : world;
    if (w !== world) { world = w; draft = null; reshape = null; if (drawLayer) drawLayer.clearLayers(); draw(); }
    if (document.title !== 'Winter Wonderland Map') document.title = 'Winter Wonderland Map';
  }

  function start() {
    map = window.REALMS_MAP; L = window.L;
    canvas = L.canvas({ padding: 0.5 });
    layer = L.layerGroup().addTo(map);
    homeLayer = L.layerGroup().addTo(map);
    drawLayer = L.layerGroup().addTo(map);
    toolLayer = L.layerGroup().addTo(map);
    map.getContainer().appendChild(panel);
    map.getContainer().appendChild(head);
    ['mousedown', 'dblclick', 'wheel', 'pointerdown', 'touchstart'].forEach(function (ev) { head.addEventListener(ev, function (e) { e.stopPropagation(); }); });
    snow();
    map.on('click', function (e) {
      if (measure) {
        if (measure.points.length >= 2) measure.points = [];
        measure.points.push(toXZ(e.latlng)); drawMeasure(); return;
      }
      if (!draft) return;
      draft.points.push(toXZ(e.latlng));
      if (draft.mode === 'pin' || (draft.mode === 'box' && draft.points.length === 2)) { finishDraft(); return; }
      drawDraft(); renderPanel();
    });
    map.on('dblclick', function () { if (draft && (draft.mode === 'shape' || draft.mode === 'line')) { draft.points.pop(); finishDraft(); } });
    readWorld();
    load(true); loadEvents(); loadPlayers(); loadMe(); loadHistoryDays();
    setInterval(readWorld, 1000);
    setInterval(load, 10000);
    setInterval(loadPlayers, 5000);
    setInterval(loadEvents, 60000);
    setInterval(function () { renderHead(); if (!draft && !reshape) draw(); }, 60000); // keep event times + pulses fresh
  }

  (function wait() {
    if (window.REALMS_MAP && window.L && window.REALMS_MAP.options && window.REALMS_MAP.options.scale) start();
    else setTimeout(wait, 200);
  })();
})();
