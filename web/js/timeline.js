/* The timeline strip: claims paid (bars) and policies in force (line) by year,
   one chart with dollars on the left axis and policies on the right, in SVG,
   with a tick under the bars for each flood episode (inland row, coastal row).
   The rows come from transforms 65 (years), 68 (episodes) and 71 to 73 (gauge
   categories) as exported; nothing is totalled here. Hovering a year shows it;
   a click or Enter pins it, and its gauge lines then open a list. Text and settings are in config.js (timeline);
   app.js passes in the formatters and the dates. */
(function () {
  'use strict';

  const SVG = 'http://www.w3.org/2000/svg';
  // Layout of the chart, px
  const Y = { legend: 10, top: 17, base: 74, events: 94, axis: 106, height: 110 };
  // The two rows of episode ticks, between the baseline and the year labels
  const ROW = { inland: 75.5, coastal: 85.5, height: 7.5 };
  // Tick styles, drawn in this order so the firmer ones end up on top
  const STYLES = ['none', 'zone', 'here'];
  const PAD = { left: 50, right: 46 };

  function svg(tag, attributes, text) {
    const node = document.createElementNS(SVG, tag);
    for (const [key, value] of Object.entries(attributes || {})) node.setAttribute(key, value);
    if (text !== undefined) node.textContent = text;
    return node;
  }
  function html(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  // The rows an episode belongs in, and the placement in each
  const lanes = (e) => (e.setting === 'both' ? ['inland', 'coastal'] : [e.setting])
    .map((lane) => ({ lane, placement: e[lane + '_placement'] }));
  // 'here': placed by points or name. 'zone': zone-wide, or counted for the
  // whole area only. 'none': claims but no event recorded here
  const styleOf = (placement) => (placement === 'points' || placement === 'name' ? 'here'
    : placement === 'none' ? 'none' : 'zone');

  // o: { config, formats, dates: () => ({ refDate, dateText }) }
  function create(o) {
    const T = o.config;
    const F = o.formats;
    const $ = (id) => document.getElementById(id);
    const chart = $('tl-chart'), tip = $('tl-tip');
    let byUnit = null;          // Map: unit_id -> rows in year order
    let episodes = null;        // Map: unit_id -> Map: year -> episodes
    let shown = null;           // { id, name }
    let gauges = null;          // { list, level: Map gauge|episode, area: Map episode }
    let pinned = false;         // the tooltip stays on its year and can be used
    let listed = null;          // episode_id whose gauges are listed
    let rows = [];
    let at = null;              // index of the year pointed at
    let slot = 0;               // width of one year, px
    let mark = null;            // the highlight behind the year pointed at

    const setRows = (data) => {
      byUnit = new Map();
      for (const r of data) {
        if (!byUnit.has(r.unit_id)) byUnit.set(r.unit_id, []);
        byUnit.get(r.unit_id).push(r);
      }
      for (const list of byUnit.values()) list.sort((a, b) => a.year - b.year);
    };

    const setEpisodes = (data) => {
      episodes = new Map();
      for (const e of data) {
        if (!episodes.has(e.unit_id)) episodes.set(e.unit_id, new Map());
        const years = episodes.get(e.unit_id);
        if (!years.has(e.year)) years.set(e.year, []);
        years.get(e.year).push(e);
      }
      // largest claims first
      for (const years of episodes.values()) {
        for (const list of years.values()) {
          list.sort((a, b) => b.paid - a.paid || b.claims - a.claims || a.start_date.localeCompare(b.start_date));
        }
      }
    };
    const setGauges = (list, levels, summary, areaName) => {
      gauges = {
        list,
        areaName,   // the name the chart title gives the whole area
        level: new Map(levels.map((l) => [l.gauge_id + '|' + l.episode_id, l])),
        area: new Map(summary.map((s) => [s.episode_id, s])),
      };
    };

    // ---- gauge categories as text
    const G = T.gauges;
    const RANK = ['no record', 'below minor', 'minor', 'moderate', 'major'];
    const fillIn = (text, values) => text.replace(/\{(\w+)\}/g, (_, k) => values[k]);
    // One gauge's result: 'moderate or higher, 14.5 ft'
    function gaugeResult(g, e) {
      const l = gauges.level.get(g.gauge_id + '|' + e.episode_id);
      if (!l) return { text: 'no record', rank: 0, ft: 0 };
      // "or higher" says nothing after major, the highest category there is
      const name = l.at_least && l.category !== 'major' ? fillIn(G.orHigher, { category: l.category }) : l.category;
      const known = l.max_ft !== null;
      return { text: known ? name + ', ' + fillIn(G.level, { ft: l.max_ft.toFixed(1) }) : name, rank: RANK.indexOf(l.category), ft: known ? l.max_ft : 0 };
    }
    // The whole area's line for an episode: one part for each type of gauge
    function areaLine(e) {
      const s = gauges.area.get(e.episode_id);
      if (!s) return null;
      const out = [];
      for (const type of ['river', 'tide']) {
        if (!s[type + '_n_total']) continue;
        const category = s[type + '_top_category'];
        const values = { type: G.typeName[type], category, n: s[type + '_n_at_top'], total: s[type + '_n_with_record'] };
        if (category === 'no record') out.push(fillIn(G.noRecordLine, values));
        else if (category === 'below minor') out.push(fillIn(type === 'river' ? G.noneRiver : G.noneTide, values));
        else {
          const stop = s[type + '_n_minor_only'];
          out.push(fillIn(type === 'river' ? G.riverLine : G.tideLine, values)
            + (type === 'river' && category !== 'minor' && stop ? fillIn(G.stopAtMinor, { n: stop }) : ''));
        }
      }
      return out.join(' · ');
    }
    // The area's gauges for one episode, river then tide, highest first
    function gaugeList(e) {
      const rows = gauges.list.map((g) => ({ g, r: gaugeResult(g, e) }));
      rows.sort((a, b) => a.g.gauge_type.localeCompare(b.g.gauge_type) || b.r.rank - a.r.rank || b.r.ft - a.r.ft || a.g.name.localeCompare(b.g.name));
      const ul = html('ul', 'tl-gauge-list');
      for (const { g, r } of rows) {
        const li = ul.appendChild(html('li', 'tl-gauge-' + g.gauge_type));
        li.appendChild(html('span', 'tl-gauge-name', g.name));
        li.appendChild(html('span', 'tl-gauge-result', r.text + (g.top_category === 'minor' ? ' (' + G.topMinor + ')' : '')));
      }
      return ul;
    }
    // What goes under one episode: the whole area's gauge line (a button when
    // the year is pinned), or the selected unit's own gauges; a unit without a
    // gauge gets the area's line in grey, labelled as the area's
    function addGauges(item, e, text) {
      if (!gauges) return;
      if (shown.id !== T.aoiId) {
        const own = gauges.list.filter((x) => x.unit_id === shown.id);
        const area = own.length ? '' : areaLine(e);
        if (area) {
          const line = fillIn(G.inArea, { name: gauges.areaName, line: area });
          item.appendChild(html('p', 'tl-gauges tl-gauges-area', line));
          text.push(line);
        }
        for (const g of own) {
          const line = fillIn(G.atGauge, { name: g.name, result: gaugeResult(g, e).text });
          item.appendChild(html('p', 'tl-gauges', line));
          text.push(line);
        }
        return;
      }
      const line = areaLine(e);
      if (!line) return;
      text.push(line);
      if (!pinned) { item.appendChild(html('p', 'tl-gauges', line)); return; }
      const open = listed === e.episode_id;
      const button = item.appendChild(html('button', 'tl-gauges', line));
      button.type = 'button';
      button.dataset.episode = e.episode_id;
      button.setAttribute('aria-expanded', String(open));
      button.addEventListener('click', () => {
        listed = open ? null : e.episode_id;
        point(at);
        tip.querySelector('[data-episode="' + e.episode_id + '"]').focus();
      });
      if (open) item.appendChild(gaugeList(e));
    }

    const episodesIn = (year) => (episodes && shown && episodes.get(shown.id) && episodes.get(shown.id).get(year)) || [];

    // '2010-03-29' -> its parts, with no time zone involved
    const parts = (iso) => {
      const [y, m, d] = iso.split('-').map(Number);
      return { y, m, d, month: T.months[m - 1], fraction: (Date.UTC(y, m - 1, d) - Date.UTC(y, 0, 1)) / (Date.UTC(y + 1, 0, 1) - Date.UTC(y, 0, 1)) };
    };
    function dates(e) {
      const a = parts(e.start_date), b = parts(e.end_date);
      if (e.start_date === e.end_date) return a.d + ' ' + a.month;
      if (a.y !== b.y) return a.d + ' ' + a.month + ' – ' + b.d + ' ' + b.month + ' ' + b.y;
      return a.m === b.m ? a.d + '–' + b.d + ' ' + a.month : a.d + ' ' + a.month + ' – ' + b.d + ' ' + b.month;
    }
    function placementText(e) {
      const words = lanes(e).map((l) => ({ lane: l.lane, text: T.placement[l.placement || 'area'] }));
      if (words.every((w) => w.text === words[0].text)) return words[0].text;
      return words.map((w) => T.laneName[w.lane] + ': ' + w.text).join('; ');
    }
    function claimsText(e) {
      if (!(e.claims > 0)) return T.noClaims;
      const count = e.claims < 0.5 ? T.underOneClaim : F.n(Math.round(e.claims), 'claim', 'claims');
      return count + ', ' + F.usd(e.paid);
    }
    // Events whose named place and location point are in different towns
    function uncertainText(e) {
      if (!(e.n_uncertain > 0)) return '';
      return e.n_uncertain >= e.n_events ? T.uncertain
        : T.uncertainSome.replace('{n}', e.n_uncertain).replace('{total}', e.n_events);
    }
    // One episode as text: [date and type, placement and claims]
    const episodeLines = (e) => [dates(e) + ' · ' + e.event_types.join(', '), [placementText(e), uncertainText(e), claimsText(e)].filter(Boolean).join(' · ')];

    // What the tooltip says about a year's episodes: { note } or { list, more }
    function yearEpisodes(year) {
      if (!episodes) return { note: null };
      if (year < T.eventsFrom) return { note: T.noRecords };
      const all = episodesIn(year);
      if (!all.length) return { note: T.noEpisodes };
      const list = pinned ? all : all.slice(0, T.listed);    // a pinned year scrolls
      return { list, more: all.length - list.length };
    }

    const hasPolicies = (r) => r.policies !== null && r.policies !== undefined;
    // The reference year's policy count is dated, and is a part year unless the
    // reference date is 31 December
    function reference() {
      const { refDate, dateText } = o.dates();
      return {
        year: refDate ? Number(String(refDate).slice(0, 4)) : null,
        text: refDate ? dateText(refDate) : T.referenceDate,
        partYear: !!refDate && !/-12-31/.test(String(refDate)),
      };
    }

    function lines(r) {
      const ref = reference();
      const part = ref.partYear && r.year === ref.year;
      const date = r.year === ref.year ? ref.text : o.dates().dateText(r.year + '-12-31');
      return [
        String(r.year) + (part ? ' (' + T.partYear + ')' : ''),
        T.paidLabel + ': ' + F.usd(r.paid) + ' (' + F.n(r.claims, 'claim', 'claims') + ')',
        hasPolicies(r) ? T.policiesLabel + ': ' + F.int(r.policies) + ' on ' + date : T.noPolicies,
      ];
    }

    function draw() {
      chart.replaceChildren();
      mark = null;
      const width = chart.clientWidth;
      if (!rows.length || !width) return;       // collapsed or not laid out: drawn when it is
      const plot = width - PAD.left - PAD.right;
      const right = PAD.left + plot;
      slot = plot / rows.length;
      const x = (i) => PAD.left + i * slot;
      const mid = (i) => x(i) + slot / 2;
      const root = svg('svg', { width, height: Y.height, viewBox: '0 0 ' + width + ' ' + Y.height, 'aria-hidden': 'true' });
      const add = (tag, attributes, text) => root.appendChild(svg(tag, attributes, text));
      const counted = rows.map((r, i) => ({ r, i })).filter((p) => hasPolicies(p.r));
      const paidMax = Math.max(...rows.map((r) => r.paid));
      const policyMax = Math.max(0, ...counted.map((p) => p.r.policies));

      // the legend, each entry over its own axis
      add('rect', { class: 'tl-bar', x: 2, y: Y.legend - 8, width: 8, height: 8 });
      add('text', { class: 'tl-label tl-paid', x: 14, y: Y.legend }, T.paidLabel);
      const named = add('text', { class: 'tl-label tl-pol', x: width - 2, y: Y.legend, 'text-anchor': 'end' }, T.policiesLabel);

      mark = add('rect', { class: 'tl-mark', y: Y.top, width: slot, height: Y.events - Y.top, visibility: 'hidden' });
      add('line', { class: 'tl-base', x1: PAD.left, x2: right, y1: Y.base, y2: Y.base });

      // flood episodes: a tick at each one's start date within its year
      if (episodes) {
        const ticks = [];
        rows.forEach((r, i) => {
          for (const e of episodesIn(r.year)) {
            const at = x(i) + parts(e.start_date).fraction * slot;
            for (const l of lanes(e)) ticks.push({ at, lane: l.lane, style: styleOf(l.placement) });
          }
        });
        ticks.sort((a, b) => STYLES.indexOf(a.style) - STYLES.indexOf(b.style));
        for (const t of ticks) tick(add, t.at, ROW[t.lane], t.style, 'tl-' + t.lane);
        for (const lane of ['inland', 'coastal']) {
          add('text', { class: 'tl-row tl-' + lane + '-name', x: PAD.left - 4, y: ROW[lane] + ROW.height - 1, 'text-anchor': 'end' }, T.laneName[lane]);
        }
        const k = rows.findIndex((r) => r.year === T.eventsFrom);
        if (k > 0) {
          const note = add('text', { class: 'tl-row tl-norecord', x: (PAD.left + x(k)) / 2, y: Y.base + 13, 'text-anchor': 'middle' }, T.noRecords);
          chart.appendChild(root);
          if (note.getComputedTextLength() > k * slot - 4) note.remove();
        }
      }

      // left axis, dollars; right axis, policies. Both from zero.
      add('line', { class: 'tl-axis-paid', x1: PAD.left, x2: PAD.left, y1: Y.top, y2: Y.base });
      add('text', { class: 'tl-scale tl-paid', x: PAD.left - 4, y: Y.top + 8, 'text-anchor': 'end' }, F.usd(paidMax));
      add('text', { class: 'tl-scale tl-paid', x: PAD.left - 4, y: Y.base - 2, 'text-anchor': 'end' }, '$0');
      if (counted.length) {
        add('line', { class: 'tl-axis-pol', x1: right, x2: right, y1: Y.top, y2: Y.base });
        add('text', { class: 'tl-scale tl-pol', x: right + 4, y: Y.top + 8 }, F.int(policyMax));
        add('text', { class: 'tl-scale tl-pol', x: right + 4, y: Y.base - 2 }, '0');
      }

      // claims paid: bars
      rows.forEach((r, i) => {
        if (!(r.paid > 0)) return;
        const h = Math.max(1, r.paid / paidMax * (Y.base - Y.top));    // a small amount still shows
        add('rect', { class: 'tl-bar tl-year-bar', x: x(i) + 1, y: Y.base - h, width: Math.max(1, slot - 2), height: h });
      });

      // policies in force: a line over the bars, over the years that have a count
      if (counted.length) {
        const y = (v) => Y.base - (policyMax ? v / policyMax : 0) * (Y.base - Y.top);
        const ref = reference();
        // the step to a part year's count is dashed and its point hollow
        const last = counted[counted.length - 1];
        const open = ref.partYear && last.r.year === ref.year;
        const solid = open ? counted.slice(0, -1) : counted;
        const point = (p) => mid(p.i) + ',' + y(p.r.policies);
        add('polyline', { class: 'tl-halo', points: counted.map(point).join(' ') });    // keeps the line clear of the bars
        add('polyline', { class: 'tl-line', points: solid.map(point).join(' ') });
        if (open && solid.length) add('polyline', { class: 'tl-line tl-part', points: point(solid[solid.length - 1]) + ' ' + point(last) });
        for (const p of counted) {
          add('circle', { class: 'tl-dot' + (open && p === last ? ' tl-open' : ''), cx: mid(p.i), cy: y(p.r.policies), r: 2.2 });
        }
      }

      // the year axis: every tenth year and the last year.
      // Its tick marks sit under the band of episode ticks.
      const tens = rows.map((r, i) => i).filter((i) => i > 0 && i < rows.length - 1 && rows[i].year % T.yearStep === 0);
      const year = (i, tx, anchor) => {
        add('line', { class: 'tl-base', x1: mid(i), x2: mid(i), y1: Y.events, y2: Y.events + 3 });
        add('text', { class: 'tl-year', x: tx, y: Y.axis, 'text-anchor': anchor }, String(rows[i].year));
      };
      for (const i of tens) year(i, mid(i), 'middle');
      // the last label moves outwards when a tenth year is close
      const end = rows.length - 1;
      year(end, Math.max(mid(end) - 13, tens.length ? mid(tens[tens.length - 1]) + 17 : 0), 'start');

      chart.appendChild(root);
      // the legend's line sample, just left of its name
      const from = width - 2 - named.getComputedTextLength() - 22;
      add('line', { class: 'tl-line', x1: from, x2: from + 18, y1: Y.legend - 4, y2: Y.legend - 4 });
      add('circle', { class: 'tl-dot', cx: from + 9, cy: Y.legend - 4, r: 2.2 });
      if (episodes) styleKey(add, from);
      if (at !== null) point(at);
    }

    // One tick: solid (placed here), hollow (zone-wide) or short grey (claims,
    // no recorded event)
    function tick(add, at, top, style, lane) {
      if (style === 'here') add('rect', { class: lane, x: at - 2, y: top, width: 4, height: ROW.height });
      else if (style === 'zone') add('rect', { class: lane + ' tl-hollow', x: at - 2.25, y: top + 0.75, width: 4.5, height: ROW.height - 1.5 });
      else add('rect', { class: 'tl-noevent', x: at - 2, y: top + 1.75, width: 4, height: ROW.height - 3.5 });
    }

    // What the three tick styles mean, between the two legend entries of the
    // top line; left out where there is no room
    function styleKey(add, end) {
      const paid = chart.querySelector('.tl-label.tl-paid');
      const start = paid.getBBox().x + paid.getComputedTextLength() + 16;
      const items = STYLES.slice().reverse().map((style) => {
        const g = add('g', {});
        const inG = (tag, attributes, text) => g.appendChild(svg(tag, attributes, text));
        tick(inG, 2.5, Y.legend - 8, style, 'tl-key');
        return { g, width: 7 + inG('text', { class: 'tl-row', x: 7, y: Y.legend - 1 }, T.styleName[style]).getComputedTextLength() };
      });
      const width = items.reduce((sum, item) => sum + item.width + 10, -10);
      if (width > end - 12 - start) { for (const item of items) item.g.remove(); return; }
      let left = start + (end - start - width) / 2;
      for (const item of items) {
        item.g.setAttribute('transform', 'translate(' + left + ' 0)');
        left += item.width + 10;
      }
    }

    // Highlight one year and say what it holds
    function point(i) {
      at = Math.max(0, Math.min(rows.length - 1, i));
      if (!mark) return;
      const x = PAD.left + at * slot;
      mark.setAttribute('x', x);
      mark.setAttribute('visibility', 'visible');
      const text = lines(rows[at]);
      tip.replaceChildren(...text.map((t) => html('p', null, t)));
      tip.classList.toggle('is-pinned', pinned);
      if (pinned) {
        const close = tip.appendChild(html('button', 'tl-close', '×'));
        close.type = 'button';
        close.setAttribute('aria-label', G.close);
        // focus first, while a year is still set, so the chart does not reopen it
        close.addEventListener('click', () => { chart.focus(); unpoint(); });
      }
      const found = yearEpisodes(rows[at].year);
      if (found.note) {
        tip.appendChild(html('p', 'tl-tip-note', found.note));
        text.push(found.note);
      }
      for (const e of found.list || []) {
        const [head, detail] = episodeLines(e);
        const item = tip.appendChild(html('div', 'tl-episode'));
        const first = item.appendChild(html('p', 'tl-episode-head'));
        for (const l of lanes(e)) first.appendChild(html('span', 'tl-swatch tl-' + l.lane + '-' + styleOf(l.placement)));
        first.appendChild(document.createTextNode(head));
        item.appendChild(html('p', 'tl-episode-detail', detail));
        text.push(head, detail);
        addGauges(item, e, text);
      }
      if (found.more > 0) {
        const more = T.more.replace('{n}', F.int(found.more));
        tip.appendChild(html('p', 'tl-tip-note', more));
        text.push(more);
      }
      if (gauges && shown.id !== T.aoiId && !gauges.list.some((g) => g.unit_id === shown.id)) {
        const none = fillIn(G.noGauge, { name: shown.name });
        tip.appendChild(html('p', 'tl-tip-note', none));
        text.push(none);
      } else if (gauges && shown.id === T.aoiId && !pinned && (found.list || []).length) {
        tip.appendChild(html('p', 'tl-tip-note', G.pinHint));
      }
      tip.hidden = false;
      // grows upwards, and scrolls before it leaves the map. Pinned, it takes the
      // pointer, so it sits above the chart to leave the other years clickable.
      const box = chart.getBoundingClientRect();
      tip.style.bottom = pinned ? chart.clientHeight + 'px' : '';
      // the top it can grow to: the header, or the panel that clips it on a phone
      let top = document.querySelector('.app-header').getBoundingClientRect().bottom;
      for (let el = chart.parentElement; el && el !== document.body; el = el.parentElement) {
        if (getComputedStyle(el).overflowY !== 'visible') top = Math.max(top, el.getBoundingClientRect().top);
      }
      tip.style.maxHeight = Math.max(120, pinned ? box.top - top - 8 : box.bottom - 12) + 'px';
      const right = x + slot + 8;
      tip.style.left = (right + tip.offsetWidth <= chart.clientWidth ? right : Math.max(0, x - 8 - tip.offsetWidth)) + 'px';
      $('tl-live').textContent = text.join('. ');
    }
    function pin(i) {
      pinned = true;
      listed = null;
      point(i);
    }
    function unpoint() {
      at = null;
      pinned = false;
      listed = null;
      tip.hidden = true;
      if (mark) mark.setAttribute('visibility', 'hidden');
    }

    // The same numbers as a table, for screen readers
    function renderTable(title) {
      const table = html('table');
      table.appendChild(html('caption', null, title));
      const head = table.appendChild(html('thead')).appendChild(html('tr'));
      for (const name of T.columns) head.appendChild(Object.assign(html('th', null, name), { scope: 'col' }));
      const body = table.appendChild(html('tbody'));
      const ref = reference();
      for (const r of rows) {
        const row = body.appendChild(html('tr'));
        const year = String(r.year) + (ref.partYear && r.year === ref.year ? ' (' + T.partYear + ')' : '');
        row.appendChild(Object.assign(html('th', null, year), { scope: 'row' }));
        const flood = !episodes || r.year < T.eventsFrom ? T.notAvailable : F.int(episodesIn(r.year).length);
        for (const value of [F.int(r.claims), F.usd(r.paid), hasPolicies(r) ? F.int(r.policies) : T.notAvailable, flood]) {
          row.appendChild(html('td', null, value));
        }
      }
      $('tl-table').replaceChildren(table);
    }

    function render() {
      if (!byUnit || !shown) return;
      rows = byUnit.get(shown.id);
      if (!rows) throw new Error('No timeline rows for ' + shown.id + ' in ' + T.url);
      const title = T.title.replace('{name}', shown.name);
      $('tl-title').textContent = title;
      chart.setAttribute('aria-label', title + '. ' + T.keys);
      const first = rows.find(hasPolicies);
      $('tl-caveat').textContent = T.caveat.replace('{first_policy_year}', first ? first.year : '');
      renderTable(title);
      draw();
    }

    // ---- controls
    const toggle = $('tl-toggle');
    const setOpen = (open) => {
      toggle.setAttribute('aria-expanded', String(open));
      toggle.textContent = open ? T.hide : T.show;
      $('tl-body').hidden = !open;
      $('timeline').classList.toggle('is-closed', !open);
      if (open) draw();
    };
    toggle.addEventListener('click', () => setOpen(toggle.getAttribute('aria-expanded') !== 'true'));
    setOpen(true);

    const yearAt = (e) => Math.floor((e.clientX - chart.getBoundingClientRect().left - PAD.left) / slot);
    chart.addEventListener('pointermove', (e) => { if (rows.length && slot && !pinned) point(yearAt(e)); });
    // A click or tap pins the year; on the pinned year again, it lets go
    chart.addEventListener('pointerdown', (e) => {
      if (!rows.length || !slot) return;
      const i = Math.max(0, Math.min(rows.length - 1, yearAt(e)));
      if (pinned && i === at) { pinned = false; listed = null; point(i); } else pin(i);
    });
    // A finger lifting is not a reason to hide what was tapped
    chart.addEventListener('pointerleave', (e) => { if (e.pointerType !== 'touch' && !pinned) unpoint(); });
    chart.addEventListener('focus', () => { if (at === null && chart.matches(':focus-visible')) point(rows.length - 1); });
    chart.addEventListener('blur', () => { if (!pinned) unpoint(); });
    // A click anywhere else lets the pinned year go
    document.addEventListener('pointerdown', (e) => {
      // (a button that redraws the tooltip is no longer in it by now)
      if (pinned && !e.composedPath().some((n) => n === tip || n === chart)) unpoint();
    });
    tip.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();          // the first Esc unpins, not closing the details
      pinned = false;
      listed = null;
      chart.focus();
      point(at);
    });
    chart.addEventListener('keydown', (e) => {
      const from = at === null ? rows.length - 1 : at;
      const to = { ArrowLeft: from - 1, ArrowRight: from + 1, Home: 0, End: rows.length - 1 }[e.key];
      if (to !== undefined) {
        e.preventDefault();
        listed = null;
        point(to);
      } else if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        pin(from);
        const first = tip.querySelector('button.tl-gauges') || tip.querySelector('button.tl-close');
        if (first) first.focus();
      } else if (e.key === 'Escape' && at !== null) {
        e.stopPropagation();        // the first Esc closes the year, not the details
        unpoint();
      }
    });
    new ResizeObserver(() => draw()).observe(chart);

    return {
      setRows(data) { setRows(data); render(); },
      setEpisodes(data) { setEpisodes(data); render(); },
      setGauges(...args) { setGauges(...args); render(); },
      show(id, name) {
        if (!shown || shown.id !== id) unpoint();
        shown = { id, name };
        render();
      },
      redraw: render,
    };
  }

  window.Timeline = { create };
})();
