/* The timeline strip: claims paid (bars) and policies in force (line) by year,
   one chart with dollars on the left axis and policies on the right, in SVG. The rows come from
   transform 65 as exported; nothing is totalled here. Text and settings are in
   config.js (timeline); app.js passes in the formatters and the dates. */
(function () {
  'use strict';

  const SVG = 'http://www.w3.org/2000/svg';
  // Layout of the chart, px
  const Y = { legend: 10, top: 17, base: 74, events: 83, axis: 95, height: 99 };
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

  // o: { config, formats, dates: () => ({ refDate, dateText }) }
  function create(o) {
    const T = o.config;
    const F = o.formats;
    const $ = (id) => document.getElementById(id);
    const chart = $('tl-chart'), tip = $('tl-tip');
    let byUnit = null;          // Map: unit_id -> rows in year order
    let shown = null;           // { id, name }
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

      mark = add('rect', { class: 'tl-mark', y: Y.top, width: slot, height: Y.base - Y.top, visibility: 'hidden' });
      add('line', { class: 'tl-base', x1: PAD.left, x2: right, y1: Y.base, y2: Y.base });

      // left axis, dollars; right axis, policies. Both from zero.
      add('line', { class: 'tl-axis-paid', x1: PAD.left, x2: PAD.left, y1: Y.top, y2: Y.base });
      add('text', { class: 'tl-scale tl-paid', x: PAD.left - 4, y: Y.top + 8, 'text-anchor': 'end' }, F.usd(paidMax));
      add('text', { class: 'tl-scale tl-paid', x: PAD.left - 4, y: Y.base, 'text-anchor': 'end' }, '$0');
      if (counted.length) {
        add('line', { class: 'tl-axis-pol', x1: right, x2: right, y1: Y.top, y2: Y.base });
        add('text', { class: 'tl-scale tl-pol', x: right + 4, y: Y.top + 8 }, F.int(policyMax));
        add('text', { class: 'tl-scale tl-pol', x: right + 4, y: Y.base }, '0');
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
      // The band between the baseline and the labels is kept free for event
      // markers, placed at mid(i) from Y.base down to Y.events.
      const tens = rows.map((r, i) => i).filter((i) => i > 0 && i < rows.length - 1 && rows[i].year % T.yearStep === 0);
      const year = (i, tx, anchor) => {
        add('line', { class: 'tl-base', x1: mid(i), x2: mid(i), y1: Y.base, y2: Y.base + 3 });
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
      if (at !== null) point(at);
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
      tip.hidden = false;
      const right = x + slot + 8;
      tip.style.left = (right + tip.offsetWidth <= chart.clientWidth ? right : Math.max(0, x - 8 - tip.offsetWidth)) + 'px';
      $('tl-live').textContent = text.join('. ');
    }
    function unpoint() {
      at = null;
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
        for (const value of [F.int(r.claims), F.usd(r.paid), hasPolicies(r) ? F.int(r.policies) : T.notAvailable]) {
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
    const onPointer = (e) => { if (rows.length && slot) point(yearAt(e)); };
    chart.addEventListener('pointermove', onPointer);
    chart.addEventListener('pointerdown', onPointer);
    // A finger lifting is not a reason to hide what was tapped
    chart.addEventListener('pointerleave', (e) => { if (e.pointerType !== 'touch') unpoint(); });
    chart.addEventListener('focus', () => { if (at === null && chart.matches(':focus-visible')) point(rows.length - 1); });
    chart.addEventListener('blur', unpoint);
    chart.addEventListener('keydown', (e) => {
      const from = at === null ? rows.length - 1 : at;
      const to = { ArrowLeft: from - 1, ArrowRight: from + 1, Home: 0, End: rows.length - 1 }[e.key];
      if (to !== undefined) {
        e.preventDefault();
        point(to);
      } else if (e.key === 'Escape' && at !== null) {
        e.stopPropagation();        // the first Esc closes the year, not the details
        unpoint();
      }
    });
    new ResizeObserver(() => draw()).observe(chart);

    return {
      setRows(data) { setRows(data); render(); },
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
