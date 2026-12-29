# 10 — The Web Map

Turn the gold tables into a static map: vector tiles in PMTiles files, a small
JSON table, and a MapLibre page that reads them straight from a folder. Add a
building layer (one polygon per building, with a flood band), an outline of the
area of interest, and a choice of basemaps. Publish the folder with GitHub
Pages. The code works for any area of interest; Rhode Island is the worked
example. I learned the pipeline techniques behind this repo by working through
the exercises in [Matt Forrest's SpatialLab (Modern GIS)](https://forrest.nyc/go/spatial-lab/);
the ideas and decisions in this step are mine.

## The idea

**A static map has no server.** The lake stays the source of truth. A script
reads chosen gold and silver tables, writes **PMTiles** files, and the browser
fetches only the tiles it needs. A **PMTiles** file is one file holding every
tile of a layer, with an index at the front. The page asks for byte ranges
(HTTP Range requests), so a 20 MB file costs the visitor a few hundred KB at a
time. Any host that serves files and honors Range requests works, and GitHub
Pages does.

**The config selects; `transform/` decides.** `configs/_web.yaml` lists, for
each layer, the source table, a filter, and the columns to keep (with rounding
for dollar values). Every rule (flood bands, occupancy groups, the building
link) stays in `transform/`. The tippecanoe settings live in
`cards/10-card-pmtiles.md`, and the script holds the same numbers.

**A file reaches `web/data/` only after its checks pass:** rows exported equal
lake rows, features at the maximum zoom equal lake rows (with one narrow,
listed tolerance), and the size is under the card's target. A failed check
leaves the old file alone.

**The flood bands** are the ones from step 08: `SFHA` (FEMA's 1% annual chance
zones), `0.2 PCT` (shaded X, the 0.2% chance) and `OUTSIDE`. **The 500-year
extent is the SFHA plus the 0.2% band.** On the map, the band buttons read
"100-year (SFHA)", "Additional risk in a 500-year flood" and "500-year". The
towns are not colored by "Outside both"; the building outlines still show it.

**The coloured areas are towns**, the Census county subdivisions (39 in Rhode
Island), joined to flood exposure, NFIP policies in force and NFIP claims in
`lake.unit_flood_summary` (transform 64). The map prints those numbers; the
shares, ratios and percentages are computed in the transform, not in the
browser.

**A building's flood band follows FEMA's any-part rule:** a building counts in
a zone if any part of its outline touches it, so `flood_band` on a building is
from the outline. The older point method (the NSI point's band) stays as
`flood_band_nsi` so the two can be compared.

## What's in here

```
10_web_map/
├── README.md                    ← this overview, the design, results
└── 10_web_map_runbook.md        ← the prompts, in order
```

Used by this step (elsewhere in the repo):

- `cards/10-card-pmtiles.md`: the tippecanoe settings for each layer, with the
  reason for each flag and the size target.
- `configs/_web.yaml`: the layers, their source tables, filters and columns.
- `scripts/10_export_web.sh`: `list`, `<layer>` or `all`. Reads the lake
  read-only, writes to `data/_tmp/`, runs tippecanoe, checks, then moves the
  file into `web/data/`.
- `.claude/skills/10-export-web-layers/`: the agent skill for the script.
- `rules/02-web.md`: five rules for the web export, imported by `CLAUDE.md`.
- `transform/40_buildings.sql`: `lake.buildings`. Its header holds the design,
  verbatim.
- `transform/50_aoi_outline.sql`: `lake.aoi_outline`. Its header holds the
  design, verbatim.
- `configs/16_usa_structures.yaml` and `configs/17_census_cb_counties.yaml`:
  two sources added by hand, with their silver tables, contracts
  (`contracts/silver_usa_structures.yaml`,
  `contracts/silver_census_cb_counties.yaml`) and lake registration. A new
  `land_arcgis_paged` method in `scripts/01_ingest_bronze.sh` pages by
  OBJECTID.
- `web/`: `index.html`, `css/style.css`, `js/config.js` (every label, color and
  setting), `js/app.js`, and `data/` (the tiles and the JSON).
- `scripts/serve_web.py`: a local server that honors Range requests, because
  `python3 -m http.server` does not.
- `.github/workflows/pages.yml`: publishes `web/` with GitHub Pages.
- `configs/21` to `24`, `scripts/storm_events.py`,
  `configs/_place_names.csv` and `transform/66` to `70`: the flood episodes
  on the timeline (see "Flood episodes" below).
- `configs/25` to `29`, `scripts/flood_gauges.py` and `transform/71` to `74`:
  the river and tide gauge lines on the timeline (see "River and tide gauges"
  below).

## The web layers

Fifteen files in `web/data/`, 58,237,151 bytes (55.54 MB) in all. 1 MB is 1,048,576 bytes.
"Features" is what I counted by decoding the file's tiles at the maximum zoom
or, for the JSON, the rows; the lake row counts are in the checks the script
prints.

| Layer | Source table | Columns | Features | Zoom | Size |
|---|---|---:|---:|---|---:|
| `towns` | `lake.unit_flood_summary`, `unit_type = 'county_subdivision'` | 43 | 39 | 7–12 | 0.26 MB |
| `unit_not_assigned` (JSON) | `lake.unit_flood_summary`, `unit_type = 'county_unassigned'` | 11 | 5 | none | 0.001 MB |
| `flood_zones` | `lake.silver_fema_nfhl`, filtered to the SFHA and 0.2% polygons | 3 | 7,185 (+2 allowed misses) | 8–14 | 6.99 MB |
| `structures` | `lake.structure_points` (in-AOI, non-phantom NSI points) | 10 | 360,613 | 10–14 | 27.05 MB |
| `flood_points` | `lake.structure_points`, the same rows in the 100-year or additional-risk band | 1 | 31,628 | 7–9 | 0.42 MB |
| `building_points` | `lake.building_points` (buildings in a flood band with no NSI point) | 2 | 6,444 | 7–14 | 0.73 MB |
| `buildings` | `lake.buildings` | 12 | 397,288 | 13–14 | 20.24 MB |
| `aoi_outline` | `lake.aoi_outline` | 1 | 1 | 6–14 | 0.08 MB |
| `unit_timeline` (JSON) | `lake.unit_timeline` | 5 | 1,960 | none | 0.14 MB |
| `unit_episodes` (JSON) | `lake.unit_episodes` | 11 | 1,150 | none | 0.25 MB |
| `storm_summary` (JSON) | `lake.storm_summary` | 5 | 1 | none | 0.0001 MB |
| `flood_gauges` (JSON) | `lake.flood_gauges` | 5 | 13 | none | 0.0015 MB |
| `gauge_levels` (JSON) | `lake.gauge_episode_levels` | 5 | 1,690 | none | 0.16 MB |
| `episode_gauges` (JSON) | `lake.episode_gauge_summary`, `unit_type = 'aoi'` | 11 | 130 | none | 0.03 MB |
| `gauge_notes` (JSON) | `lake.gauge_notes` | 5 | 1 | none | 0.0001 MB |
| `nfip_notes` (JSON) | `lake.nfip_notes` | 1 | 1 | none | 0.0000 MB |

Notes on the table:

- `towns` has each town's exposure by band (buildings, homes, value, people),
  the shares of the town's totals (one decimal), the policies in force, the
  policy ratio and change, and the claims, so the map needs no join in the
  browser. A value that is NULL in the lake (for example the policy ratio of a
  town with under 50 buildings in the 100-year zone) is left out of the tile,
  and the map draws that town hatched.
- `unit_not_assigned` (JSON): the policies and claims that have a
  county but could not be placed in a town (one row per county, no shape). The
  map prints their totals under the ranked list and in About, and takes the
  policy and claims dates from it.
- `huc12`, `huc12_occupancy` and `gauges` are still in `configs/_web.yaml`
  and the export script, but their files are no longer in `web/data/` and the
  map does not read them. Run `scripts/10_export_web.sh huc12` (or the others)
  to make them again. `flood_gauges` is a different layer: the river and tide
  gauges of the timeline.
- `flood_zones` keeps three columns (`FLD_ZONE`, `ZONE_SUBTY`, `SFHA_TF`). The
  filter repeats the 0.2% band rule from `transform/10_structures_master.sql`
  only to choose which polygons to draw.
- `structures` are the NSI points, shown on the map under "Structure points"
  (with `building_points`). The points
  in the 100-year and additional-risk bands show from the whole-area view until
  the building outlines appear at zoom 13; those outside both fade in from zoom
  11. Every point is in every zoom of its file, and a point's details open from
  zoom 12.
- `flood_points` is only the flood-band points (31,628), for zooms 7 to 9,
  below the first zoom of the `structures` file.
- `buildings` keeps `occ_cls`, `matched`, `n_nsi`, `use_type`, `occ_codes`,
  `flood_band`, `flood_band_nsi`, `val_struct` and the four population columns.
  `build_id`, `main_occtype` and `val_cont` stay in the lake. The address
  fields in the USA Structures source (`PROP_ADDR`, `PROP_CITY`, `PROP_ZIP`)
  are never exported.
- For tiled layers, integers, decimals and rounded values are cast to DOUBLE;
  the JSON keeps integers.

## The About dialog

The words are in the `about` block of `web/js/config.js`; `renderAbout` in
`web/js/app.js` draws them. `{…}` values are filled from the data files: the
dates, the lines by county, the Storm Events percentages, the NOS comparison
and the share of claims in no total (`transform/75`, `lake.nfip_notes`).

## Flood episodes on the timeline

Under the bars of the timeline, one tick for each NOAA Storm Events flood
episode: an inland row (Flash Flood, Flood, Debris Flow) and a coastal row
(Coastal Flood, Storm Surge/Tide), each tick at its start date. Solid: an event
placed in the selected town by its location points or place name. Hollow:
zone-wide. Small grey: the town has claims in the episode but no event is
recorded there. Pointing at a year lists its episodes, largest claims first.

### Sources

| Config | Source | How it runs | Rhode Island |
|---|---|---|---|
| `21_storm_events_details` | NCEI Storm Events, event records | nightly, `scripts/storm_events.py` | 2,412 rows of all event types since 1996 |
| `22_storm_events_locations` | NCEI Storm Events, location points | nightly, the same script | 2,286 rows, 1,452 with coordinates |
| `23_nws_forecast_zones` | NWS public forecast zones (16 April 2026) | by hand | 8 zones |
| `24_gnis_places` | USGS GNIS populated places | by hand | 410 places |

The script downloads a year again only when NCEI's file name for it changes (or,
for the points, when that year's events change). Each silver table has a
contract.

### Transforms

| Table | What it is | Rhode Island |
|---|---|---|
| `lake.storm_flood_events` (66) | the flood events of the area, typed; damage parsed but not exported | 344 events, 130 episodes |
| `lake.storm_event_units` (67) | event by town: 229 events placed by points, 34 by place name, 79 by zone, 2 in no town | 874 rows |
| `lake.unit_episodes` (68) | town or whole area by episode, with its NFIP claims | 1,150 rows |
| `lake.storm_name_check` (69) | does the named place lie in the same town as the begin point? | 229 events |
| `lake.storm_summary` (70) | the figures the map's text quotes: damage missing, the year from which it is all zero, name agreement | 1 row |

### Claims

A claim matches an episode when its date of loss is from 1 day before the
episode to 2 days after; in two windows it goes to the nearer episode, then to
the one with more events. **4,143 claims, $119.2 million**; 319 fall in two
windows and each is counted once. 577 of the 4,720 claims since 1996 ($4.5
million) match no episode. A match is by date only: it does not show that the
episode caused the claim.

Of the matched claims, 4,098 are in town rows (split by tract, as elsewhere) and
45 can be placed in no town. In 1,291 of the 4,098 ($31.0 million) the town has
no event recorded in that episode. Sandy is the example: Warwick has 32 claims
($687,169) and no event record.

### Name check

178 of 216 comparable events agree (82.4%): 85.4% for names that are town names,
75.5% through GNIS, 96.6% through the hand list. By NCEI's distance from the
named place: 89.0% up to half a mile, 80.6% up to 1 mile, 81.2% up to 2, 37.5%
beyond (8 events). `KENT`, `WATERMAN FOUR CORNER` and `LAKE SHRS` do not map
(10 events). It measures whether a record agrees with itself, not whether it is
right.

### Decisions and limits

- **Damage estimates are not shown.** 63% of the flood records have none (215 of
  344: 49 empty, 166 zero), every record from 2023 on is zero although claims
  were paid, and large figures can be county totals attached to one village.
- **Zone events are zone-wide,** inland and coastal alike: every town with more
  than 5% of its area in the zone (measured in EPSG:5070).
- **GNIS turns a name into a town and nothing more.** Its coordinates are never
  an event's location. A village on a town line maps to the town its point falls
  in.
- **Today's zones only.** Zone numbers change. An event in a zone that no longer
  exists counts for the whole area when the area is a whole state, and is
  dropped (and counted) when it is part of one. No Rhode Island event is
  affected.
- **The hand list belongs to one area.** `configs/_place_names.csv` must be
  replaced for another area; the run stops if it names a town outside it.
- **The figures in the text follow the data** (63%, 82%, 89% and "zero from
  2023 on" in Rhode Island, from `lake.storm_summary`); the last sentence is
  left out where there is no such year, and says "although claims were paid"
  only where NFIP claims were paid from that year on. One statement is typed and
  was seen in Rhode Island's records: that large figures can be county totals on
  one village.
- Tested in headless Chrome at 1280×650 and at 390×800; not on a real phone or
  in other browsers.

**Location uncertain.** An inland event placed by points is marked when none of
its points falls in the town/city of its `begin_location`. 33 events are
marked. Placement stays by point. An episode in the list says so when any event
placed there is marked.

## River and tide gauges on the timeline

Under each flood episode in a year's list, the flood category reached at the
gauges, for example "River gauges: major at 6 of 9 (2 stop at minor) · Tide:
minor". Click a year, or press Enter on the chart, to keep the list open; the
gauge line then lists each gauge with its category and highest level. With a
town or city selected, the line is "At this gauge (name): category, level". A
town or city without a gauge shows the whole area's line in grey, labelled
"Across Rhode Island:" (the area's name), with a note that it has no gauge.

### Sources

| Config | Source | How it runs | Rhode Island |
|---|---|---|---|
| `25_nws_gauges` | NWS gauges, flood stages and historic crests | nightly | 31 gauges in the box |
| `26_usgs_peaks` | USGS annual peaks | by hand | 2,651 rows |
| `27_usgs_episode_levels` | USGS 15-minute gage height, episode windows from 2008 | nightly | 12 sites, 520,548 rows |
| `28_noaa_tide_stations` | NOAA CO-OPS stations, thresholds and datums | by hand | 36 stations |
| `29_noaa_episode_levels` | NOAA water levels (MLLW), episode windows from 1996 | nightly | 5 stations, 767,071 rows |

The episode dates come from the lake, so in a nightly run a new episode gets
its readings the following night.

### Transforms

| Table | What it is | Rhode Island |
|---|---|---|
| `lake.flood_gauges` (71) | gauges inside the area with a flood stage; tide thresholds converted to MLLW; town within 500 m | 9 river, 4 tide |
| `lake.gauge_episode_levels` (72) | category at each gauge for each episode | 1,690 rows |
| `lake.episode_gauge_summary` (73) | counts for the whole area and for each town with a gauge | 1,690 rows |
| `lake.gauge_notes` (74) | the figures the "?" and About quote | 1 row |

### Decisions and limits

- **Window:** 1 day before an episode to 3 days after, cut where the next
  episode's window begins; an episode's own days are never cut.
- **Today's NWS flood stages** rate every episode, for rivers and tides. NOAA's
  National Ocean Service thresholds are lower; About gives one episode they
  would rate higher (they do so in 13).
- **A category applies at the gauge,** not across the town or city.
- **Minimums.** Readings that cover under 90% of the window, or have a gap over
  2 hours, give "or higher", unless a dated peak or crest decides it. "Major or
  higher" shows as "major".
- **No record is not "no flood".** Westerly has no record for 93 of the 130
  episodes: its readings begin in 2023.
- **Crests the readings contradict** (all readings within 1 hour more than
  0.5 ft lower) are left out.
- **Only gauges inside the area** with a flood stage are shown.

## The gold tables added in this step

### `lake.buildings`

One row per building (grain key `build_id`, the USA Structures `BUILD_ID`);
397,288 rows, 16 columns:

| Column | What it is |
|---|---|
| `build_id`, `occ_cls` | the building's ID and the source's occupancy class |
| `matched` | true if at least one in-AOI, non-phantom NSI point links to the building |
| `n_nsi` | how many NSI points link to it |
| `use_type` | `Residential`, `Non-residential` or `Mixed`, from the linked points' base occupancy codes |
| `occ_codes` | the distinct occupancy codes of the linked points |
| `main_occtype` | one occupancy type, for the lake only |
| `flood_band` | `SFHA`, `0.2 PCT` or `OUTSIDE`, from the building outline (any part) |
| `flood_band_nsi` | the same band from the NSI point, kept for comparison |
| `val_struct`, `val_cont` | structure and contents value, summed over the linked points |
| `pop2amu65`, `pop2amo65`, `pop2pmu65`, `pop2pmo65` | people at 2 AM and 2 PM, under 65 and 65 and over, summed |
| `geometry` | the building outline (MULTIPOLYGON, EPSG:4326) |

Grain check: 397,288 rows, 397,288 distinct `build_id`. Matched: 333,775.
Unmatched: 63,513 (16.0%; 52,697 of them residential, 83%). The sum of `n_nsi`
is 357,332, so 99.1% of the 360,613 in-AOI NSI points are linked, and 3,281 have
no building within 20 m. 17,481 buildings have two or more points (the most is
47); 12,884 of those (73.7%) have more than one occupancy code. By `use_type`:
Residential 299,144, Non-residential 27,335, Mixed 7,296.

By `flood_band` (outline):

| Band | Buildings | Structure value | Matched | Unmatched |
|---|---:|---:|---:|---:|
| `SFHA` | 18,951 | $12.53 billion | 15,132 | 3,819 |
| `0.2 PCT` | 15,418 | $9.60 billion | 12,793 | 2,625 |
| `OUTSIDE` | 362,919 | $148.96 billion | 305,850 | 57,069 |

Why USA Structures: the decision note in
[`docs/architecture-decisions.md`](../docs/architecture-decisions.md).

### `lake.structure_points`

The NSI points on the map, one row each (360,613). `flood_band` is the band of
the point's linked building, so a point is shaded like its building; a point
with no linked building (3,281) keeps the band at its own location.
`flood_band_point` holds that point band for every row, and `fema_zone` is the
FEMA zone at the point. 6,160 points differ from their point band: 6,123 are in
a higher-risk band through their building and 37 in a lower one. The bands are
17,401 SFHA, 14,227 0.2 PCT and 328,985 OUTSIDE.

### `lake.building_points`

One point, on the building's surface, for each building in a flood band with no
NSI point: 6,444 (3,819 SFHA, 2,625 0.2 PCT). The map draws them with the
structure points, with a dark ring from zoom 11, so the red and orange points
include them: 38,072 in all. They add nothing to any count. Footprints: 968
under 50 m², 3,013 from 50 to 100, 1,589 from 100 to 200 and 874 of 200 or
more, so many are probably sheds or garages. No size filter is applied, as the
town counts have none.

### `lake.aoi_outline`

One row, two columns (`name`, `geometry`): the union of the AOI counties from
the Census cartographic boundary file (`lake.silver_census_cb_counties`, 5
counties, GEOIDs 44001, 44003, 44005, 44007 and 44009), clipped to the
shoreline. 14 parts, 1,289 vertices, 2,843.4 km² (measured in EPSG:5070). It is
for drawing the edge of the area, not for measuring.

## Decisions

- **The config selects, `transform/` decides.** Only columns listed in
  `configs/_web.yaml` leave the lake. A filter that looks like a rule is
  commented as a copy.
- **Web layers come only from lake tables.** Never from bronze or raw files.
  `web/data/` is the one exception to the "no GeoJSON, no CSV" rule, and
  exports run by hand, never in the nightly. Tiles are committed only with my
  word.
- **Tiled numbers are DOUBLE.** Tippecanoe reads FlatGeobuf integers as
  strings, so the script casts them. Booleans come through as `true` and
  `false`; NULLs are left out of the tiles, so the page treats a missing field
  as empty.
- **A narrow tolerance, not a filter, for the slivers.** Two flood-zone
  polygons collapse at zoom 14. A miss is allowed only if the polygon is under
  10 m² and has no structure inside, and every one is printed as an `ALLOWED`
  line. Any other miss fails. The tolerance is set for the flood zones only
  (and was allowed for buildings, but none are needed now).
- **A building's band is from its outline** (FEMA's any-part rule); the point
  band stays for comparison. A 1 m sensitivity run shrinks each outline 1 m
  inward: 96.5% of SFHA buildings (18,288 of 18,951) and 98.0% of 500-year
  buildings (33,679 of 34,369) still touch the zone, so a few percent depend on
  a marginal touch.
- **USA Structures for the outlines.** It has 397,288 buildings for the state.
  It is added by hand, outside the nightly, with its own silver table, contract
  and lake registration. Why not Overture:
  [`docs/architecture-decisions.md`](../docs/architecture-decisions.md).
- **The link is by location, not by ID.** An NSI point links to the nearest
  building within 20 m (ties go to the lowest `BUILD_ID`), measured in
  `measure_crs`. The NSI `usastrucid` matches a `BUILD_ID` for only 12.9% of
  points; where both links exist, 99.97% agree, so the ID is right where it
  exists and location covers nearly everything.
- **Trimmed columns.** Dropping three columns from the buildings layer cut it
  from 48.31 MB to 21.48 MB (56%). A clicked building can no longer be traced
  to the lake by ID.
- **Town totals count buildings by outline.** `lake.unit_flood_summary` comes
  from the building layer (the any-part rule), so the town numbers match the
  outlines. The older subbasin tables (`lake.huc12_summary`) counted NSI points
  and are no longer on the map.
- **Towns, not subbasins.** Policies and claims are reported by county and
  census tract, not by watershed, so the map's areas became towns. The
  subbasin and gauge layers left the map; their tables and exports stay in the
  pipeline.
- **One color scale for three views.** The 100-year, additional-risk and
  500-year views share breaks computed from the 500-year values, so the colors
  compare. The insurance and claims measures do not depend on the band; the
  policy ratio and the change in policies have fixed classes, and a town with
  no value is hatched, never colored as zero.
- **Policies are estimates by town.** Policies and claims are located by census
  tract and split across towns by where the tract's buildings are (transforms
  60 to 64), so a town's figure is an estimate. A policy is an insured unit,
  not a building, so a ratio of 100 or more means many policies per building,
  not full coverage.
- **One merged basemap style.** OpenFreeMap's Positron and Liberty share one
  vector source. The page loads both layer sets into one style and switches
  visibility by zoom: Positron below zoom 13 and Liberty from 13. The
  "Detailed streets" switch follows that and can be set either way at any zoom,
  until the zoom next crosses 13. USGS Imagery is the other choice. Switching
  styles would drop the data layers and flash.
- **USGS imagery, not Esri.** USGS Imagery Only is served to zoom 16 and fades
  out by 17. I did not use Esri World Imagery: the published agreements I read
  give no permission for keyless raw tile use on a public site.
- **The basemap's own buildings are hidden in every mode.** OpenStreetMap's
  buildings are patchy and look like our data.
- **The AOI outline is drawn from shoreline-clipped counties.** The TIGER/Line
  counties include coastal water (4,001.5 km² against 2,843.4 km²); 1,159.2 km²
  of the old outline lies outside the new one.
- **All words are in `config.js`.** Labels, hints, legend text, popup fields
  and About text can change without touching `app.js`.
- **Published with GitHub Actions.** The workflow runs when anything under
  `web/` changes on `main`, and by hand.

## Results

**The live map:** <https://pamelaagreen.github.io/natural_hazard_pipeline/>

**NSI points undercount flood exposure.** For matched buildings (those with at
least one NSI point), the band by outline against the band by point:

| | By outline | By point | Missed by points |
|---|---:|---:|---:|
| SFHA, buildings | 15,132 | 12,169 | 2,990 (19.8%) |
| SFHA, structure value | $12,527.2M | $7,304.8M | $5,239.4M (41.8%) |
| SFHA, people at night | 46,456 | 30,802 | 15,754 |
| SFHA, people by day | 62,256 | 33,729 | 28,623 |
| 500-year, buildings | 27,925 | 24,636 | 3,308 (11.8%) |
| 500-year, structure value | $22,124.3M | $18,122.6M | $4,010.4M (18.1%) |
| 500-year, people at night | 87,755 | 71,255 | 16,570 |
| 500-year, people by day | 123,160 | 95,480 | 27,708 |

"Missed by points" counts buildings the outline puts in the zone and the point
puts outside it. It is not "by outline minus by point", because a few buildings
go the other way (27 in the SFHA case). Counting every building (matched or not), 18,951 are in the SFHA by outline
and 34,369 in the 500-year extent. The cross-tab of matched buildings (outline
band, point band) has 12,142 SFHA/SFHA, 1,858 SFHA/0.2 PCT, 1,132
SFHA/OUTSIDE, 10,600 0.2 PCT/0.2 PCT, 2,176 0.2 PCT/OUTSIDE and 305,831
OUTSIDE/OUTSIDE, with 17 0.2 PCT/SFHA, 9 OUTSIDE/0.2 PCT and 10 OUTSIDE/SFHA.

**The export checks.** All seven files pass: rows exported equal lake rows, the
feature count at the maximum zoom equals lake rows (the flood zones with 2
allowed sub-pixel misses, `44005C_126` and `44005C_331`), and every size is
under the card's target.

## Limits

**Building outline accuracy.** The flood band is set by the outline, so an
offset outline can change a building's band. The 1 m test shows how much:
shrinking each outline by 1 m still leaves 96.5% of 100-year (SFHA) buildings
and 98.0% of 500-year buildings touching the zone. The outlines are
approximate, and the map's About panel says they can be offset by a few metres
from the imagery.

## Lessons

- **Collapsed slivers look like a missing-data bug.** The flood-zone check
  failed by two polygons, 0.1 m² and 7.8 m², too thin for one zoom-14 pixel
  (about 0.45 m). They were valid, with no structure inside. I did not loosen
  the check; I wrote a narrow tolerance, tested that it fails when it should,
  and listed the polygons in every report.
- **Integers and booleans change type on the way into tiles.** FlatGeobuf
  integers become strings in tippecanoe, so they are cast to DOUBLE;
  `matched` stays a real boolean; NULLs vanish. The card and config first said
  "cast to integer", which was wrong, and the first small build showed it.
- **A `.gitignore` line without a slash hid a folder.** `data/` also matched
  `web/data/`. The fix was `/data/`. And Python's built-in server ignores Range
  requests, so the map would not start against it.
- **A card's estimate from one county was far off.** I scaled Providence County
  to about 20 MB for the whole AOI; the real buildings build was 48.31 MB with
  15 columns, and 21.48 MB after trimming. Measure on the real build.
- **A pin on a release can break.** A source's pinned release was removed and
  the nightly reported DEGRADED, but the contract gate passed the table because
  its freshness limit is long.
- **Check data on the ground.** A source's gaps hid in the overall figure and
  showed up by tract. A probe of another source against the worst tracts took
  six requests and decided the switch.
- **A source switch leaves stale numbers behind.** After the switch, the card,
  skill and notes still held the old counts. The check is to search the repo
  for the old number, then to re-measure the ones that cannot just be replaced.
- **A claim in a note can be nearly true.** I wrote that ALAND and AWATER were
  "the same values" in two Census files; they differ by under 0.01%. The note
  now says they are the same measure.
- **Define a term once.** My first 500-year sensitivity counted only the 0.2%
  band (14,989 of 15,418), not the SFHA plus the 0.2% band that the header
  defines. Redone the right way it is 33,679 of 34,369.
- **Compute totals by query, never by hand.** Same lesson as step 08, and the
  reason every number here was re-queried before it was written.

## Not done here

- **RIGIS imagery.** The state's own imagery could replace the USGS imagery
  past zoom 16; not done.
- **Subbasins and USGS gauge locations on the map.** The map no longer shows
  them, and the gauge-gap outline went with them. `lake.huc12_summary`, `lake.huc12_occupancy`
  and the gauge tables are still built nightly.
- **Policies and claims not placed in a town.** Records with a county but no
  usable tract are counted for the county only (the `unit_not_assigned` file);
  records with no county are in no total.
- **A look at the town layer in a browser.** The tiles and the page's
  numbers were checked against the lake; how the hatching and the colors look
  was not checked by tool.
- **Other browsers and devices.** Tested in headless Chrome only; no Safari,
  Firefox, real phone, or keyboard-only pass on the basemap radios.
- **The nightly does not re-export the tiles.** They are exported by hand, so
  they can lag the lake.
