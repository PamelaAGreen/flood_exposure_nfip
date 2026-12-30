/* Everything the map shows, in one place. app.js reads this and has no layer,
   metric, band, color or label of its own: to add a metric, a band or an
   overlay layer, add an entry here.

   Column names come from configs/_web.yaml (the exported columns). The shares,
   ratios and percentages are computed in transform/64_unit_flood_summary.sql;
   the map only colors and prints them. */

// Colors. Okabe-Ito hues for the flood zones (safe for the common kinds of
// color blindness); ColorBrewer Purples, 5 of 6 classes, for the sequential
// town fill (light to dark, so it also reads in grayscale) and PuOr for the
// diverging change in policies. Structures are warm (dark red, orange, grey)
// so they stand out from the blue flood zones; dark red and orange also differ
// in lightness, not only in hue.
const COLORS = {
  sfha: '#0072B2',        // flood zone: 100-year (SFHA)
  pct02: '#56B4E9',       // flood zone: additional risk in a 500-year flood
  structSfha: '#a50f15',  // structure in the 100-year (SFHA): dark red
  structPct02: '#f28e1c', // structure with additional risk in a 500-year flood: orange
  structOutside: '#8c8c8c', // structure outside both: grey
  // Building outlines use the same red and orange as the NSI points, so one
  // color means one flood band on both layers.
  buildingOutside: '#e6d6ad',   // matched building outside both: light tan
  unmatchedLine: '#1a1a1a',     // dashed outline of a building with no NSI record
  noValue: '#bdbdbd',     // a town with no value for the measure shown (hatched on top)
};

// NSI points. The 100-year and additional-risk points are drawn at every zoom,
// so they show where flood-exposed buildings cluster; the grey points outside
// both fade in from OUTSIDE_FROM. Radius in px by zoom. Zoomed out, the points
// are small and faint so that overlapping ones read as density and the town
// shading shows through, and red and orange are a little larger than grey.
// What a policy is: the "?" of the Insurance tab and of the policies measure
const POLICY_UNIT = 'A policy insures one unit, which may be a whole building such as a house, a single condominium unit, a building’s contents only, or a commercial property. A condominium building can therefore hold many policies, and a ratio of 100 or more means many policies per building; it is not the share of buildings or households insured.';
const OUTSIDE_FROM = 11;
const FLOOD_RADIUS = ['interpolate', ['linear'], ['zoom'], 7, 0.6, 9, 0.9, 10, 1.1, 11, 1.4, 12, 1.9, 13, 2.5, 14, 3, 17, 6];
const FLOOD_OPACITY = ['interpolate', ['linear'], ['zoom'], 7, 0.35, 9, 0.45, 10, 0.55, 11, 0.7, 12, 0.9];
const OUTSIDE_RADIUS = ['interpolate', ['linear'], ['zoom'], 11, 0.9, 12, 1.6, 13, 2.5, 14, 3, 17, 6];
const POINT_STROKE = ['interpolate', ['linear'], ['zoom'], 11, 0, 14, 0.6];
const FLOOD_PAINT = {
  'circle-radius': FLOOD_RADIUS,
  'circle-color': ['match', ['get', 'flood_band'], 'SFHA', COLORS.structSfha, COLORS.structPct02],
  'circle-stroke-color': '#ffffff',
  'circle-stroke-width': POINT_STROKE,
  'circle-opacity': FLOOD_OPACITY,
  'circle-stroke-opacity': ['interpolate', ['linear'], ['zoom'], 11, 0, 12, 0.9],
};
// the 100-year points above the additional-risk ones
const FLOOD_SORT = { 'circle-sort-key': ['match', ['get', 'flood_band'], 'SFHA', 1, 0] };
// A building with no NSI record, as a point: the same colors, with a dark ring
// from zoom 11. Farther out a ring would hide the color, so there is none.
const BUILDING_POINT_PAINT = Object.assign({}, FLOOD_PAINT, {
  'circle-stroke-color': COLORS.unmatchedLine,
  'circle-stroke-width': ['step', ['zoom'], 0, 11, 0.6, 12, 0.8, 13, 1, 14, 1.2],
  'circle-stroke-opacity': 1,
});

const CONFIG = {
  // What one reporting unit is called. Change it here for another area: every
  // text below uses {unit}, {units}, {Unit} or {Units} for it.
  unit: { one: 'town/city', many: 'towns/cities' },

  // The page's own text. The index.html text is the same without the noun, for
  // a browser that has not run the script.
  page: {
    title: 'Flood exposure and flood insurance by {unit}',
    heading: 'Flood exposure and flood insurance by {unit}',
    subtitle: 'Worked example: Rhode Island',
    mapLabel: 'Map of flood exposure and flood insurance by {unit}',
  },

  // Panel headings
  text: {
    legend: 'Legend',
    layers: 'Layers',
    selection: 'Selection',
    band: 'Flood band',
    measure: 'Measure',
    bandHelp: 'About the flood bands',
    legendHelp: 'About these colors',
    anyAmount: 'Any amount',
  },

  // Basemaps: one street basemap, with a switch to the detailed style when
  // zoomed in, and imagery. The two street styles share their sources, so each
  // style's layers are shown or hidden by choice and by zoom.
  //   styles           light: OpenFreeMap Positron; streets: OpenFreeMap Liberty
  //   detailZoom       where the "Detailed streets" switch turns itself on (zooming
  //                    in) and off (zooming out). Between crossings it stays as
  //                    the viewer sets it, at any zoom.
  //   options          the radio buttons; defaultId is chosen at first
  //   detail           the switch under the street basemap
  //   help             the "?" beside the heading
  //   hideLayers       basemap layers (by their name in the styles) that are hidden
  //                    in every mode. The styles draw OpenStreetMap's buildings,
  //                    which are patchy (mapped in some areas, missing in others),
  //                    so with the Building outlines overlay off they would look like
  //                    our data. Buildings come only from the overlay.
  //   hideWater        kinds of water (the tiles' class) left out of both styles'
  //                    water fill. Backyard swimming pools would look like our data
  //                    beside the houses; lakes, ponds, rivers and the sea stay.
  //   storageKey       where the radio choice is remembered (localStorage)
  //   imagery          USGS Imagery Only (The National Map), raster tiles drawn above
  //                    Liberty's land and water fills and below its roads and labels,
  //                    whatever the detail switch says. maxzoom: the service stops
  //                    at zoom 16 (scale 1:9,028; zoom 17 and up return 404) and its
  //                    zoom 16 tiles are the sharpest it has. The imagery is fully
  //                    opaque up to maxzoom, fades out by fadeToZoom, and Liberty
  //                    underneath shows beyond. note: the small label on the map
  //                    while Imagery is chosen ({zoom} is maxzoom).
  //                    fillOpacity: the unit fill opacity while imagery is shown,
  //                    lower than choropleth.fillOpacity.
  //   localImagery     optional, one per area: sharper imagery for close zooms,
  //                    drawn above the USGS imagery while Imagery is chosen.
  //                    Delete the whole entry for an area without a service.
  //                      tiles        the service; jpgpng sends JPEG, and PNG
  //                                   where it has no imagery, so that those
  //                                   places stay transparent
  //                      label        the radio button's name for Imagery
  //                      source       what About calls it
  //                      dates        when it was photographed, for About
  //                      attribution  its credit line
  //                      minzoom      shown from this map zoom
  //                      maxzoom      the closest map zoom it is shown at
  //                      usgsUntil    the USGS imagery stays fully shown
  //                                   underneath up to this zoom, so there is
  //                                   a picture while the local tiles load
  //                      note         replaces imagery.note ({zoom} is minzoom)
  basemaps: {
    heading: 'Basemap',
    storageKey: 'floodmap.basemap',
    defaultId: 'street',
    styles: {
      light:   'https://tiles.openfreemap.org/styles/positron',
      streets: 'https://tiles.openfreemap.org/styles/liberty',
    },
    detailZoom: 13,
    hideLayers: ['building', 'building-3d'],
    hideWater: ['swimming_pool'],
    options: [
      { id: 'street',  label: 'Street map' },
      { id: 'imagery', label: 'USGS Imagery' },
    ],
    detail: { label: 'Detailed streets' },
    helpLabel: 'About the basemaps',
    help: [
      'The default is a light street map (OpenFreeMap Positron) when zoomed out. Detailed streets (OpenFreeMap Liberty, the same OpenStreetMap data drawn in more detail) appear automatically when zoomed in to a {unit}.',
      'You can turn detailed streets on or off at any scale. Your choice stays until you zoom across that point again. With imagery, the detailed roads and labels are always drawn.',
    ],
    imagery: {
      tiles: ['https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile/{z}/{y}/{x}'],
      tileSize: 256,
      maxzoom: 16,
      fadeToZoom: 17,
      attribution: 'Imagery: <a href="https://www.usgs.gov/core-science-systems/national-geospatial-program/national-map" target="_blank" rel="noopener noreferrer">USGS The National Map</a> (USDA, USGS orthoimagery)',
      note: 'Imagery shown up to zoom {zoom}; street map beyond',
      fillOpacity: 0.5,
    },
    // Rhode Island: RIGIS 2020 orthophotos, 6 inch
    localImagery: {
      tiles: ['https://maps.edc.uri.edu/rigis/rest/services/IMG/RI_202004_RGBI_6in_web/ImageServer/exportImage' +
        '?bbox={bbox-epsg-3857}&bboxSR=3857&imageSR=3857&size=256,256&format=jpgpng&f=image'],
      label: 'Imagery (USGS; RIGIS close up)',
      source: 'RIGIS 2020 orthophotos (6-inch)',
      dates: 'April 29 to May 2, 2020',
      attribution: 'University of Rhode Island Environmental Data Center and RIGIS, CC BY 4.0',
      minzoom: 15,
      maxzoom: 18,
      usgsUntil: 17,
      note: 'RIGIS 2020 imagery from zoom {zoom}',
    },
  },

  // Always on the map, as OpenStreetMap's attribution guidelines ask; the full
  // credits are behind the "i" button.
  shortCredit: { text: '© OpenStreetMap contributors', url: 'https://www.openstreetmap.org/copyright' },

  // Shown in the map's attribution control, next to the basemap's own credit.
  attribution: 'Data: FEMA NFHL and OpenFEMA NFIP, USACE NSI, USA Structures (FEMA/ORNL), US Census Bureau',

  map: {
    minZoom: 7,                 // the town tiles start at zoom 7
    maxZoom: 18,
    fitToSource: 'towns',       // first view: this source's extent (from its PMTiles header)
    fitPadding: 24,
    homeSource: 'aoi_outline',  // the home button: this source's extent, the whole area
    homeLabel: 'Show the whole area',
  },

  // PMTiles files under web/data/ and the layer name inside each.
  // Paths are relative to index.html.
  sources: {
    towns:       { url: 'data/towns.pmtiles',       layer: 'towns' },
    flood_zones: { url: 'data/flood_zones.pmtiles', layer: 'flood_zones' },
    structures:  { url: 'data/structures.pmtiles',  layer: 'structures' },
    flood_points: { url: 'data/flood_points.pmtiles', layer: 'flood_points' },
    building_points: { url: 'data/building_points.pmtiles', layer: 'building_points' },
    buildings:   { url: 'data/buildings.pmtiles',   layer: 'buildings' },
    aoi_outline: { url: 'data/aoi_outline.pmtiles', layer: 'aoi_outline' },
  },

  // The claims and policies that could be placed in a county but not in a town
  // (no shape, so not in the tiles): one row per county, in a small JSON file.
  // The file also carries the dates that label the policy and claims windows.
  notAssigned: { url: 'data/unit_not_assigned.json' },

  // The strip under the map: claims paid and policies in force by year, for the
  // whole area or the selected unit (rows from transform 65; aoiId is the whole
  // area's unit_id). Its name in the title is the one on the area outline, which
  // comes from the lake. {name} and {first_policy_year} are replaced.
  timeline: {
    url: 'data/unit_timeline.json',
    aoiId: 'AOI',
    title: 'NFIP claims paid and policies in force by year: {name}',
    paidLabel: 'Claims paid',
    policiesLabel: 'Policies in force',
    notAvailable: 'not available',
    noPolicies: 'Policies: not available',
    partYear: 'part year',
    yearStep: 10,                 // label every tenth year on the year axis
    referenceDate: 'the reference date',
    hide: 'Hide',
    show: 'Show',
    keys: 'Use the left and right arrow keys to read a year and its flood episodes.',
    columns: ['Year', 'Claims', 'Claims paid', 'Policies in force', 'Flood episodes'],

    // Flood episodes: the ticks under the bars (colors in css/style.css) and
    // their list in the tooltip (transforms 66 to 68)
    episodesUrl: 'data/unit_episodes.json',
    eventsFrom: 1996,             // NCEI records these flood types from this year
    listed: 4,                    // episodes named in the tooltip; the rest are counted
    months: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
    laneName: { inland: 'inland', coastal: 'coastal' },
    styleName: { here: 'placed here', zone: 'zone-wide', none: 'claims only' },
    placement: {
      points: 'placed by location points',
      name: 'placed by place name',
      zone: 'zone-wide',
      none: 'no event recorded here',
      area: 'whole area only',
    },
    uncertain: 'location uncertain',
    uncertainSome: 'location uncertain for {n} of {total} events',
    noRecords: 'no event records before 1996',
    noEpisodes: 'No flood episodes recorded',
    noClaims: 'no claims matched',
    underOneClaim: 'under 1 claim',
    more: '+{n} more',
    episodesFailed: 'The flood episodes did not load',

    // River and tide gauge flood categories under each episode (transforms 71
    // to 73). summaryUrl has the whole area's line per episode; a selected
    // unit's own gauges are read from levelsUrl. {type}, {category}, {n},
    // {total}, {name}, {result} are replaced.
    gauges: {
      listUrl: 'data/flood_gauges.json',
      levelsUrl: 'data/gauge_levels.json',
      summaryUrl: 'data/episode_gauges.json',
      typeName: { river: 'River gauges', tide: 'Tide' },
      riverLine: '{type}: {category} at {n} of {total}',   // total: gauges with a record
      stopAtMinor: ' ({n} stop at minor)',                  // said beside moderate and major
      tideLine: '{type}: {category}',
      noneRiver: '{type}: none of {total} reached minor',
      noneTide: '{type}: none reached minor',
      noRecordLine: '{type}: no record',
      orHigher: '{category} or higher',                     // not after major
      level: '{ft} ft',
      topMinor: 'top stage: minor',
      atGauge: 'At this gauge ({name}): {result}',
      noGauge: 'No river or tide gauge in {name}',
      inArea: 'Across {name}: {line}',
      pinHint: 'Click the year, or press Enter, to list the gauges',
      close: 'Close',
      failed: 'The gauge categories did not load',
    },
    caveat: 'Dollars as paid, not adjusted for inflation · No policy counts before {first_policy_year} · One storm can dominate a year',
    helpLabel: 'About this chart',
    help: [
      '{Unit} figures are estimates: records are located by census tract and split across the {units}. The whole-area figures also include records not placed in a {unit}.',
      'Policy counts are those in force on 31 December of each year, and on the latest date for the last year. The counts for 2010 and 2011 may be low by about 1%.',
      'Claims paid use the left axis and policies in force the right. Both start at zero and change with the selection, so where the line crosses the bars means nothing.',
      'Ticks under the bars are flood episodes from NOAA Storm Events, inland (blue) and coastal (pink), at their start date. Records of these events start in 1996.',
      'A solid tick is an event placed in the selected {unit} by its location points or place name. A hollow tick is zone-wide: it covers the whole National Weather Service forecast zone, not one place. A short grey tick means the {unit} has claims in that episode but no event is recorded there.',
      'Flood event points mark a general location, not the site of flooding. “Location uncertain” means none of an event’s points fall in the town/city of the reference place named in the record.',
      'Claims are matched to an episode by date only, from 1 day before it to 2 days after, which does not show that it caused them. Claims outside every episode, and episodes without a record, are why some claims in the bars have no tick.',
      'NOAA’s damage estimates are not shown: {damage_missing_pct}% of the flood records here have none. {damage_zero}Large figures can be county totals attached to one village.',
      'Gauge lines give the highest flood category reached at river and tide gauges from 1 day before an episode to 3 days after it (less where the next episode begins), compared with today’s NWS flood stages. “Major at 6 of 9” means that 6 gauges reached major, of the 9 with a record for those dates.',
      'A category applies at the gauge, not across the {unit}. Some gauges have no stage above minor. “Or higher” means the readings have gaps, so the water may have gone higher. {gauge_sparse}Click a year, or press Enter on the chart, to keep it open and list the gauges.',
    ],
    loadFailed: 'The timeline data did not load',
  },

  // The figures the "?" and About quote about the Storm Events records
  // (transform 70): {damage_missing_pct}, {name_agree_pct} and
  // {name_near_agree_pct}, shown as whole numbers, and {damage_zero}
  stormSummary: {
    url: 'data/storm_summary.json',
    // {damage_zero} in the "?" and About: this sentence, or nothing where the
    // file's damage_zero_from is null. {claims} is claimsPaid when the file's
    // claims_paid_since_zero is true, else nothing
    zeroFrom: 'Every record from {year} on is zero{claims}. ',
    claimsPaid: ' although claims were paid',
    // {damage_zero_clause} in About: the same fact inside a sentence
    zeroClause: 'every record from {year} on is zero{claims}, ',
    loadFailed: 'The Storm Events figures did not load',
  },

  // The gauge figures the "?" and About quote (transform 74): {gauge_sparse} and
  // {gauge_nos}, each a sentence built from the file
  // {no_total} in About: the share of claims in no total, from the file
  nfipNotes: {
    url: 'data/nfip_notes.json',
    noTotal: ' (about {pct} percent of claims)',
    underOne: ' (under 1 percent of claims)',
    loadFailed: 'The claims note did not load',
  },

  // {imagery_note} in About: how recent the building outlines are, from the file
  outlineNotes: {
    url: 'data/outline_notes.json',
    some: 'Here about {pct} percent are mapped from {year} imagery and the rest from older imagery, so newer buildings may be missing. ',
    all: 'Here they are mapped from {year} imagery, so newer buildings may be missing. ',
    plain: 'Newer buildings may be missing. ',
    loadFailed: 'The building outline note did not load',
  },

  gaugeNotes: {
    url: 'data/gauge_notes.json',
    sparse: 'Some gauges ({place} before {year}, for example) often have no record for an episode. ',
    sparsePlain: 'Some gauges often have no record for an episode. ',
    // left out where the file's nos_date is null
    nos: ' NOAA’s own coastal thresholds are lower and would rate some floods higher: on {date}, {nos} rather than {nws}.',
    loadFailed: 'The gauge notes did not load',
  },

  // Flood bands. suffix: the part of a town column name that names the band,
  // as in buildings_<suffix>, buildings_<suffix>_share (configs/_web.yaml).
  bands: [
    { id: 'sfha',   label: '100-year (SFHA)',                    shortLabel: '100-year',        suffix: '100' },
    { id: 'ext500', label: '500-year',                            shortLabel: '500-year',        suffix: '500' },
    { id: 'pct02',  label: 'Additional risk in a 500-year flood', shortLabel: 'Additional risk', suffix: 'add500' },
  ],
  defaultBand: 'ext500',
  bandHint: '100-year and 500-year include all buildings within each flood zone. ' +
    'Additional risk: buildings outside the 100-year flood zone that fall in the 500-year flood zone. ' +
    'Many municipalities now plan for the 500-year flood as storms grow larger and more frequent.',
  bandHintFixed: 'This measure does not depend on the flood band.',

  // What to color the towns by. Shown in the Measure list, in this order.
  //   group          'exposure' or 'insurance' (the headings of the list)
  //   kind           'band': the column follows the flood band buttons;
  //                  columnTemplate has {band}, replaced by the band's suffix.
  //                  'single': one column, whatever the band
  //   format         int | usd | usdWhole | pct1 | pct1s | ratio1 (see FORMATS in app.js)
  //   method         'quantile': breaks from the data (the non-zero values of
  //                  the basis band, so the three bands share colors), or
  //                  'fixed': breaks, labels and an optional palette set here
  //   note           the "?" beside the legend title; on a band measure
  //                  choropleth.scaleNote ends the same paragraph
  //   notes          instead of note: the whole "?" text, as paragraphs
  //   zeroIsNone     a value of 0 is drawn as "None"
  //   missing        text for a town with no value (the column is absent in the
  //                  tile); those towns are grey and hatched. {n} is how many.
  //   rank           the order of the ranked list: 'desc' (largest first, the
  //                  default) or 'asc' (smallest, or steepest fall, first)
  //   shortLabel     optional: the name in the Measure list, where label is too
  //                  long for it (the legend and ranked list use label)
  //   {since} in a label is the first year of the claims window, from the data.
  metrics: [
    { id: 'bcount', group: 'exposure', kind: 'band',
      label: 'Buildings (total)',
      columnTemplate: 'buildings_{band}', format: 'int', method: 'quantile', zeroIsNone: true,
      note: 'Number of buildings in the {unit} with any part of the building located within the flood zone. A count follows the size of the {unit}.' },
    { id: 'bshare', group: 'exposure', kind: 'band',
      label: 'Buildings (%)',
      columnTemplate: 'buildings_{band}_share', format: 'pct1', method: 'quantile', zeroIsNone: true,
      note: 'Percent of all buildings in the {unit} with any part of the building located within the flood zone.' },
    { id: 'pcount', group: 'exposure', kind: 'band',
      label: 'People at night (total)',
      columnTemplate: 'people_{band}', format: 'int', method: 'quantile', zeroIsNone: true,
      note: 'Number of people in the {unit}, in structures within the flood zone at 2 AM (NSI estimate). A count follows the size of the {unit}.' },
    { id: 'pshare', group: 'exposure', kind: 'band',
      label: 'People at night (%)',
      columnTemplate: 'people_{band}_share', format: 'pct1', method: 'quantile', zeroIsNone: true,
      note: 'Percent of the {unit}’s night total who are in structures within the flood zone at 2 AM (NSI estimate).' },
    { id: 'dcount', group: 'exposure', kind: 'band',
      label: 'People by day (total)',
      columnTemplate: 'people_day_{band}', format: 'int', method: 'quantile', zeroIsNone: true,
      note: 'Number of people in the {unit}, in structures within the flood zone at 2 PM, including people at places of work, shops, schools, etc. (NSI estimate). A count follows the size of the {unit}.' },
    { id: 'dshare', group: 'exposure', kind: 'band',
      label: 'People by day (%)',
      columnTemplate: 'people_day_{band}_share', format: 'pct1', method: 'quantile', zeroIsNone: true,
      note: 'Percent of the {unit}’s daytime total who are in structures within the flood zone at 2 PM, including people at places of work, shops, schools, etc. (NSI estimate).' },
    { id: 'ratio', group: 'insurance', kind: 'single',
      label: 'NFIP policies per 100 buildings in the 100-year zone',
      shortLabel: 'Policies per 100 buildings (100-year)',
      column: 'policies_per_100_buildings_100', format: 'ratio1', method: 'fixed',
      breaks: [25, 50, 75, 100],
      labels: ['Under 25', '25 to 50', '50 to 75', '75 to 100', '100 or more (not full coverage)'],
      missing: 'Under 50 buildings in the zone: {n} {units}',
      notes: [POLICY_UNIT, 'Hatched: fewer than 50 buildings in the 100-year zone.'] },
    { id: 'change', group: 'insurance', kind: 'single',
      label: 'Change in policies in force, first date to reference date',
      shortLabel: 'Change in policies in force',
      column: 'policies_change_pct', format: 'pct1s', method: 'fixed', rank: 'asc',
      breaks: [-50, -10, 10, 30],
      labels: ['Fell by more than 50%', 'Fell by 10% to 50%', 'Within 10% either way', 'Rose by 10% to 30%', 'Rose by more than 30%'],
      palette: ['#e66101', '#fdb863', '#f7f7f7', '#b2abd2', '#5e3c99'],
      missing: 'Not shown: fewer than 50 policies at the start ({n} {units})',
      note: 'Policies in force on {ref_date} against {first_date}. Orange: fewer policies. Purple: more.' },
    { id: 'paid', group: 'insurance', kind: 'single',
      label: 'Paid on flood claims since {since}, per building',
      shortLabel: 'Claims paid per building since {since}',
      column: 'paid_since_per_building', format: 'usdWhole', method: 'quantile', zeroIsNone: true,
      note: 'Dollars paid since {since} divided by all the buildings in the {unit}. As paid, not adjusted for inflation. One storm can dominate a {unit}.' },
  ],
  defaultMetric: 'bshare',
  groups: { exposure: 'Flood exposure (follows the flood band)', insurance: 'Flood insurance and claims' },

  choropleth: {
    source: 'towns',
    basisBand: 'ext500',        // the quantile breaks come from this band's values, for all bands
    classes: 5,
    palette: ['#dadaeb', '#bcbddc', '#9e9ac8', '#756bb1', '#54278f'],
    noneColor: '#eceff1',       // towns with nothing in the band
    noneLabel: 'None',
    noValueColor: COLORS.noValue,
    hatch: { color: '#4a4f57', size: 16, width: 2 },   // lines over a town with no value (px)
    fillOpacity: 0.8,
    scaleNote: 'The three flood bands share the same legend, with breaks taken from the 500-year values.',
    // The fill fades out as you zoom in, in every basemap (the outlines stay): full
    // opacity up to zoom fullUntil, none from zoom noneBy.
    fade: { fullUntil: 12, noneBy: 14 },
    // Town outlines: a white casing under a thin dark grey line, so they
    // show on light and on dark fills (widths in px)
    outline: {
      casing: { color: '#ffffff', width: 2,   opacity: 0.9 },
      line:   { color: '#4a4f57', width: 0.7, opacity: 1 },
    },
    statsZoom: 7,               // tiles read once at this zoom to get every town's values
  },

  // Outline of the area of interest: a dark line above the towns and the
  // flood zones, below the basemap labels. Always on. width: [zoom, px] stops.
  aoiOutline: {
    source: 'aoi_outline',
    color: '#111111',
    width: [[6, 2.5], [14, 3.5]],
    opacity: 1,
    legend: 'Area of interest',
  },

  // Details panel: click a unit to open it. It takes the ranked list's place
  // on a wide screen and is a bottom sheet on a phone (phoneMedia is the same
  // width as the @media rule in css/style.css). Numbers come from the unit's
  // own tile attributes (towns.pmtiles). {band} in a text is replaced by the
  // label of the band chosen on the map; {ref_date}, {first_date} and
  // {since_year} by the dates in the not-assigned file.
  townPanel: {
    phoneMedia: '(max-width: 720px)',
    backText: '← Ranked list',
    closeText: '×',
    closeLabel: 'Close details',
    selection: { color: '#1d2733', width: 3.2, opacity: 0.95 },   // outline of the selected unit
    // unit_kind -> a line under the name (government units need none)
    kindNotes: {
      statistical: 'A statistical area, not a government.',
      administrative: 'An administrative area.',
      other: 'Not a municipal government.',
    },
    tabsLabel: 'Details',

    // The line under the name: the whole unit's buildings and structure value.
    // {buildings} (with its noun) and {value} are replaced.
    totals: '{buildings} · {value} value',

    // The exposure table. A row is a measure, a column a flood band. Columns
    // <measure>_100, _500, _add500; share: also <measure>_<band>_share, printed
    // under the number. sub: a subset of the row above, indented. format usdRow: one unit across the row, billions if any
    // value in it is $1B or more, otherwise millions.
    exposure: {
      tab: 'Exposure',
      caption: 'Buildings, residential buildings, structure value and people in each flood band',
      measureColumn: 'Measure',
      bandHeadings: { sfha: '100-yr', ext500: '500-yr', pct02: 'Addl' },
      rows: [
        { label: 'Buildings', measure: 'buildings', format: 'int', share: true },
        { label: 'Residential only', measure: 'res_buildings', format: 'int', sub: true },
        { label: 'Value', measure: 'value', format: 'usdRow', share: true },
        { label: 'People, night', measure: 'people', format: 'int', share: true },
        { label: 'People, day', measure: 'people_day', format: 'int', share: true },
        { label: '65+, night', measure: 'people_o65', format: 'int' },
      ],
      legend: 'Shaded: the band on the map. % = share of the {unit}.',
      helpLabel: 'About these numbers',
      help: [
        'Select a column heading to show that band on the map.',
        'Each % is the share of the {unit}’s own total, all flood bands and outside them.',
        'Buildings are counted if any part of the outline touches the zone. People are modeled 2 AM (night) and 2 PM (day) estimates, and value is a modeled estimate, not an assessed value.',
      ],
    },

    // The other tabs, in order. rows(p, f, x) returns [[label, text]]: p the
    // unit's attributes; f the formatters (int, n(value, one, many) for a count
    // with its noun, usd, usdWhole, pct1, pct1s, ratio1); x
    // { refDate, firstDate, sinceYear } as short texts (the dates are 'the
    // reference date' and so on until the file has loaded). notes open from the
    // "?" beside the heading. money: the tab's dollar totals, which share one
    // unit (f.usd: billions if any is $1B or more, otherwise millions, two
    // decimals); f.usdWhole is whole dollars, for amounts per building.
    sections: [
      { tab: 'Insurance', heading: 'NFIP policies in force', helpLabel: 'About the policy numbers',
        rows(p, f, x) {
          const has = (v) => v !== undefined && v !== null && v !== '';
          const lines = [];
          lines.push(['On ' + x.refDate, f.n(p.policies_ref || 0, 'policy', 'policies')]);
          lines.push(['Rated in the 100-year zone', f.int(p.policies_sfha_ref || 0)]);
          if (has(p.policies_per_100_buildings_100)) {
            const r = Number(p.policies_per_100_buildings_100);
            lines.push(['Per 100 buildings in the 100-year zone',
              f.ratio1(r) + (r >= 100 ? ': many policies per building, not full coverage' : '')]);
          } else {
            lines.push(['Per 100 buildings in the 100-year zone',
              'Not shown: ' + f.n(p.buildings_100 || 0, 'building', 'buildings') + ' in the zone (fewer than 50), ' + f.n(p.policies_sfha_ref || 0, 'policy', 'policies')]);
          }
          const change = (Number(p.policies_ref) || 0) - (Number(p.policies_first) || 0);
          const sign = change > 0 ? '+' : change < 0 ? '−' : '';
          const move = f.int(p.policies_first || 0) + ' to ' + f.int(p.policies_ref || 0) + ' (' + sign + f.int(Math.abs(change));
          lines.push(['Change since ' + x.firstDate, has(p.policies_change_pct)
            ? move + ', ' + f.pct1s(p.policies_change_pct) + ')'
            : move + '; no percentage: fewer than 50 policies at the start)']);
          return lines;
        },
        notes: [
          POLICY_UNIT,
          'Policies are placed by census tract and split across the {units} by where the buildings are, so {unit} numbers are estimates. The first date may be low by about 1%.',
        ] },
      { tab: 'Claims', heading: 'Flood claims', helpLabel: 'About the claim numbers',
        money: ['paid_all', 'paid_since', 'top_year_paid'],
        rows(p, f, x) {
          const has = (v) => v !== undefined && v !== null && v !== '';
          const lines = [];
          lines.push(['All years', f.n(p.claims_all || 0, 'claim', 'claims') + ', ' + f.usd(p.paid_all || 0) + ' paid']);
          lines.push(['Since ' + x.sinceYear, f.n(p.claims_since || 0, 'claim', 'claims') + ', ' + f.usd(p.paid_since || 0) + ' paid'
            + (has(p.paid_since_per_building) ? ' (' + f.usdWhole(p.paid_since_per_building) + ' per building)' : '')]);
          lines.push(['Largest year', has(p.top_year) ? Math.round(Number(p.top_year)) + ', ' + f.usd(p.top_year_paid || 0) + ' paid' : 'No claims']);
          return lines;
        },
        notes: [
          'Dollars are as paid, not adjusted for inflation. One storm can dominate a {unit}. Claims count every filed claim, including those that paid nothing.',
        ] },
    ],
  },


  // Building popup text. The tiles leave out empty values, so every field is
  // read as "maybe missing" and a missing one is simply not shown.
  //   bands        flood_band value -> label, as the legend and toggles say it
  //   nsiBands     the same bands as a short phrase, for the "Zone at the NSI point" line
  //   rows(p, f)   the lines of the popup for the feature properties p; f has the
  //                formatters int and usd. Returns { title, lines: [[label, value]] }.
  buildingPopup: {
    bands: { 'SFHA': '100-year (SFHA)', '0.2 PCT': 'Additional risk in a 500-year flood', 'OUTSIDE': 'Outside both' },
    nsiBands: { 'SFHA': '100-year (SFHA)', '0.2 PCT': 'additional risk in a 500-year flood', 'OUTSIDE': 'outside' },
    rows(p, f) {
      const has = (v) => v !== undefined && v !== null && v !== '';
      const band = (v) => (has(v) ? (this.bands[v] || v) : null);
      const lines = [];
      const pair = (label, under, over) => {
        if (!has(under) && !has(over)) return;
        const part = (v, text) => (has(v) ? f.int(v) + ' ' + text : 'unknown ' + text);
        lines.push([label, part(under, 'under 65') + ', ' + part(over, 'aged 65 and over')]);
      };
      if (!(p.matched === true || p.matched === 'true')) {
        lines.push(['', 'No NSI record']);
        if (has(p.occ_cls)) lines.push(['Occupancy class (USA Structures)', p.occ_cls]);
        if (has(p.flood_band)) lines.push(['Flood band', band(p.flood_band)]);
        return { title: 'Building (USA Structures outline)', lines };
      }
      if (has(p.flood_band)) lines.push(['Flood band', band(p.flood_band)]);
      if (has(p.flood_band_nsi) && p.flood_band_nsi !== p.flood_band) {
        lines.push(['Zone at the NSI point', this.nsiBands[p.flood_band_nsi] || p.flood_band_nsi]);
      }
      if (has(p.use_type)) lines.push(['Use type', p.use_type]);
      if (has(p.occ_codes)) lines.push(['Occupancy codes', p.occ_codes]);
      if (has(p.n_nsi)) lines.push(['NSI structures', f.int(p.n_nsi)]);
      if (has(p.val_struct)) lines.push(['Structure value', f.usd(p.val_struct) + ' (USACE modeled estimate)']);
      pair('Night population (2 AM)', p.pop2amu65, p.pop2amo65);
      pair('Day population (2 PM)', p.pop2pmu65, p.pop2pmo65);
      return { title: 'Building (USA Structures outline)', lines };
    },
  },

  // Popup of a structure point: an NSI point, or a building with no NSI record.
  structurePopup: {
    rows(p, f) {
      const has = (v) => v !== undefined && v !== null && v !== '';
      const bands = CONFIG.buildingPopup.bands;
      const lines = [];
      // only a point standing for a building with no NSI record carries build_id
      if (has(p.build_id)) {
        if (has(p.flood_band)) lines.push(['Flood band', bands[p.flood_band] || p.flood_band]);
        return { title: 'Building with no NSI record (no value or occupant data)', lines };
      }
      const pair = (label, under, over) => {
        if (!has(under) && !has(over)) return;
        const part = (v, text) => (has(v) ? f.int(v) + ' ' + text : 'unknown ' + text);
        lines.push([label, part(under, 'under 65') + ', ' + part(over, 'aged 65 and over')]);
      };
      if (has(p.occtype)) lines.push(['Occupancy type', p.occtype]);
      if (has(p.flood_band)) lines.push(['Flood band', bands[p.flood_band] || p.flood_band]);
      if (has(p.fema_zone)) lines.push(['FEMA zone at the point', p.fema_zone]);
      if (has(p.val_struct)) lines.push(['Structure value', f.usd(p.val_struct) + ' (USACE modeled estimate)']);
      pair('Night population (2 AM)', p.pop2amu65, p.pop2amo65);
      pair('Day population (2 PM)', p.pop2pmu65, p.pop2pmo65);
      return { title: 'NSI structure (point)', lines };
    },
  },

  // Ranked list, under Selection. It ranks by the measure and band chosen on
  // the map and is a second way to pick a unit: each entry is a button.
  // {metric}, {band}, {n}, {total}, {name} are replaced.
  ranking: {
    heading: 'Ranked {units}',
    helpLabel: 'About this list',
    intro: 'Ranked by {metric}{band}. Choose a {unit} here, or click one on the map, to see its flood exposure and insurance.',
    introAsc: 'Smallest first (the steepest fall).',
    count: '{n} {units} have any in this band.',
    countOne: '{n} {unit} has any in this band.',
    countFixed: '{n} of {total} {units} have a value.',
    countFixedOne: '{n} of {total} {units} has a value.',
    listLabel: '{Units} ranked by {metric}{band}',
    empty: 'No {unit} has any in this band.',
    notShown: 'Not shown',
    announce: 'Selected {name}.',
    openOnPhone: false,
    // Under the list: what could not be placed in a unit (see the not-assigned file)
    notAssignedShort: 'Some records are not placed in a {unit}.',
    notAssignedHelpLabel: 'About the records not placed',
    notAssigned: 'Not placed in a {unit}: {claims} ({paid} paid, all years); {policies_first} on {first_date}, {policies_ref} on {ref_date}. These have no shape on the map; see About.',
    notAssignedFailed: 'The file of records not placed in a {unit} did not load.',
  },


  // About dialog. Each section has a heading and a list of blocks, drawn in
  // order: a string is a paragraph; { sub } a subheading; { ul } and { ol }
  // lists, whose items are strings or { id, text } (an id can be jumped to);
  // { perCounty } one line for each county row of the not-assigned file
  // ({name}, {claims_all}, {paid_all}, {policies_first}, {policies_ref}).
  // In any string, **words** are bold, [label](https://…) opens a link in a new
  // tab and [label](#id) jumps to that section or item of the dialog.
  // {…} values come from the data files (see tokens() in app.js).
  about: {
    button: 'About',
    title: 'About this map',
    closeText: '×',
    closeLabel: 'Close the About panel',
    sections: [
      { heading: 'What does this map show?', blocks: [
        '**How does flood insurance compare with flood exposure?**',
        'For each town and city, the map shows the number of buildings, the number of people and the estimated value of buildings in FEMA flood zones, and how that compares with flood insurance: how many National Flood Insurance Program (NFIP) policies are in force and what flood claims have paid. A timeline under the map shows claims and policies by year, with flood events and river and tide flood categories for the same period.',
        'Rhode Island is the example shown here. The code is designed to work for any state, or counties within one state.',
      ] },
      { heading: 'Map navigation', blocks: [
        { ol: [
          '**Flood band:** select 100-year, 500-year or Additional risk under Selection (defined below).',
          '**Measure:** select a measure from the drop-down list, such as the percentage of buildings in the flood band, or claims paid per building.',
          '**Legend:** the map legend shows the measure’s units and classes. Hatched towns/cities have too few buildings or policies for the measure to be meaningful; their counts remain in the town/city details. Town/city shading fades out with zoom so buildings are visible underneath.',
          '**Home button:** the house under the zoom buttons closes the selected town/city, goes back to the street map and returns to the whole area.',
          '**Ranked list:** towns and cities ranked by the selected measure, from highest to lowest. Selecting a name from the list, or a town/city on the map, zooms to it and opens its details.',
          '**Town/city details:** a table with Exposure, Insurance and Claims tabs for the selected town/city.',
          '**Timeline:** an interactive graph under the map, for the state or the selected town/city. Pointing at a year lists its flood events; clicking pins the pop-out.',
          '**Buildings:** individual buildings are shown at closer zoom, shaded by flood band.',
        ] },
      ] },
      { heading: 'Flood bands', blocks: [
        'From FEMA’s Flood Insurance Rate Maps, published digitally as the National Flood Hazard Layer ([see Data sources](#data-sources)).',
        { ul: [
          '**100-year:** FEMA special flood hazard area, with a 1% chance of flooding in any year. Owners with a federally backed mortgage here are required to carry flood insurance.',
          '**500-year:** areas with a 0.2% chance of flooding in any year, inclusive of the 100-year zone and areas protected by levees.',
          '**Additional risk:** buildings outside the 100-year flood zone that fall in the 500-year flood zone. Flood insurance is available here but not required, so these buildings are often uninsured.',
        ] },
      ] },
      { heading: 'Measures', blocks: [
        { sub: 'Flood exposure' },
        'Sources: [National Structure Inventory](#src-nsi) and [USA Structures](#src-outlines) ([see Data sources](#data-sources)). These depend on the flood band selected.',
        { ul: [
          '**Buildings** in each town/city that fall in the flood band (total count, % of the town/city).',
          '**People** in structures at night and by day; the daytime figures count people at places of work, shops, schools, etc. (total count, % of the town/city).',
        ] },
        { sub: 'Flood insurance and claims' },
        'Source: [OpenFEMA](#src-openfema) ([see Data sources](#data-sources)). These do not depend on the flood band.',
        { ul: [
          '**NFIP policies per 100 buildings in the 100-year zone.** A policy insures one unit, which may be a whole building such as a house, a single condominium unit, a building’s contents only, or a commercial property. A condominium building can therefore hold many policies, and a ratio of 100 or more means many policies per building; it is not the share of buildings or households insured. No count of uninsured buildings or people is provided in this map.',
          '**Change in policies in force,** from {first_date} to the latest date the data covers, {ref_date}. A policy is in force on a date if it has started, has not ended and has not been cancelled. FEMA’s policy file runs about six weeks behind.',
          '**Claims paid per building since {since_year}.** All claims with a loss in those years, in dollars as paid at the time, not adjusted for inflation.',
        ] },
      ] },
      { heading: 'Town/city details', blocks: [
        'The ranked list orders all towns and cities by the selected measure and shows each one’s value. Selecting a town or city zooms the map to it and replaces the list with its flood exposure, insurance and claims details.',
        { ul: [
          '**Exposure:** all buildings, residential buildings, estimated structure value and people, by flood band. Structure value is the depreciated cost of replacing the building, excluding land; it is not a current market value. The column for the selected flood band is shaded.',
          '**Insurance:** policies in force now, how many are rated in the 100-year zone, policies per 100 buildings, and the change in policies in force since {since_year}.',
          '**Claims:** claims filed and dollars paid over all years and since {since_year}, and the year with the largest payout.',
        ] },
        '**Insurance and claims figures are estimates.** FEMA’s insurance records have no street addresses, only a census block group. Each record is shared across the towns/cities of its census tract in proportion to where the tract’s buildings are located. These figures can therefore include fractions and are not exact counts. The building, value and people figures are not estimated this way: they come from the National Structure Inventory and USA Structures building data, counted directly within each town/city.',
      ] },
      { heading: 'The timeline', blocks: [
        'The timeline graph below the map shows:',
        { ul: [
          '**Claims paid** (bars, left axis), by year of loss.',
          '**Policies in force** (line, right axis), from {first_date}. The final year may be incomplete.',
        ] },
        '**Flood events.** The ticks under the graph are flood events recorded by NOAA since 1996: inland floods in the top row and coastal floods in the bottom row. A solid tick is an event located in the selected town/city, an outlined tick is an event recorded for its whole forecast zone, and a small grey tick marks claims paid with no event recorded there. Pointing at a year lists its events with the NFIP claims dated from 1 day before to 2 days after each. A match by date does not prove the event caused the claim.',
        '**River and tide gauges.** Each event also shows the National Weather Service flood category reached at river and tide gauges: minor, moderate or major. “Major at 6 of 9” means 6 of the 9 river gauges with a record for those dates reached major flood stage. A category applies at the gauge, not across the town/city. Some gauges have no record for older events. Flood categories are assigned by comparing past water levels with the flood stages the National Weather Service uses today. Those stages are revised over time as river channels, development and gauges change, so a past flood may be rated differently than it was at the time.',
      ] },
      { heading: 'Methods', blocks: [
        '**Buildings.** Buildings are included as points from the National Structure Inventory (NSI) and as polygons approximating building footprints from USA Structures. A building is in a flood band if any part of its polygon touches the zone, per FEMA’s definition. The building polygons on the map are shaded by flood band using the same rule, so the shaded footprints agree with the counts in the town/city details. Each NSI point is shaded by the flood band of its linked building; a point with no linked building takes the band at its own location. A building in a flood band with no NSI point is shown by a point on its footprint, with a dark ring when zoomed in. It counts as a building but adds no value or occupants.',
        '**Building value and occupants.** Building value and occupants come from the NSI. Building value is the depreciated cost of replacing the structure, excluding land; it does not represent market value or the full cost to rebuild, and it tends to run low. Occupants are modeled for 2 AM and 2 PM. Each NSI point is linked to the USA Structures polygon it falls in, or the nearest polygon within 20 meters. Polygons with a dashed outline have no NSI point: they count as buildings but add no building value or occupants.',
        '**Flood events.** NOAA records an inland flood event with a reference place name and one or more location points. The points are often derived from a distance and direction from the reference place and represent a general location, not the site of flooding; they may fall away from any river or stream, or in a neighboring town/city. Events are assigned to every town/city containing one of their points. Events with no location points are placed by place name, matched to a town/city through Census and USGS place names. Where none of an event’s points fall in the reference place’s town/city, the event is marked location uncertain. NOAA records coastal floods by National Weather Service forecast zone, and they are placed in every town/city in the forecast zone. Each record’s first location point was checked against the place names: where a record has both, they fall in the same town/city about {name_agree_pct} percent of the time, and {name_near_agree_pct} percent when the point is within half a mile of the named place. Storm events describe flooding across an area, so an event assigned to a town/city indicates flooding reported in or near it, not at a specific location.',
        'NOAA’s damage estimates are not included because they are incomplete and unreliable: {damage_missing_pct} percent of the flood records have none, {damage_zero_clause}and large figures can be county totals attached to one place.',
        '**Gauges.** For each event, the highest water level at each gauge is taken from its readings, its annual peak and any National Weather Service crest, from 1 day before to 3 days after the event, and compared with the gauge’s flood stages to assign the category. The pinned pop-out lists each gauge with its category and highest level. Only gauges inside the state with a flood stage are used. National Weather Service thresholds are used for both rivers and tides.{gauge_nos}',
      ] },
      { heading: 'Records not placed in a {unit}', blocks: [
        'Some policies and claims have a county but no usable census tract (older tract codes, or none recorded). These are counted only for their county and have no shape on the map. Records with no county at all, or outside the state, are not included in any total{no_total}.',
        { perCounty: '{name}, not assigned to a {unit}: {claims_all}, {paid_all} paid (all years); {policies_first} on {first_date}, {policies_ref} on {ref_date}.' },
      ] },
      { heading: 'Limits', blocks: [
        'These are screening-level estimates, not a detailed risk assessment. Data should be read for the town/city totals, not single buildings. Building values are modeled, are not representative of market values, and tend to run low; population is modeled from census blocks and leaves out visitors and people outdoors; mobile homes may be undercounted. Flood zones are regulatory maps, not a forecast of any one storm, and a building outside the flood bands can still flood. Insurance counts do not measure who is protected.',
        '[Limits of the data, in full](https://github.com/PamelaAGreen/flood_exposure_nfip/blob/main/08_spatial_joins/README.md#limits-of-the-data)',
      ] },
      { heading: 'Data sources', id: 'data-sources', blocks: [
        { ul: [
          { id: 'src-nsi', text: '**Buildings, value and occupants:** [USACE National Structure Inventory](https://www.hec.usace.army.mil/confluence/nsi), 2026 release.' },
          { id: 'src-outlines', text: '**Building polygons:** [USA Structures](https://gis-fema.hub.arcgis.com/pages/usa-structures) (FEMA and Oak Ridge National Laboratory), CC BY 4.0. {imagery_note}Polygons can be offset a few meters from the imagery.' },
          '**Flood zones:** [FEMA National Flood Hazard Layer](https://www.fema.gov/flood-maps/national-flood-hazard-layer).',
          { id: 'src-openfema', text: '**Flood insurance policies and claims:** [OpenFEMA](https://www.fema.gov/about/openfema/data-sets) NFIP Redacted Policies and Redacted Claims (v3). This product uses the Federal Emergency Management Agency’s OpenFEMA API, but is not endorsed by FEMA.' },
          '**Flood events:** [NOAA Storm Events Database](https://www.ncei.noaa.gov/access/storm-events-database/) (National Centers for Environmental Information), flood records since 1996.',
          '**River flood stages and crests:** [National Weather Service, National Water Prediction Service](https://water.noaa.gov).',
          '**River levels:** [USGS Water Data](https://api.waterdata.usgs.gov): 15-minute gage height readings and annual peaks, used to assign river flood categories.',
          '**Tide levels and coastal flood thresholds:** [NOAA Tides and Currents](https://tidesandcurrents.noaa.gov/).',
          '**Towns and cities:** US Census Bureau [cartographic boundary](https://www.census.gov/geographies/mapping-files/time-series/geo/cartographic-boundary.html) county subdivisions. They are simplified and clipped to the shoreline, so they are for display, not measurement.',
          '**Imagery basemap:** [USGS Imagery Only](https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer), The National Map. {imagery_close}',
          '**Street basemap:** [OpenFreeMap](https://openfreemap.org), [OpenMapTiles](https://openmaptiles.org) and [OpenStreetMap](https://www.openstreetmap.org/copyright).',
        ] },
        'All data are downloaded, processed and exported by the pipeline code. Sources that change often are checked nightly; sources published as occasional releases (National Structure Inventory, USA Structures, Census boundaries) are re-run when a new release is published. Map data files are exported after the pipeline’s checks pass, so they can be slightly older than the sources.',
      ] },
      { heading: 'Credits', blocks: [
        'Built by Pamela Green with Claude Code (Anthropic) as an AI coding assistant. [Source code on GitHub](https://github.com/PamelaAGreen/flood_exposure_nfip)',
        'Pipeline techniques learned while working through the exercises in [Matt Forrest’s SpatialLab](https://forrest.nyc/go/spatial-lab/).',
      ] },
    ],
  },

  // The "?" beside Layers. {grey_scale} and {outlines_scale} are the map
  // scales at the zooms where the grey points and the building outlines appear,
  // and {popup_scale} where a point's details open, at the area's latitude.
  layersHelp: {
    label: 'When layers appear',
    paragraphs: [
      'NSI Structure points in the 100-year zone (dark red) and with additional risk (orange) display from the whole-area view to finer zooms to see where flood-exposed buildings cluster. Zoomed out they overlap: deeper color means more points close together.',
      'A point is shaded by the flood band of its building, so it can differ from the zone at the point itself.',
      'Red and orange points with a dark ring (seen from about {ring_scale} and closer) are buildings in a flood band with no NSI record.',
      'Additional risk means buildings outside the 100-year flood zone that fall in the 500-year flood zone.',
      'Grey “outside both” points appear only when zoomed in (about {grey_scale} and closer), fading in. Click a point for its details from about {popup_scale}.',
      'The structure points switch off at about {outlines_scale}, where the building outlines appear. You can turn them back on there.',
      'Building outlines appear when zoomed in to a neighborhood (about {outlines_scale} and closer). Each is filled by its flood band; a dashed outline marks a building with no NSI record (no value or occupant data).',
      'A switch is greyed out where the view is too far out to draw its layer. Scales are approximate.',
    ],
  },

  // The order of the layer switches in the panel (the overlays below are in
  // drawing order)
  layerList: ['buildings', 'structures', 'flood_zones'],

  // One color key for building outlines and structure points, shown while either is
  // on: a column per overlay id (null: that layer has no such color)
  colorKey: {
    heading: 'Colors',
    columns: [{ overlay: 'buildings', label: 'outline', kind: 'swatch' }, { overlay: 'structures', label: 'point', kind: 'circle' }],
    rows: [
      { label: '100-year',        buildings: COLORS.structSfha,        structures: COLORS.structSfha },
      { label: 'Additional risk', buildings: COLORS.structPct02,       structures: COLORS.structPct02 },
      { label: 'Outside both',    buildings: COLORS.buildingOutside,   structures: COLORS.structOutside },
      { label: 'No NSI record (no value or occupant data)', buildings: COLORS.unmatchedLine, structures: COLORS.unmatchedLine, dashed: true },
    ],
  },

  // Overlay layers, in drawing order. Each entry is a switch in the panel.
  //   layers         MapLibre layer specs (the overlay's source is added for you,
  //                  unless a spec names its own)
  //   belowLabels    draw under the basemap's place names
  //   aboveSelected  draw above the selected-town outline
  //   auto           optional: the switch turns itself on at zoom on (and off at
  //                  zoom off) when the zoom crosses it; between crossings the
  //                  viewer's choice stays. It is greyed out where the layer has
  //                  nothing to draw (below its layers' minzoom).
  //   defaultOn      without auto: whether the layer starts on
  //   legend         optional: rows shown under the switch while it is on
  //   popup          optional: the name of a popup builder in this file (clicking a
  //                  feature of the overlay's layers opens it)
  //   popupFrom      optional: the zoom from which that popup opens
  overlays: [
    {
      id: 'flood_zones',
      label: 'Flood zones',
      source: 'flood_zones',
      defaultOn: false,
      belowLabels: true,
      aboveSelected: false,
      layers: [{
        id: 'flood-zones-fill',
        type: 'fill',
        'source-layer': 'flood_zones',
        paint: {
          'fill-color': ['case', ['==', ['get', 'SFHA_TF'], 'T'], COLORS.sfha, COLORS.pct02],
          'fill-opacity': 0.55,
        },
      }],
      legend: [
        { kind: 'swatch', color: COLORS.sfha,  label: '100-year (SFHA)' },
        { kind: 'swatch', color: COLORS.pct02, label: 'Additional risk' },
      ],
    },
    {
      id: 'buildings',
      label: 'Building outlines',
      source: 'buildings',
      auto: { on: 13 },
      belowLabels: true,
      aboveSelected: false,
      popup: 'buildingPopup',
      layers: [
        {
          id: 'buildings-fill',
          type: 'fill',
          'source-layer': 'buildings',
          minzoom: 13,
          paint: {
            // every building by its flood band; one with no NSI record is
            // marked by the dashed outline below, not by its fill
            'fill-color': ['match', ['get', 'flood_band'],
              'SFHA', COLORS.structSfha,
              '0.2 PCT', COLORS.structPct02,
              COLORS.buildingOutside],
            'fill-opacity': 0.9,
          },
        },
        {
          id: 'buildings-outline',
          type: 'line',
          'source-layer': 'buildings',
          minzoom: 14,
          filter: ['==', ['get', 'matched'], true],
          paint: {
            'line-color': '#000000',
            'line-opacity': 0.3,
            'line-width': ['interpolate', ['linear'], ['zoom'], 14, 0.3, 17, 0.8],
          },
        },
        {
          id: 'buildings-no-nsi',        // no NSI record (or no matched value)
          type: 'line',
          'source-layer': 'buildings',
          minzoom: 13,
          filter: ['!=', ['get', 'matched'], true],
          paint: {
            'line-color': COLORS.unmatchedLine,
            'line-width': ['interpolate', ['linear'], ['zoom'], 13, 0.8, 17, 1.8],
            'line-dasharray': [2, 1.5],
          },
        },
      ],
    },
    {
      id: 'structures',
      label: 'Structure points',   // used by the toggle and the legend
      source: 'structures',
      // on from the whole-area view, off where the building outlines appear
      auto: { on: 0, off: 13 },
      outsideFrom: OUTSIDE_FROM,   // where the grey points begin, for the "?" text
      popupFrom: 12,   // the tiles below zoom 12 carry only the flood band
      belowLabels: true,   // on at every zoom, so town names stay readable over them
      aboveSelected: true,
      // Separate layers, so the 100-year and additional-risk points are drawn
      // above the grey ones everywhere (a sort order within one layer holds only
      // inside a tile). Below zoom 10 they come from their own small file (the
      // structures tiles start at 10).
      layers: [{
        id: 'structures-circle',            // outside both, or no band
        type: 'circle',
        'source-layer': 'structures',
        minzoom: OUTSIDE_FROM,
        filter: ['!', ['in', ['get', 'flood_band'], ['literal', ['SFHA', '0.2 PCT']]]],
        paint: {
          'circle-radius': OUTSIDE_RADIUS,
          'circle-color': COLORS.structOutside,
          'circle-stroke-color': '#ffffff',
          'circle-stroke-width': POINT_STROKE,
          // fades in, so the town shading and the flood points stay readable
          'circle-opacity': ['interpolate', ['linear'], ['zoom'], OUTSIDE_FROM, 0, 12, 0.6, 13, 0.9],
          'circle-stroke-opacity': ['interpolate', ['linear'], ['zoom'], 11, 0, 12, 0.6, 13, 0.9],
        },
      }, {
        id: 'structures-circle-no-nsi',     // above the grey points, below the NSI flood points
        type: 'circle',
        source: 'building_points',
        'source-layer': 'building_points',
        layout: FLOOD_SORT,
        paint: BUILDING_POINT_PAINT,
      }, {
        id: 'structures-circle-flood-far',
        type: 'circle',
        source: 'flood_points',
        'source-layer': 'flood_points',
        maxzoom: 10,
        layout: FLOOD_SORT,
        paint: FLOOD_PAINT,
      }, {
        id: 'structures-circle-flood',
        type: 'circle',
        'source-layer': 'structures',
        minzoom: 10,
        filter: ['in', ['get', 'flood_band'], ['literal', ['SFHA', '0.2 PCT']]],
        layout: FLOOD_SORT,
        paint: FLOOD_PAINT,
      }],
      popup: 'structurePopup',
    },
  ],
};
