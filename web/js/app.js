/* Map logic. Layers, measures, bands, colors and labels come from config.js;
   nothing about the data is hard-coded here. The towns' shares, ratios and
   percentages are computed in the lake (transform 64): this file colors and
   prints them. */
(function () {
  'use strict';

  const C = CONFIG;
  const $ = (id) => document.getElementById(id);

  const state = { band: C.defaultBand, metric: C.defaultMetric, tab: 0, detail: false };
  let map = null;
  let towns = null;            // Map: unit_id -> attributes, read once from the zoom-7 tiles
  let stormSummary = null;     // the Storm Events figures (null until loaded)
  let gaugeNotes = null;
  let nfipNotes = null;       // the gauge figures in the text (transform 74)
  let outlineNotes = null;     // the imagery year of the building outlines (transform 76)
  let notAssigned = null;      // the not-assigned file, summed (null until loaded)
  let notAssignedFailed = false;
  let current = null;          // the last computed classes, used by the legend and the ranked list
  let timeline = null;         // the strip under the map (timeline.js)
  let aoiName = null;          // the area's name, from the outline's tiles
  const P = C.townPanel;
  let selected = null;         // unit_id of the selected unit
  const isPhone = () => window.matchMedia(P.phoneMedia).matches;

  // ---------------------------------------------------------------- errors
  // Failures are shown in the panel and logged. Nothing is swallowed.
  function showError(message, err) {
    console.error(message, err || '');
    const box = $('status');
    box.hidden = false;
    box.textContent = message;
  }
  window.addEventListener('error', (e) => showError('Script error: ' + e.message));
  window.addEventListener('unhandledrejection', (e) => {
    showError('Failed: ' + ((e.reason && e.reason.message) || e.reason), e.reason);
  });

  // ------------------------------------------------------------ formatting
  // Dollar totals are in millions, or billions from $1B, with two decimals. An
  // amount too small to show says so rather than reading as zero.
  const inUnit = (v, size, letter) => {
    const n = Number(v) / size;
    return n > 0 && n < 0.005 ? '<$0.01' + letter : '$' + n.toFixed(2) + letter;
  };
  const whole = (v) => '$' + Math.round(Number(v)).toLocaleString('en-US');
  const count = (v) => Math.round(Number(v)).toLocaleString('en-US');
  const FORMATS = {
    int: count,
    // a count with its noun: "1 claim", "2 claims" (by the number as shown)
    n: (v, one, many) => count(v) + ' ' + (Math.round(Number(v)) === 1 ? one : many),
    usd: (v) => (Number(v) >= 1e9 ? FORMATS.usdB(v) : FORMATS.usdM(v)),
    usdM: (v) => inUnit(v, 1e6, 'M'),
    usdB: (v) => inUnit(v, 1e9, 'B'),
    usdWhole: whole,       // for amounts per building
    pct1: (v) => Number(v).toFixed(1) + '%',
    pct1s: (v) => {
      const n = Number(v);
      return (n > 0 ? '+' : n < 0 ? '\u2212' : '') + Math.abs(n).toFixed(1) + '%';
    },
    ratio1: (v) => Number(v).toFixed(1),
  };

  // Whole numbers and whole dollars, for popups
  const FORMATS_FULL = { int: count, usd: whole };

  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  function dateText(iso) {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso));
    return m ? Number(m[3]) + ' ' + MONTHS[Number(m[2]) - 1] + ' ' + m[1] : String(iso);
  }

  // {ref_date}, {first_date}, {since_year} and {since} in config texts: the
  // dates come from the not-assigned file, so until it has loaded (or if it
  // fails) a plain phrase stands in for each. {unit}, {units}, {Unit} and
  // {Units} are the noun for one reporting unit (CONFIG.unit). The Storm Events
  // percentages come from their summary file; a dash stands in until it has
  // loaded, or where there is nothing to compare.
  const capital = (text) => text.charAt(0).toUpperCase() + text.slice(1);
  function tokens() {
    const na = notAssigned;
    const percent = (key) => (stormSummary && stormSummary[key] !== null && stormSummary[key] !== undefined
      ? String(Math.round(stormSummary[key])) : '–');
    const G = C.gaugeNotes;
    const n = gaugeNotes;
    const zeroText = (template) => (stormSummary && stormSummary.damage_zero_from
      ? template.replace('{year}', String(stormSummary.damage_zero_from))
        .replace('{claims}', stormSummary.claims_paid_since_zero === true ? C.stormSummary.claimsPaid : '') : '');
    const share = nfipNotes && nfipNotes.claims_in_no_total_pct;
    const noTotal = () => {
      if (share === null || share === undefined) return '';
      return share < 0.5 ? C.nfipNotes.underOne : C.nfipNotes.noTotal.replace('{pct}', String(Math.round(share)));
    };
    const imageryNote = () => {
      const o = outlineNotes;
      const O = C.outlineNotes;
      if (!o || o.newest_year === null || o.newest_year === undefined) return O.plain;
      const pct = Math.round(o.newest_pct);
      return (pct >= 100 ? O.all : O.some.replace('{pct}', String(pct))).replace('{year}', String(o.newest_year));
    };
    // About's imagery line: what takes over past the USGS imagery
    const close = C.basemaps.localImagery;
    return {
      imagery_close: close
        ? 'From zoom ' + close.minzoom + ', ' + close.source + ', photographed ' + close.dates + ' (' +
          close.attribution + '), is drawn over it, so newer buildings are missing from that view. Where it has ' +
          'no imagery, the USGS imagery shows up to zoom ' + close.usgsUntil + ', then the street map takes over.'
        : 'Shown up to zoom ' + C.basemaps.imagery.maxzoom + ', then the street map takes over.',
      imagery_note: imageryNote(),
      gauge_sparse: n && n.sparse_place
        ? G.sparse.replace('{place}', n.sparse_place).replace('{year}', String(n.sparse_readings_from)) : G.sparsePlain,
      gauge_nos: n && n.nos_date
        ? G.nos.replace('{date}', dateText(n.nos_date)).replace('{nos}', n.nos_category).replace('{nws}', n.nws_category) : '',
      damage_missing_pct: percent('damage_missing_pct'),
      damage_zero: zeroText(C.stormSummary.zeroFrom),
      damage_zero_clause: zeroText(C.stormSummary.zeroClause),
      no_total: noTotal(),
      name_agree_pct: percent('name_agree_pct'),
      name_near_agree_pct: percent('name_near_agree_pct'),
      ref_date: na && na.refDate ? dateText(na.refDate) : 'the reference date',
      first_date: na && na.firstDate ? dateText(na.firstDate) : 'the first date',
      since_year: na && na.sinceYear ? String(na.sinceYear) : 'the first year',
      since: na && na.sinceYear ? String(na.sinceYear) : 'the first year',
      unit: C.unit.one, units: C.unit.many,
      Unit: capital(C.unit.one), Units: capital(C.unit.many),
    };
  }
  const fill = (text) => {
    const t = tokens();
    return text.replace(/\{(ref_date|first_date|since_year|since|unit|units|Unit|Units|damage_missing_pct|damage_zero|damage_zero_clause|no_total|name_agree_pct|name_near_agree_pct|gauge_sparse|gauge_nos|imagery_note|imagery_close)\}/g, (_, k) => t[k]);
  };

  const bandById = (id) => C.bands.find((b) => b.id === id);
  const metricById = (id) => C.metrics.find((m) => m.id === id);
  const metricColumn = (metric, band) =>
    (metric.kind === 'band' ? metric.columnTemplate.replace('{band}', band.suffix) : metric.column);
  // A value in a town's attributes; null when the tile leaves it out (the lake has NULL)
  const valueOf = (props, col) => (props[col] === undefined || props[col] === null ? null : Number(props[col]));

  // -------------------------------------------- tile attributes (no geometry)
  // The class breaks must come from every town, not only the ones on screen,
  // so the towns tiles at the lowest zoom are read once and their attributes
  // decoded. This is a minimal Mapbox Vector Tile reader: it reads layer names,
  // keys, values and each feature's tags, and skips the geometry.
  function Reader(buf) { this.buf = buf; this.pos = 0; }
  Reader.prototype.varint = function () {
    let result = 0, mul = 1, b;
    do {
      b = this.buf[this.pos++];
      result += (b & 0x7f) * mul;
      mul *= 128;
    } while (b & 0x80);
    return result;
  };
  Reader.prototype.skip = function (wireType) {
    if (wireType === 0) this.varint();
    else if (wireType === 1) this.pos += 8;
    else if (wireType === 2) { const n = this.varint(); this.pos += n; }
    else if (wireType === 5) this.pos += 4;
    else throw new Error('Unsupported protobuf wire type ' + wireType);
  };

  const utf8 = (buf, s, e) => new TextDecoder().decode(buf.subarray(s, e));

  function readValue(buf, s, e) {
    const r = new Reader(buf);
    r.pos = s;
    let value = null;
    while (r.pos < e) {
      const tag = r.varint(), field = tag >> 3, wt = tag & 7;
      if (field === 1 && wt === 2) { const n = r.varint(); value = utf8(buf, r.pos, r.pos + n); r.pos += n; }
      else if (field === 2 && wt === 5) { value = new DataView(buf.buffer, buf.byteOffset + r.pos, 4).getFloat32(0, true); r.pos += 4; }
      else if (field === 3 && wt === 1) { value = new DataView(buf.buffer, buf.byteOffset + r.pos, 8).getFloat64(0, true); r.pos += 8; }
      else if ((field === 4 || field === 5) && wt === 0) value = r.varint();
      else if (field === 6 && wt === 0) { const n = r.varint(); value = n % 2 ? -(n + 1) / 2 : n / 2; }
      else if (field === 7 && wt === 0) value = r.varint() !== 0;
      else r.skip(wt);
    }
    return value;
  }

  function readFeatureTags(buf, s, e) {
    const r = new Reader(buf);
    r.pos = s;
    const tags = [];
    while (r.pos < e) {
      const tag = r.varint(), field = tag >> 3, wt = tag & 7;
      if (field === 2 && wt === 2) {
        const n = r.varint();
        const end = r.pos + n;
        while (r.pos < end) tags.push(r.varint());
      } else r.skip(wt);
    }
    return tags;
  }

  function readLayer(buf, s, e, layerName, out) {
    const r = new Reader(buf);
    r.pos = s;
    let name = '';
    const keys = [], values = [], features = [];
    while (r.pos < e) {
      const tag = r.varint(), field = tag >> 3, wt = tag & 7;
      if (wt !== 2) { r.skip(wt); continue; }
      const n = r.varint(), start = r.pos;
      r.pos += n;
      if (field === 1) name = utf8(buf, start, start + n);
      else if (field === 3) keys.push(utf8(buf, start, start + n));
      else if (field === 4) values.push(readValue(buf, start, start + n));
      else if (field === 2) features.push(readFeatureTags(buf, start, start + n));
    }
    if (name !== layerName) return;
    for (const tags of features) {
      const props = {};
      for (let i = 0; i + 1 < tags.length; i += 2) props[keys[tags[i]]] = values[tags[i + 1]];
      out.push(props);
    }
  }

  function decodeTileAttributes(arrayBuffer, layerName) {
    const buf = new Uint8Array(arrayBuffer);
    const r = new Reader(buf);
    const out = [];
    while (r.pos < buf.length) {
      const tag = r.varint(), field = tag >> 3, wt = tag & 7;
      if (field === 3 && wt === 2) {
        const n = r.varint(), start = r.pos;
        r.pos += n;
        readLayer(buf, start, start + n, layerName, out);
      } else r.skip(wt);
    }
    return out;
  }


  function tileRange(header, z) {
    const n = Math.pow(2, z);
    const clamp = (v) => Math.min(n - 1, Math.max(0, v));
    const xOf = (lon) => clamp(Math.floor((lon + 180) / 360 * n));
    const yOf = (lat) => {
      const r = lat * Math.PI / 180;
      return clamp(Math.floor((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * n));
    };
    return { x0: xOf(header.minLon), x1: xOf(header.maxLon), y0: yOf(header.maxLat), y1: yOf(header.minLat) };
  }

  async function loadTowns(pm, layerName) {
    const header = await pm.getHeader();
    const z = Math.max(header.minZoom, C.choropleth.statsZoom);
    const range = tileRange(header, z);
    const jobs = [];
    for (let x = range.x0; x <= range.x1; x++) {
      for (let y = range.y0; y <= range.y1; y++) {
        jobs.push(pm.getZxy(z, x, y).then((tile) => (tile ? decodeTileAttributes(tile.data, layerName) : [])));
      }
    }
    const byTown = new Map();
    for (const props of (await Promise.all(jobs)).flat()) {
      if (!byTown.has(props.unit_id)) byTown.set(props.unit_id, props);
    }
    if (!byTown.size) throw new Error('No town attributes found in ' + C.sources.towns.url);
    return byTown;
  }

  async function loadNotAssigned() {
    const response = await fetch(C.notAssigned.url);
    if (!response.ok) throw new Error(C.notAssigned.url + ': HTTP ' + response.status);
    const rows = await response.json();
    const sum = (key) => rows.reduce((s, r) => s + (Number(r[key]) || 0), 0);
    notAssigned = {
      rows,
      claims_all: sum('claims_all'), paid_all: sum('paid_all'),
      policies_first: sum('policies_first'), policies_ref: sum('policies_ref'),
      refDate: rows.length ? rows[0].ref_date : null,
      firstDate: rows.length ? rows[0].first_date : null,
      sinceYear: rows.length ? rows[0].since_year : null,
    };
  }

  // The area's name is on its outline (transform 50 takes it from the lake):
  // 'rhode_island' is shown as 'Rhode Island'
  async function loadAoiName(pm, layerName) {
    const header = await pm.getHeader();
    const range = tileRange(header, header.minZoom);
    const tile = await pm.getZxy(header.minZoom, range.x0, range.y0);
    const found = tile ? decodeTileAttributes(tile.data, layerName) : [];
    if (!found.length || !found[0].name) throw new Error('No area name in ' + C.sources.aoi_outline.url);
    return String(found[0].name).split('_').map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
  }

  // The button under the zoom buttons: back to the whole area, north up. The
  // extent is the area outline's own, from its PMTiles header.
  function homeControl(header) {
    const bounds = [[header.minLon, header.minLat], [header.maxLon, header.maxLat]];
    let box = null;
    return {
      onAdd: (m) => {
        box = el('div', 'maplibregl-ctrl maplibregl-ctrl-group');
        const btn = el('button', 'home-button');
        btn.type = 'button';
        btn.title = C.map.homeLabel;
        btn.setAttribute('aria-label', C.map.homeLabel);
        btn.innerHTML = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">' +
          '<path fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" ' +
          'd="M3 11 12 3.5 21 11M5.5 9.5V20h13V9.5M10 20v-6h4v6"/></svg>';
        btn.addEventListener('click', () => {
          // Close the selected unit (back to the ranked list), and drop the
          // space a phone's sheet took from the map before fitting
          clearTown();
          resetBasemap();
          m.setPadding({ top: 0, right: 0, bottom: 0, left: 0 });
          m.fitBounds(bounds, { padding: C.map.fitPadding, bearing: 0, pitch: 0, duration: 400 });
        });
        box.appendChild(btn);
        return box;
      },
      onRemove: () => box.remove(),
    };
  }

  // ------------------------------------------------------------- timeline
  // Under the map on a wide screen. On a phone: under Selection, or, while a
  // unit is selected, at the bottom of its details sheet.
  function placeTimeline() {
    const strip = $('timeline');
    if (!isPhone()) {
      if (strip.parentElement !== $('map-column')) $('map-column').appendChild(strip);
    } else if (selected) {
      if (strip.parentElement !== $('town')) $('town').appendChild(strip);
    } else {
      const selection = document.querySelector('.selection');
      if (selection.nextElementSibling !== strip) selection.after(strip);
    }
  }

  function showTimeline() {
    placeTimeline();
    const props = selected && towns.get(selected);
    if (props) timeline.show(selected, props.unit_name || selected);
    else timeline.show(C.timeline.aoiId, aoiName);
  }

  // ------------------------------------------------------ values and classes
  function quantile(sorted, q) {
    const idx = (sorted.length - 1) * q;
    const lo = Math.floor(idx), hi = Math.ceil(idx);
    return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
  }
  const roundSig = (x, digits) => {
    const p = Math.pow(10, Math.floor(Math.log10(x)) - (digits - 1));
    return Math.round(x / p) * p;
  };

  // Quantile breaks of the non-zero values, rounded to 2 significant digits.
  // Fewer than the wanted classes when the data has too few distinct values.
  function computeBreaks(values, nClasses, format) {
    const positive = values.filter((v) => v > 0).sort((a, b) => a - b);
    if (!positive.length) return [];
    const min = positive[0], max = positive[positive.length - 1];
    const breaks = [];
    for (let i = 1; i < nClasses; i++) {
      let b = roundSig(quantile(positive, i / nClasses), 2);
      if (format === 'int') b = Math.max(1, Math.round(b));
      if (b > min && b <= max && (!breaks.length || b > breaks[breaks.length - 1])) breaks.push(b);
    }
    return breaks;
  }

  // k colors from the palette, spread evenly from light to dark
  function pickColors(palette, k) {
    if (k === 1) return [palette[palette.length - 1]];
    return Array.from({ length: k }, (_, j) => palette[Math.round(j * (palette.length - 1) / (k - 1))]);
  }

  // The classes of a measure: the breaks and the colors (and, for a fixed
  // measure, the labels). Quantile breaks of a band measure come from the
  // basis band, so the three bands share colors for the same amount.
  function classesFor(metric) {
    const ch = C.choropleth;
    if (metric.method === 'fixed') {
      return { breaks: metric.breaks, colors: metric.palette || ch.palette, labels: metric.labels };
    }
    const band = metric.kind === 'band' ? bandById(ch.basisBand) : null;
    const col = metricColumn(metric, band);
    const values = Array.from(towns.values()).map((p) => valueOf(p, col)).filter((v) => v !== null);
    const breaks = computeBreaks(values, ch.classes, metric.format);
    return { breaks, colors: pickColors(ch.palette, breaks.length + 1), labels: null };
  }

  // ------------------------------------------------------------ expressions
  // A town with no value (the column is left out of its tile) is grey, hatched
  // when the measure has a "missing" text; 0 is "None" when the measure says so.
  function colorExpression(metric, col, cls) {
    const ch = C.choropleth;
    const v = ['to-number', ['get', col], 0];
    const classed = cls.breaks.length
      ? ['step', v, cls.colors[0]].concat(cls.breaks.flatMap((b, i) => [b, cls.colors[i + 1]]))
      : cls.colors[0];
    const missing = metric.missing ? ch.noValueColor : ch.noneColor;
    const body = metric.zeroIsNone ? ['case', ['<=', v, 0], ch.noneColor, classed] : classed;
    return ['case', ['!', ['has', col]], missing, body];
  }

  const hatchFilter = (metric, col) =>
    (metric.missing ? ['!', ['has', col]] : ['==', ['get', 'unit_id'], '']);

  // ------------------------------------------------------------------ icons
  // The pattern drawn over a town with no value: diagonal lines, seamless
  function drawHatch(h) {
    const s = h.size;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = s;
    const ctx = canvas.getContext('2d');
    ctx.strokeStyle = h.color;
    ctx.lineWidth = h.width;
    ctx.beginPath();
    ctx.moveTo(0, s); ctx.lineTo(s, 0);
    ctx.moveTo(-s / 2, s / 2); ctx.lineTo(s / 2, -s / 2);
    ctx.moveTo(s / 2, s * 1.5); ctx.lineTo(s * 1.5, s / 2);
    ctx.stroke();
    return ctx.getImageData(0, 0, s, s);
  }

  // ------------------------------------------------------------------- help
  // A "?" button with a small pop-out, filled into host. Native popover: the
  // button toggles it, and Esc or a click elsewhere closes it.
  let helpCount = 0;
  function makeHelp(host, label) {
    const id = 'help-' + (++helpCount);
    const btn = el('button', 'help', '?');
    btn.type = 'button';
    btn.setAttribute('popovertarget', id);
    btn.setAttribute('aria-label', label);
    const pop = el('div', 'pop');
    pop.id = id;
    pop.popover = 'auto';
    pop.addEventListener('toggle', (e) => {
      if (e.newState !== 'open') return;
      const r = btn.getBoundingClientRect();
      const clamp = (v, max) => Math.max(8, Math.min(v, max));
      const below = r.bottom + 4;
      const top = below + pop.offsetHeight > window.innerHeight - 8 ? r.top - pop.offsetHeight - 4 : below;
      pop.style.left = clamp(r.right - pop.offsetWidth, window.innerWidth - pop.offsetWidth - 8) + 'px';
      pop.style.top = clamp(top, window.innerHeight - pop.offsetHeight - 8) + 'px';
    });
    host.replaceChildren(btn, pop);
    return { set: (paragraphs) => pop.replaceChildren(...paragraphs.map((text) => el('p', null, fill(text)))) };
  }
  let timelineHelp = null;
  let bandHelp = null, rankingHelp = null, notAssignedHelp = null, layersHelp = null;

  // The map scale at a zoom level and latitude, as "1:n" to two digits:
  // MapLibre's 512 px tiles on a 96 dpi screen (0.2646 mm per pixel)
  function scaleAt(zoom, lat) {
    const metresPerPixel = 40075016.686 * Math.cos(lat * Math.PI / 180) / (512 * Math.pow(2, zoom));
    return '1:' + roundSig(metresPerPixel / 0.0002646, 2).toLocaleString('en-US');
  }

  // ------------------------------------------------------------------ layers
  function firstLabelLayerId() {
    const layer = map.getStyle().layers.find((l) => l.type === 'symbol' && l.layout && l.layout['text-field']);
    return layer ? layer.id : undefined;
  }

  function addOverlay(overlay, beforeLabels) {
    const visible = overlaySwitch(overlay.id).checked ? 'visible' : 'none';
    for (const spec of overlay.layers) {
      map.addLayer(
        Object.assign({ source: overlay.source }, spec, {
          layout: Object.assign({}, spec.layout, { visibility: visible }),
        }),
        overlay.belowLabels ? beforeLabels : undefined
      );
    }
  }

  function addMapLayers(sourceUrls) {
    for (const id of Object.keys(C.sources)) {
      map.addSource(id, { type: 'vector', url: 'pmtiles://' + sourceUrls[id] });
    }
    map.addImage('hatch', drawHatch(C.choropleth.hatch), { pixelRatio: 2 });

    const before = firstLabelLayerId();
    const ch = C.choropleth;
    const src = { source: ch.source, 'source-layer': C.sources[ch.source].layer };
    map.addLayer(Object.assign({
      id: 'towns-fill', type: 'fill',
      paint: { 'fill-color': ch.noneColor, 'fill-opacity': ch.fillOpacity },
    }, src), before);
    map.addLayer(Object.assign({
      id: 'towns-hatch', type: 'fill',
      filter: ['==', ['get', 'unit_id'], ''],
      paint: { 'fill-pattern': 'hatch', 'fill-opacity': ch.fillOpacity },
    }, src), before);
    map.addLayer(Object.assign({
      id: 'towns-casing', type: 'line', layout: { 'line-join': 'round' },
      paint: { 'line-color': ch.outline.casing.color, 'line-width': ch.outline.casing.width, 'line-opacity': ch.outline.casing.opacity },
    }, src), before);
    map.addLayer(Object.assign({
      id: 'towns-outline', type: 'line', layout: { 'line-join': 'round' },
      paint: { 'line-color': ch.outline.line.color, 'line-width': ch.outline.line.width, 'line-opacity': ch.outline.line.opacity },
    }, src), before);

    C.overlays.filter((o) => !o.aboveSelected).forEach((o) => addOverlay(o, before));
    // The area-of-interest outline: above the towns and the flood zones, below the labels
    const aoi = C.aoiOutline;
    map.addLayer({
      id: 'aoi-outline', type: 'line', source: aoi.source, 'source-layer': C.sources[aoi.source].layer,
      layout: { 'line-join': 'round' },
      paint: {
        'line-color': aoi.color,
        'line-opacity': aoi.opacity,
        'line-width': ['interpolate', ['linear'], ['zoom']].concat(aoi.width.flat()),
      },
    }, before);
    map.addLayer(Object.assign({
      id: 'towns-selected', type: 'line',
      filter: ['==', ['get', 'unit_id'], ''],
      layout: { 'line-join': 'round' },
      paint: { 'line-color': P.selection.color, 'line-width': P.selection.width, 'line-opacity': P.selection.opacity },
    }, src), before);
    C.overlays.filter((o) => o.aboveSelected).forEach((o) => addOverlay(o, before));
  }

  // ---------------------------------------------------------------- controls
  const popupOpens = (o) => !o.popupFrom || map.getZoom() >= o.popupFrom;

  // Click a feature of an overlay that has a popup: the text comes from the
  // builder named in config.js. Built with text nodes, never HTML strings.
  function addPopups() {
    // Topmost overlay first: the ones drawn above the selected-town outline, then the rest
    const ordered = C.overlays.filter((o) => o.popup)
      .sort((a, b) => Number(!!b.aboveSelected) - Number(!!a.aboveSelected));
    const clickable = (o) => o.layers
      .filter((l) => ['fill', 'circle', 'symbol'].includes(l.type)).map((l) => l.id);

    // A small box around the click, so a tap can hit a point
    const hit = (point, o) => {
      if (!popupOpens(o)) return [];
      const big = o.layers.some((l) => l.type !== 'fill');
      const r = big ? 8 : 0;
      return map.queryRenderedFeatures(
        r ? [[point.x - r, point.y - r], [point.x + r, point.y + r]] : point,
        { layers: clickable(o).filter((id) => map.getLayer(id) && map.getLayoutProperty(id, 'visibility') !== 'none') });
    };

    map.on('mousemove', (e) => {
      const over = ordered.some((o) => hit(e.point, o).length) || map.queryRenderedFeatures(e.point, { layers: ['towns-fill'] }).length;
      map.getCanvas().style.cursor = over ? 'pointer' : '';
    });
    map.on('click', (e) => {
      for (const overlay of ordered) {
        const features = hit(e.point, overlay);
        if (!features.length) continue;
        const builder = C[overlay.popup];
        const { title, lines } = builder.rows(features[0].properties, FORMATS_FULL);
        const box = document.createElement('div');
        box.className = 'popup';
        const h = document.createElement('p');
        h.className = 'popup-title';
        h.textContent = title;
        box.appendChild(h);
        const dl = document.createElement('dl');
        for (const [label, value] of lines) {
          const row = document.createElement('div');
          if (label) {
            const dt = document.createElement('dt');
            dt.textContent = label;
            row.appendChild(dt);
          }
          const dd = document.createElement('dd');
          if (value && typeof value === 'object') {
            const a = document.createElement('a');
            a.href = value.href;
            a.textContent = value.text;
            a.target = '_blank';
            a.rel = 'noopener noreferrer';
            dd.appendChild(a);
          } else {
            dd.textContent = value;
            if (!label) dd.className = 'popup-lead';
          }
          row.appendChild(dd);
          dl.appendChild(row);
        }
        box.appendChild(dl);
        const where = features[0].geometry && features[0].geometry.type === 'Point'
          ? features[0].geometry.coordinates : e.lngLat;
        new maplibregl.Popup({ maxWidth: '300px' }).setLngLat(where).setDOMContent(box).addTo(map);
        return;   // the topmost overlay wins; the town panel stays as it is
      }
    });
  }

  // The Measure list, grouped. Built again once the dates have loaded, because
  // a label can carry the first year of the claims window.
  function renderMetricSelect() {
    const select = $('metric-select');
    select.replaceChildren();
    for (const key of Object.keys(C.groups)) {
      const group = document.createElement('optgroup');
      group.label = fill(C.groups[key]);
      for (const metric of C.metrics.filter((m) => m.group === key)) {
        const opt = document.createElement('option');
        opt.value = metric.id;
        opt.textContent = fill(metric.shortLabel || metric.label);
        group.appendChild(opt);
      }
      select.appendChild(group);
    }
    select.value = state.metric;
  }

  function buildControls() {
    $('legend-heading').textContent = C.text.legend;
    $('layers-heading').textContent = C.text.layers;
    $('selection-heading').textContent = C.text.selection;
    $('band-heading').textContent = C.text.band;
    $('metric-label').textContent = C.text.measure;
    bandHelp = makeHelp($('band-help'), C.text.bandHelp);
    makeHelp($('basemap-help'), BM.helpLabel).set(BM.help);
    layersHelp = makeHelp($('layers-help'), C.layersHelp.label);
    rankingHelp = makeHelp($('ranking-help'), C.ranking.helpLabel);
    notAssignedHelp = makeHelp($('ranking-note-help'), fill(C.ranking.notAssignedHelpLabel));

    const bandBox = $('band-buttons');
    for (const band of C.bands) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = band.shortLabel;
      btn.title = band.label;
      btn.setAttribute('aria-label', band.label);
      btn.dataset.band = band.id;
      btn.addEventListener('click', () => { state.band = band.id; update(); });
      bandBox.appendChild(btn);
    }

    buildBasemapControl();

    renderMetricSelect();
    $('metric-select').addEventListener('change', () => { state.metric = $('metric-select').value; update(); });

    buildLayerToggles();
    buildTabs();

    const toggle = $('ranking-toggle');
    const open = (yes) => {
      toggle.setAttribute('aria-expanded', String(yes));
      $('ranking-body').hidden = !yes;
    };
    toggle.addEventListener('click', () => open(toggle.getAttribute('aria-expanded') !== 'true'));
    open(!isPhone() || C.ranking.openOnPhone);

    timeline = window.Timeline.create({
      config: C.timeline,
      formats: FORMATS,
      dates: () => ({ refDate: notAssigned && notAssigned.refDate, dateText }),
    });
    timelineHelp = makeHelp($('tl-help'), C.timeline.helpLabel);
    timelineHelp.set(C.timeline.help);
    window.matchMedia(P.phoneMedia).addEventListener('change', () => { if (towns) placeTimeline(); });
    placeTimeline();

    buildAbout();
  }

  // The layer switches in the order of layerList, each with its own legend rows
  // under it; the color key shared by building outlines and structure points goes
  // after the last layer it covers
  function buildLayerToggles() {
    const box = $('layer-toggles');
    const keyed = C.colorKey.columns.map((c) => c.overlay);
    const lastKeyed = C.layerList.filter((id) => keyed.includes(id)).pop();
    for (const id of C.layerList) {
      const overlay = C.overlays.find((o) => o.id === id);
      const label = el('label', 'toggle');
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.checked = !overlay.auto && !!overlay.defaultOn;
      input.dataset.overlay = overlay.id;
      input.addEventListener('change', () => {
        showOverlay(overlay, input.checked);
        renderKeys();
      });
      label.append(input, el('span', null, overlay.label));
      box.appendChild(label);
      if (overlay.legend) {
        const rows = el('div', 'layer-key');
        rows.dataset.key = overlay.id;
        for (const row of overlay.legend) rows.appendChild(legendRow(row.kind, row.color, row.label));
        box.appendChild(rows);
      }
      if (id === lastKeyed) box.appendChild(buildColorKey());
    }
    renderKeys();
  }

  const overlaySwitch = (id) => document.querySelector('input[data-overlay="' + id + '"]');
  function showOverlay(overlay, on) {
    for (const spec of overlay.layers) map.setLayoutProperty(spec.id, 'visibility', on ? 'visible' : 'none');
  }

  // Automatic switching: detailed streets and the layers with "auto" change by
  // themselves only when the zoom crosses one of their thresholds. Each keeps
  // how many of its thresholds the zoom is at or past; between changes of that
  // number, whatever the viewer chose stays.
  const zoomSteps = {};
  function crossed(key, thresholds) {
    const z = map.getZoom();
    const step = thresholds.filter((t) => z >= t).length;
    const changed = zoomSteps[key] !== step;
    zoomSteps[key] = step;
    return changed;
  }

  function followZoom() {
    const z = map.getZoom();
    let layersChanged = false;
    for (const overlay of C.overlays.filter((o) => o.auto)) {
      const { on, off } = overlay.auto;
      const input = overlaySwitch(overlay.id);
      const drawsFrom = Math.min(...overlay.layers.map((l) => l.minzoom || 0));
      if (crossed(overlay.id, off === undefined ? [on] : [on, off])) {
        input.checked = z >= on && (off === undefined || z < off);
        showOverlay(overlay, input.checked);
        layersChanged = true;
      }
      input.disabled = z < drawsFrom;
    }
    if (layersChanged) renderKeys();
    if (crossed('detail', [BM.detailZoom])) {
      state.detail = z >= BM.detailZoom;
      applyBasemap();
    }
  }

  function buildColorKey() {
    const K = C.colorKey;
    const table = el('table', 'color-key');
    table.id = 'color-key';
    const head = el('tr');
    head.appendChild(Object.assign(el('th', null, K.heading), { scope: 'col' }));
    for (const col of K.columns) head.appendChild(Object.assign(el('th', 'mid', col.label), { scope: 'col' }));
    table.appendChild(el('thead')).appendChild(head);
    const body = table.appendChild(el('tbody'));
    for (const r of K.rows) {
      const row = el('tr');
      row.appendChild(Object.assign(el('th', null, r.label), { scope: 'row' }));
      for (const col of K.columns) {
        const cell = el('td', 'mid');
        if (r[col.overlay]) {
          const sym = el('span', 'sym ' + (col.kind === 'swatch' ? '' : col.kind));
          // a dashed row is an edge only, with no fill: a dashed outline for a
          // swatch, a ring for a point
          if (r.dashed) { sym.classList.add(col.kind === 'swatch' ? 'dashed' : 'ring'); sym.style.borderColor = r[col.overlay]; }
          else sym.style.background = r[col.overlay];
          cell.appendChild(sym);
        } else {
          cell.textContent = '\u2013';
        }
        row.appendChild(cell);
      }
      body.appendChild(row);
    }
    return table;
  }

  // Legend rows and the color key show only while their layer is on
  function renderKeys() {
    const on = (id) => overlaySwitch(id).checked;
    document.querySelectorAll('.layer-key').forEach((k) => { k.hidden = !on(k.dataset.key); });
    const key = $('color-key');
    if (key) key.hidden = !C.colorKey.columns.some((c) => on(c.overlay));
  }

  // ---------------------------------------------------------------- basemap
  const BM = C.basemaps;
  let lightIds = [], streetsIds = [];   // the merged style's two layer groups
  let basemapRanges = {};               // each basemap layer's own zoom range
  let noteEl = null;

  function storedBasemap() {
    let id = null;
    try { id = localStorage.getItem(BM.storageKey); } catch (e) { /* storage blocked: use the default */ }
    return BM.options.some((o) => o.id === id) ? id : BM.defaultId;
  }

  async function fetchJson(url) {
    const response = await fetch(url);
    if (!response.ok) throw new Error(url + ': HTTP ' + response.status);
    return response.json();
  }

  // One style from the two: same sources, sprite and fonts, layer ids prefixed
  // with light: and streets:. Order: each style's lower layers (fills, lines),
  // then each style's symbols (labels and icons) on top, so the data layers,
  // added before the first label, sit above every road and below every label.
  async function buildBasemapStyle() {
    const [light, streets] = await Promise.all([fetchJson(BM.styles.light), fetchJson(BM.styles.streets)]);
    for (const key of ['sprite', 'glyphs']) {
      if (light[key] !== streets[key]) throw new Error('The two basemap styles use different ' + key + '; they cannot be merged.');
    }
    for (const id of Object.keys(light.sources)) {
      if (id in streets.sources && JSON.stringify(light.sources[id]) !== JSON.stringify(streets.sources[id])) {
        throw new Error('The two basemap styles define the source ' + id + ' differently; they cannot be merged.');
      }
    }
    const tag = (layers, prefix) => layers.map((l) => Object.assign({}, l, { id: prefix + l.id }));
    // The water fill of each style, without the kinds in hideWater
    const dry = (layers) => {
      if (!layers.some((l) => l.id === 'water')) throw new Error('A basemap style has no water layer to filter.');
      return layers.map((l) => {
        if (l.id !== 'water') return l;
        const keep = ['!', ['in', ['get', 'class'], ['literal', BM.hideWater]]];
        return Object.assign({}, l, { filter: l.filter ? ['all', l.filter, keep] : keep });
      });
    };
    const L = tag(dry(light.layers), 'light:'), S = tag(dry(streets.layers), 'streets:');
    const low = (layers) => layers.filter((l) => l.type !== 'symbol');
    const sym = (layers) => layers.filter((l) => l.type === 'symbol');
    lightIds = L.map((l) => l.id);
    streetsIds = S.map((l) => l.id);
    basemapRanges = {};
    for (const l of L.concat(S)) basemapRanges[l.id] = [l.minzoom === undefined ? 0 : l.minzoom, l.maxzoom === undefined ? 24 : l.maxzoom];
    return {
      version: 8,
      sprite: light.sprite,
      glyphs: light.glyphs,
      sources: Object.assign({}, light.sources, streets.sources),
      layers: low(L).concat(low(S), sym(L), sym(S)),
    };
  }

  function buildBasemapControl() {
    $('basemap-heading').textContent = BM.heading;
    const box = $('basemap-options');
    for (const opt of BM.options) {
      const label = el('label', 'radio');
      const input = document.createElement('input');
      input.type = 'radio';
      input.name = 'basemap';
      input.value = opt.id;
      input.checked = opt.id === state.basemap;
      input.addEventListener('change', () => {
        if (!input.checked) return;
        state.basemap = opt.id;
        try { localStorage.setItem(BM.storageKey, opt.id); } catch (e) { /* not remembered */ }
        applyBasemap();
      });
      const name = opt.id === 'imagery' && BM.localImagery ? BM.localImagery.label : opt.label;
      label.append(input, el('span', null, name));
      box.appendChild(label);
      // The detail switch belongs to the street basemap: right under it
      if (opt.id === 'street') {
        const sub = el('label', 'toggle sub');
        const check = document.createElement('input');
        check.type = 'checkbox';
        check.id = 'basemap-detail';
        check.addEventListener('change', () => {
          state.detail = check.checked;
          applyBasemap();
        });
        sub.append(check, el('span', null, BM.detail.label));
        box.appendChild(sub);
      }
    }
  }

  // Back to the street map, with detailed streets following the zoom again
  function resetBasemap() {
    state.basemap = 'street';
    try { localStorage.setItem(BM.storageKey, state.basemap); } catch (e) { /* not remembered */ }
    document.querySelector('input[name="basemap"][value="street"]').checked = true;
    state.detail = map.getZoom() >= BM.detailZoom;
    applyBasemap();
  }

  // The imagery layer sits just below the Liberty style's first road layer:
  // its land and water fills (and the park outlines and river lines among them)
  // are underneath, its roads, boundaries and labels on top. It fades out
  // between maxzoom and fadeToZoom; the Liberty style underneath shows through.
  function addImagery(bounds) {
    const im = BM.imagery;
    const local = BM.localImagery;
    // The USGS layer fades out past its sharpest zoom; under local imagery it
    // stays longer, to show while those tiles load
    const fadeFrom = local ? local.usgsUntil : im.maxzoom;
    const fadeTo = fadeFrom + (im.fadeToZoom - im.maxzoom);
    map.addSource('imagery', {
      type: 'raster', tiles: im.tiles, tileSize: im.tileSize, maxzoom: im.maxzoom, attribution: im.attribution,
    });
    const firstRoad = map.getStyle().layers.find((l) =>
      l.id.startsWith('streets:') && l.type === 'line' && l['source-layer'] === 'transportation');
    if (!firstRoad) throw new Error('The Liberty style has no road layer to put the imagery under.');
    map.addLayer({
      id: 'imagery', type: 'raster', source: 'imagery',
      layout: { visibility: 'none' },
      paint: { 'raster-opacity': ['interpolate', ['linear'], ['zoom'], fadeFrom, 1, fadeTo, 0] },
    }, firstRoad.id);

    // The area's own imagery, if it has one: above the USGS layer, asked for
    // only inside the area's extent. The config's zooms are map zooms; 256 px
    // tiles are one tile level deeper than the map zoom.
    if (local) {
      map.addSource('imagery-local', {
        type: 'raster', tiles: local.tiles, tileSize: 256, bounds,
        minzoom: local.minzoom, maxzoom: local.maxzoom + 1, attribution: local.attribution,
      });
      const layer = {
        id: 'imagery-local', type: 'raster', source: 'imagery-local',
        minzoom: local.minzoom, layout: { visibility: 'none' },
      };
      // A layer's maxzoom is where it stops showing: none needed at the map's own
      if (local.maxzoom < C.map.maxZoom) layer.maxzoom = local.maxzoom;
      map.addLayer(layer, firstRoad.id);
    }

    noteEl = document.createElement('div');
    noteEl.className = 'map-note';
    noteEl.hidden = true;
    noteEl.textContent = local ? local.note.replace('{zoom}', local.minzoom) : im.note.replace('{zoom}', im.maxzoom);
    map.getContainer().appendChild(noteEl);
  }

  // Basemap layers that are never shown (see hideLayers in config.js)
  function hiddenBasemapLayer(id) {
    return BM.hideLayers.includes(id.replace(/^(light|streets):/, ''));
  }

  // Show or hide a basemap layer, within an optional zoom window that is
  // intersected with the layer's own range
  function setBasemapLayer(id, visible, lo, hi) {
    const own = basemapRanges[id];
    if (hiddenBasemapLayer(id)) visible = false;
    const min = Math.max(own[0], lo === undefined ? 0 : lo);
    const max = Math.min(own[1], hi === undefined ? 24 : hi);
    if (!visible || min >= max) {
      map.setLayoutProperty(id, 'visibility', 'none');
      return;
    }
    map.setLayoutProperty(id, 'visibility', 'visible');
    map.setLayerZoomRange(id, min, max);
  }

  // Street map. While the detail switch agrees with the zoom (the automatic
  // state), Positron is drawn below detailZoom and Liberty from it by layer zoom
  // ranges, which the map evaluates every frame, so they swap at exactly that
  // zoom with no flash. When the viewer has set it the other way, one set is
  // drawn at every zoom. Imagery: the Liberty set plus the imagery layer; the
  // switch is greyed out and shows on, as Liberty's roads and labels are drawn.
  function applyBasemap() {
    const imagery = state.basemap === 'imagery';
    const T = BM.detailZoom;
    const automatic = !imagery && state.detail === (map.getZoom() >= T);
    for (const id of lightIds) {
      if (automatic) setBasemapLayer(id, true, 0, T);
      else setBasemapLayer(id, !imagery && !state.detail);
    }
    for (const id of streetsIds) {
      if (automatic) setBasemapLayer(id, true, T, 24);
      else setBasemapLayer(id, imagery || state.detail);
    }
    const check = $('basemap-detail');
    check.checked = imagery || state.detail;
    check.disabled = imagery;
    for (const id of ['imagery', 'imagery-local']) {
      if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', imagery ? 'visible' : 'none');
    }
    noteEl.hidden = !imagery;
    const f = C.choropleth.fade;
    const full = imagery ? BM.imagery.fillOpacity : C.choropleth.fillOpacity;
    for (const id of ['towns-fill', 'towns-hatch']) {
      map.setPaintProperty(id, 'fill-opacity',
        ['interpolate', ['linear'], ['zoom'], f.fullUntil, full, f.noneBy, 0]);
    }
  }

  // MapLibre opens a compact attribution the first time it fills it; close it
  // that once, so only the "i" button shows until it is clicked
  function collapseAttribution() {
    const box = $('map').querySelector('.maplibregl-ctrl-attrib');
    const close = () => {
      if (!box.classList.contains('maplibregl-compact-show')) return false;
      box.classList.remove('maplibregl-compact-show');
      box.removeAttribute('open');
      return true;
    };
    if (close()) return;
    new MutationObserver((changes, watcher) => { if (close()) watcher.disconnect(); })
      .observe(box, { attributes: true, attributeFilter: ['class'] });
  }

  // The credit that is always visible, in a corner of the map (style.css)
  function addShortCredit() {
    const link = el('a', 'map-credit', C.shortCredit.text);
    link.href = C.shortCredit.url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    map.getContainer().appendChild(link);
  }

  // ------------------------------------------------------------------- about
  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  // A string with **bold**, [label](https://…) and [label](#id) as nodes. Data
  // values only ever become text, never markup
  function rich(node, text) {
    const pattern = /\*\*(.+?)\*\*|\[([^\]]+)\]\(([^)\s]+)\)/g;
    let last = 0;
    for (const m of text.matchAll(pattern)) {
      node.append(text.slice(last, m.index));
      last = m.index + m[0].length;
      if (m[1] !== undefined) { node.appendChild(el('strong', null, m[1])); continue; }
      const a = node.appendChild(el('a', null, m[2]));
      a.href = m[3];
      if (m[3].startsWith('#')) {
        a.addEventListener('click', (e) => { e.preventDefault(); jumpTo(m[3].slice(1)); });
      } else {
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
      }
    }
    node.append(text.slice(last));
    return node;
  }
  // Scrolls the dialog's own text, and moves the keyboard there; the page's
  // address is left alone
  function jumpTo(id) {
    const target = $('about-' + id);
    target.tabIndex = -1;
    target.scrollIntoView({ block: 'start' });
    target.focus({ preventScroll: true });
  }

  function countyLines(template) {
    if (!notAssigned || !notAssigned.rows.length) {
      return notAssignedFailed ? el('p', null, fill(C.ranking.notAssignedFailed)) : null;
    }
    const ul = el('ul');
    const paid = sharedUnit(notAssigned.rows.map((r) => r.paid_all));
    for (const r of notAssigned.rows) {
      const line = fill(template)
        .replace('{name}', r.unit_name)
        .replace('{claims_all}', FORMATS.n(r.claims_all, 'claim', 'claims'))
        .replace('{paid_all}', paid(r.paid_all))
        .replace('{policies_first}', FORMATS.n(r.policies_first, 'policy', 'policies'))
        .replace('{policies_ref}', FORMATS.int(r.policies_ref));
      ul.appendChild(el('li', null, line));
    }
    return ul;
  }

  // The dialog body is built from config.js each time the data arrive, so its
  // dates, shares and per-county lines are the data's, never typed
  function renderAbout() {
    const body = $('about-body');
    body.replaceChildren();
    for (const s of C.about.sections) {
      const heading = body.appendChild(el('h3', null, fill(s.heading)));
      if (s.id) heading.id = 'about-' + s.id;
      for (const block of s.blocks) {
        if (typeof block === 'string') body.appendChild(rich(el('p'), fill(block)));
        else if (block.sub) body.appendChild(el('h4', null, fill(block.sub)));
        else if (block.perCounty) {
          const lines = countyLines(block.perCounty);
          if (lines) body.appendChild(lines);
        } else {
          const list = body.appendChild(el(block.ol ? 'ol' : 'ul'));
          for (const item of block.ol || block.ul) {
            const li = list.appendChild(el('li'));
            if (item.id) li.id = 'about-' + item.id;
            rich(li, fill(item.text || item));
          }
        }
      }
    }
  }

  function buildAbout() {
    const A = C.about;
    const dialog = $('about');
    $('about-btn').textContent = A.button;
    $('about-title').textContent = A.title;
    $('about-close').textContent = A.closeText;
    $('about-close').setAttribute('aria-label', A.closeLabel);
    renderAbout();
    $('about-btn').addEventListener('click', () => { dialog.showModal(); $('about-body').scrollTop = 0; });
    $('about-close').addEventListener('click', () => dialog.close());
    // A click on the dimmed backdrop closes it too
    dialog.addEventListener('click', (e) => { if (e.target === dialog) dialog.close(); });
  }

  // ---------------------------------------------------------- details panel
  // Click a unit: its name and type, then tabs: the exposure table (every band
  // and the whole unit), insurance and claims. All text is in config.js
  // (townPanel); DOM nodes are built with textContent, never HTML strings.
  const tabNames = () => [P.exposure.tab].concat(P.sections.map((s) => s.tab));

  function buildTabs() {
    const bar = $('town-tabs');
    bar.setAttribute('aria-label', P.tabsLabel);
    const show = (i) => {
      state.tab = i;
      markTabs();
      bar.children[i].focus();
    };
    tabNames().forEach((name, i) => {
      const btn = el('button', 'tp-tab', name);
      btn.type = 'button';
      btn.id = 'tab-' + i;
      btn.setAttribute('role', 'tab');
      btn.setAttribute('aria-controls', 'pane-' + i);
      btn.addEventListener('click', () => show(i));
      btn.addEventListener('keydown', (e) => {
        const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
        if (step) { e.preventDefault(); show((i + step + bar.children.length) % bar.children.length); }
      });
      bar.appendChild(btn);
    });
  }

  function markTabs() {
    Array.from($('town-tabs').children).forEach((btn, i) => {
      btn.setAttribute('aria-selected', String(i === state.tab));
      btn.tabIndex = i === state.tab ? 0 : -1;
      $('pane-' + i).hidden = i !== state.tab;
    });
  }

  // A heading (or a line of text) with a "?" after it
  function headed(node, helpLabel, paragraphs) {
    const row = el('div', 'field-head');
    const host = el('span');
    row.append(node, host);
    makeHelp(host, fill(helpLabel)).set(paragraphs);
    return row;
  }

  function exposurePane(props, band) {
    const T = P.exposure;
    const table = el('table', 'tp-table');
    table.appendChild(el('caption', 'sr-only', T.caption));
    const head = el('tr');
    head.appendChild(Object.assign(el('th', null, T.measureColumn), { scope: 'col' }));
    for (const b of C.bands) {
      const th = Object.assign(el('th', 'num' + (b.id === band.id ? ' is-selected' : '')), { scope: 'col' });
      const pick = el('button', 'tp-band', T.bandHeadings[b.id]);
      pick.type = 'button';
      pick.dataset.band = b.id;
      pick.title = b.label;
      pick.setAttribute('aria-label', b.label);
      pick.setAttribute('aria-pressed', String(b.id === band.id));
      pick.addEventListener('click', () => {
        state.band = b.id;
        update();
        document.querySelector('#town-panes button[data-band="' + b.id + '"]').focus();
      });
      th.appendChild(pick);
      head.appendChild(th);
    }
    table.appendChild(el('thead')).appendChild(head);

    const body = table.appendChild(el('tbody'));
    const amount = (col, format) => {
      const v = valueOf(props, col);
      return v === null ? '\u2013' : FORMATS[format](v);
    };
    // One unit for a row of dollars: billions if any value is $1B or more
    const rowFormat = (r) => {
      if (r.format !== 'usdRow') return r.format;
      const values = C.bands.map((b) => valueOf(props, r.measure + '_' + b.suffix));
      return values.some((v) => v >= 1e9) ? 'usdB' : 'usdM';
    };
    for (const r of T.rows) {
      const row = el('tr');
      row.appendChild(Object.assign(el('th', r.sub ? 'sub' : '', r.label), { scope: 'row' }));
      for (const b of C.bands) {
        const cell = el('td', 'num' + (b.id === band.id ? ' is-selected' : ''));
        cell.appendChild(el('span', null, amount(r.measure + '_' + b.suffix, rowFormat(r))));
        const share = r.share ? valueOf(props, r.measure + '_' + b.suffix + '_share') : null;
        if (share !== null) cell.append(el('small', null, '(' + FORMATS.pct1(share) + ')'));
        row.appendChild(cell);
      }
      body.appendChild(row);
    }
    return [table, headed(el('p', 'tp-note', fill(T.legend)), T.helpLabel, T.help)];
  }

  // One unit for a group of dollar totals: billions if any of them is $1B or
  // more, otherwise millions
  const sharedUnit = (values) => (values.some((v) => Number(v) >= 1e9) ? FORMATS.usdB : FORMATS.usdM);
  const moneyFormats = (props, columns) =>
    Object.assign({}, FORMATS, { usd: sharedUnit(columns.map((col) => valueOf(props, col))) });

  function sectionPane(props, s) {
    const t = tokens();
    const x = { refDate: t.ref_date, firstDate: t.first_date, sinceYear: t.since_year };
    const dl = el('dl', 'tp-facts');
    for (const [label, value] of s.rows(props, s.money ? moneyFormats(props, s.money) : FORMATS, x)) {
      const row = el('div');
      row.append(el('dt', null, label), el('dd', null, value));
      dl.appendChild(row);
    }
    return [headed(el('h3', 'tp-h3', s.heading), s.helpLabel, s.notes), dl];
  }

  function renderTown() {
    markRanking();
    showTimeline();
    const section = $('town');
    const props = selected && towns.get(selected);
    document.querySelector('.panel-right').classList.toggle('has-town', !!props);
    section.dataset.state = props ? 'open' : 'empty';
    if (!props) return;
    const band = bandById(state.band);

    const title = $('town-title');
    title.textContent = props.unit_name || props.unit_id;
    if (props.unit_lsad) title.append(' ', el('span', 'tp-type', '(' + props.unit_lsad + ')'));
    const value = valueOf(props, 'value_all');
    $('town-totals').textContent = P.totals
      .replace('{buildings}', FORMATS.n(valueOf(props, 'buildings_all'), 'building', 'buildings'))
      .replace('{value}', FORMATS.usd(value));
    $('town-kind').textContent = P.kindNotes[props.unit_kind] || '';

    const panes = [exposurePane(props, band)].concat(P.sections.map((s) => sectionPane(props, s)));
    $('town-panes').replaceChildren(...panes.map((nodes, i) => {
      const pane = el('div', 'tp-pane');
      pane.id = 'pane-' + i;
      pane.setAttribute('role', 'tabpanel');
      pane.setAttribute('aria-labelledby', 'tab-' + i);
      pane.append(...nodes);
      return pane;
    }));
    markTabs();
  }

  // The unit's bounding box from its own attributes (transform 64), so it can
  // be zoomed to whether or not its tiles are loaded
  function unitBounds(props) {
    const b = ['bbox_xmin', 'bbox_ymin', 'bbox_xmax', 'bbox_ymax'].map((col) => valueOf(props, col));
    if (b.some((v) => v === null)) throw new Error('No bounding box for ' + props.unit_id + ' in ' + C.sources.towns.url);
    return [[b[0], b[1]], [b[2], b[3]]];
  }

  // fromList: chosen in the ranked list, so bring the whole unit into view
  function selectTown(id, lngLat, fromList) {
    if (!towns.has(id)) return;
    selected = id;
    map.setFilter('towns-selected', ['==', ['get', 'unit_id'], id]);
    renderTown();
    $('town-title').focus({ preventScroll: !isPhone() });
    // On a phone the sheet covers the lower part of the map: pad by the part that overlaps
    const overlap = isPhone()
      ? Math.max(0, $('map').getBoundingClientRect().bottom - $('town').getBoundingClientRect().top) : 0;
    if (fromList) {
      map.fitBounds(unitBounds(towns.get(id)),
        { padding: { top: 40, left: 40, right: 40, bottom: 40 + overlap }, duration: 400, maxZoom: 12 });
    } else if (lngLat && isPhone()) {
      // On a phone the sheet covers the bottom of the map: keep the clicked spot in view
      map.easeTo({ center: lngLat, padding: { bottom: overlap }, duration: 300 });
    }
  }

  // ------------------------------------------------------------ ranked list
  function renderRanking() {
    const R = C.ranking;
    const band = bandById(state.band);
    const metric = metricById(state.metric);
    const col = metricColumn(metric, band);
    const name = fill(metric.label);
    const bandText = metric.kind === 'band' ? ', ' + band.label : '';
    const text = (s) => fill(s.replace('{metric}', name).replace('{band}', bandText));
    $('ranking-toggle').textContent = fill(R.heading);
    rankingHelp.set([text(R.intro)].concat(metric.rank === 'asc' ? [R.introAsc] : []));

    const rows = Array.from(towns.values()).map((p) => ({ p, v: valueOf(p, col) }));
    const byName = (a, b) => String(a.p.unit_name).localeCompare(String(b.p.unit_name));
    const sign = metric.rank === 'asc' ? 1 : -1;
    const ranked = rows.filter((r) => r.v !== null && (!metric.zeroIsNone || r.v > 0))
      .sort((a, b) => sign * (a.v - b.v) || byName(a, b));
    const notShown = metric.missing ? rows.filter((r) => r.v === null).sort(byName) : [];
    $('ranking-count').textContent = fill(!ranked.length ? R.empty
      : (metric.kind === 'band' ? (ranked.length === 1 ? R.countOne : R.count)
        : (ranked.length === 1 ? R.countFixedOne : R.countFixed))
        .replace('{n}', ranked.length).replace('{total}', rows.length));

    const list = $('ranking-list');
    list.setAttribute('aria-label', text(R.listLabel));
    list.hidden = !(ranked.length || notShown.length);
    list.replaceChildren();
    const item = (r, rankText) => {
      const li = document.createElement('li');
      const btn = el('button', 'rk-item');
      btn.type = 'button';
      btn.dataset.unit = r.p.unit_id;
      btn.append(el('span', 'rk-rank', rankText), el('span', 'rk-name', r.p.unit_name || r.p.unit_id),
                 el('span', 'rk-value', r.v === null ? '\u2013' : FORMATS[metric.format](r.v)));
      btn.addEventListener('click', () => {
        selectTown(r.p.unit_id, null, true);
        $('ranking-announce').textContent = R.announce.replace('{name}', r.p.unit_name || r.p.unit_id);
      });
      li.appendChild(btn);
      return li;
    };
    ranked.forEach((r, i) => list.appendChild(item(r, String(i + 1) + '.')));
    if (notShown.length) {
      list.appendChild(el('li', 'rk-sub', R.notShown + ' (' + notShown.length + ')'));
      notShown.forEach((r) => list.appendChild(item(r, '')));
    }

    // A failed load is said in full; otherwise one line, with the numbers behind "?"
    $('ranking-note').textContent = notAssigned ? fill(R.notAssignedShort)
      : (notAssignedFailed ? fill(R.notAssignedFailed) : '');
    $('ranking-note-help').hidden = !notAssigned;
    if (notAssigned) {
      notAssignedHelp.set([fill(R.notAssigned)
        .replace('{claims}', FORMATS.n(notAssigned.claims_all, 'claim', 'claims'))
        .replace('{paid}', FORMATS.usd(notAssigned.paid_all))
        .replace('{policies_first}', FORMATS.n(notAssigned.policies_first, 'policy', 'policies'))
        .replace('{policies_ref}', FORMATS.int(notAssigned.policies_ref))]);
    }
    markRanking();
  }

  function markRanking() {
    document.querySelectorAll('#ranking-list .rk-item').forEach((b) => {
      if (b.dataset.unit === selected) b.setAttribute('aria-current', 'true');
      else b.removeAttribute('aria-current');
    });
  }

  function clearTown() {
    if (!selected) return;
    const last = selected;
    const hadFocus = $('town').contains(document.activeElement);
    selected = null;
    map.setFilter('towns-selected', ['==', ['get', 'unit_id'], '']);
    renderTown();
    // Keyboard users go back to the unit's place in the list
    const item = document.querySelector('#ranking-list .rk-item[data-unit="' + last + '"]');
    if (hadFocus && item) item.focus();
    map.easeTo({ padding: { bottom: 0 }, duration: 300 });
  }

  function addTownClick() {
    // A click on a feature of an overlay with a popup (a building) opens that
    // popup and leaves the panel alone
    const popupLayers = () => C.overlays.filter((o) => o.popup && popupOpens(o))
      .flatMap((o) => o.layers.filter((l) => ['fill', 'circle', 'symbol'].includes(l.type)).map((l) => l.id));
    map.on('click', 'towns-fill', (e) => {
      const box = [[e.point.x - 8, e.point.y - 8], [e.point.x + 8, e.point.y + 8]];
      const shown = popupLayers().filter((id) => map.getLayoutProperty(id, 'visibility') !== 'none');
      if (shown.length && map.queryRenderedFeatures(box, { layers: shown }).length) return;
      if (!e.features || !e.features.length) return;
      selectTown(e.features[0].properties.unit_id, e.lngLat);
    });
    $('town-back').textContent = P.backText;
    $('town-close').textContent = P.closeText;
    $('town-close').setAttribute('aria-label', P.closeLabel);
    $('town-back').addEventListener('click', clearTown);
    $('town-close').addEventListener('click', clearTown);
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !$('about').open && !document.querySelector(':popover-open')) clearTown();
    });
  }

  // ------------------------------------------------------------------ legend
  function legendRow(kind, color, text) {
    const row = document.createElement('div');
    row.className = 'legend-row';
    const sym = document.createElement('span');
    sym.className = 'sym ' + (kind === 'swatch' ? '' : kind);
    if (kind === 'line') sym.style.borderTopColor = color;
    else sym.style.background = color;
    const label = document.createElement('span');
    label.textContent = text;
    row.append(sym, label);
    return row;
  }

  function renderLegend() {
    const box = $('legend');
    box.replaceChildren();
    if (!current) return;
    const { band, metric, cls, nMissing } = current;
    const ch = C.choropleth;
    const fmt = FORMATS[metric.format];

    const choro = el('div', 'legend-block');
    const title = el('p', 'legend-title', fill(metric.label) + (metric.kind === 'band' ? ': ' + band.label : ''));
    const notes = metric.notes
      || (metric.note ? [metric.kind === 'band' ? metric.note + ' ' + ch.scaleNote : metric.note] : []);
    choro.appendChild(notes.length ? headed(title, C.text.legendHelp, notes) : title);
    if (metric.zeroIsNone) choro.appendChild(legendRow('swatch', ch.noneColor, ch.noneLabel));
    cls.colors.forEach((color, i) => {
      let text;
      if (cls.labels) text = cls.labels[i];
      else if (!cls.breaks.length) text = C.text.anyAmount;
      else if (i === 0) text = 'Under ' + fmt(cls.breaks[0]);
      else if (i === cls.colors.length - 1) text = fmt(cls.breaks[i - 1]) + ' or more';
      else text = fmt(cls.breaks[i - 1]) + ' to ' + fmt(cls.breaks[i]);
      choro.appendChild(legendRow('swatch', color, text));
    });
    if (metric.missing && nMissing > 0) {
      choro.appendChild(legendRow('hatch', ch.noValueColor, fill(metric.missing.replace('{n} {units}', nMissing === 1 ? '1 {unit}' : nMissing + ' {units}'))));
    }
    choro.appendChild(legendRow('line', C.aoiOutline.color, C.aoiOutline.legend));
    box.appendChild(choro);
  }

  // ------------------------------------------------------------------ update
  function update() {
    const band = bandById(state.band);
    const metric = metricById(state.metric);
    const col = metricColumn(metric, band);
    const cls = classesFor(metric);

    map.setPaintProperty('towns-fill', 'fill-color', colorExpression(metric, col, cls));
    map.setFilter('towns-hatch', hatchFilter(metric, col));
    const nMissing = metric.missing
      ? Array.from(towns.values()).filter((p) => valueOf(p, col) === null).length : 0;

    current = { band, metric, cls, nMissing };

    document.querySelectorAll('#band-buttons button').forEach((btn) => {
      btn.setAttribute('aria-pressed', String(btn.dataset.band === state.band));
      btn.disabled = metric.kind !== 'band';
    });
    bandHelp.set([metric.kind === 'band' ? C.bandHint : C.bandHintFixed]);
    $('metric-select').value = state.metric;
    renderLegend();
    renderRanking();
    renderTown();
  }

  // ------------------------------------------------------------------- start
  async function start() {
    document.title = fill(C.page.title);
    document.querySelector('.app-header h1').textContent = fill(C.page.heading);
    document.querySelector('.subtitle').textContent = fill(C.page.subtitle);
    $('map').setAttribute('aria-label', fill(C.page.mapLabel));

    state.basemap = storedBasemap();
    buildControls();

    const protocol = new pmtiles.Protocol();
    maplibregl.addProtocol('pmtiles', protocol.tile);
    const urls = {}, files = {};
    for (const [id, src] of Object.entries(C.sources)) {
      urls[id] = new URL(src.url, location.href).href;
      files[id] = new pmtiles.PMTiles(urls[id]);
      protocol.add(files[id]);
    }

    // First view: the extent of one source (a hash in the URL overrides it)
    const header = await files[C.map.fitToSource].getHeader();
    const bounds = [[header.minLon, header.minLat], [header.maxLon, header.maxLat]];

    const lat = (header.minLat + header.maxLat) / 2;
    const zoomOf = (id) => C.overlays.find((o) => o.id === id).auto.on;
    layersHelp.set(C.layersHelp.paragraphs.map((text) => text
      .replace(/\{grey_scale\}/g, scaleAt(C.overlays.find((o) => o.id === 'structures').outsideFrom, lat))
      .replace(/\{ring_scale\}/g, scaleAt(11, lat))
      .replace(/\{popup_scale\}/g, scaleAt(C.overlays.find((o) => o.id === 'structures').popupFrom, lat))
      .replace(/\{outlines_scale\}/g, scaleAt(zoomOf('buildings'), lat))));

    const homeHeader = await files[C.map.homeSource].getHeader();
    const basemapStyle = await buildBasemapStyle();

    map = new maplibregl.Map({
      container: 'map',
      style: basemapStyle,
      bounds,
      fitBoundsOptions: { padding: C.map.fitPadding },
      minZoom: C.map.minZoom,
      maxZoom: C.map.maxZoom,
      hash: true,
      attributionControl: false,
    });
    map.addControl(new maplibregl.AttributionControl({ compact: true, customAttribution: C.attribution }));
    collapseAttribution();
    addShortCredit();
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
    map.addControl(homeControl(homeHeader), 'top-right');
    map.addControl(new maplibregl.ScaleControl({ unit: 'imperial' }), 'bottom-left');

    // The panel can change the map's size (phone layout, collapsing the panel)
    new ResizeObserver(() => map.resize()).observe($('map'));

    map.on('error', (e) => {
      // The area's own imagery is optional and on someone else's server: a tile
      // that fails is only logged, and the USGS imagery stays shown underneath
      if (e.sourceId === 'imagery-local') {
        console.warn('Local imagery did not load: ' + ((e.error && e.error.message) || 'unknown'));
        if (map.getLayer('imagery')) map.setPaintProperty('imagery', 'raster-opacity', 1);
        return;
      }
      showError('Map error: ' + ((e.error && e.error.message) || 'unknown'), e.error);
    });

    // The records not placed in a town: a failure is shown, and the map goes on.
    // The dates in the file label the policy and claims text, so the texts that
    // carry them are drawn again once it has loaded.
    const redraw = () => {
      renderAbout();
      renderMetricSelect();
      if (current) { renderLegend(); renderRanking(); renderTown(); }
    };
    loadNotAssigned().then(redraw).catch((err) => {
      notAssignedFailed = true;
      showError('The records not placed in a town did not load: ' + err.message, err);
      redraw();
    });

    // The share of claims in no total, quoted by About
    fetchJson(C.nfipNotes.url).then((rows) => {
      nfipNotes = rows[0];
      renderAbout();
    }).catch((err) => showError(C.nfipNotes.loadFailed + ': ' + err.message, err));

    // The imagery year of the building outlines, quoted by About
    fetchJson(C.outlineNotes.url).then((rows) => {
      outlineNotes = rows[0];
      renderAbout();
    }).catch((err) => showError(C.outlineNotes.loadFailed + ': ' + err.message, err));

    // The gauge figures the "?" and About quote
    fetchJson(C.gaugeNotes.url).then((rows) => {
      gaugeNotes = rows[0];
      renderAbout();
      timelineHelp.set(C.timeline.help);
    }).catch((err) => showError(C.gaugeNotes.loadFailed + ': ' + err.message, err));

    // The Storm Events figures: the texts that quote them are drawn again
    fetchJson(C.stormSummary.url).then((rows) => {
      stormSummary = rows[0];
      renderAbout();
      timelineHelp.set(C.timeline.help);
    }).catch((err) => showError(C.stormSummary.loadFailed + ': ' + err.message, err));

    const townsReady = loadTowns(files[C.choropleth.source], C.sources[C.choropleth.source].layer);
    const nameReady = loadAoiName(files.aoi_outline, C.sources.aoi_outline.layer);
    await new Promise((resolve) => map.on('load', resolve));
    towns = await townsReady;
    aoiName = await nameReady;

    addImagery([homeHeader.minLon, homeHeader.minLat, homeHeader.maxLon, homeHeader.maxLat]);
    addMapLayers(urls);
    followZoom();
    map.on('zoom', followZoom);
    addPopups();
    addTownClick();
    update();

    // The timeline's rows: a failure is shown, and the map goes on
    fetchJson(C.timeline.url).then((rows) => timeline.setRows(rows)).catch((err) => {
      showError(C.timeline.loadFailed + ': ' + err.message, err);
      $('tl-caveat').textContent = C.timeline.loadFailed + '.';
    });
    fetchJson(C.timeline.episodesUrl).then((rows) => timeline.setEpisodes(rows)).catch((err) => {
      showError(C.timeline.episodesFailed + ': ' + err.message, err);
    });
    const G = C.timeline.gauges;
    Promise.all([G.listUrl, G.levelsUrl, G.summaryUrl].map((url) => fetchJson(url)))
      .then(([list, levels, summary]) => timeline.setGauges(list, levels, summary, aoiName))
      .catch((err) => showError(G.failed + ': ' + err.message, err));

    // Handles for testing
    window.floodMap = {
      map, state,
      setBand: (id) => { state.band = id; update(); },
      setMetric: (id) => { state.metric = id; update(); },
      selectTown: (id) => selectTown(id),
      clearTown,
      selected: () => selected,
      current: () => current,
      townCount: () => towns.size,
    };
    document.body.dataset.ready = 'true';
  }

  start().catch((err) => showError('The map could not start: ' + err.message, err));
})();
