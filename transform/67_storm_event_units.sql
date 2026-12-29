-- transform/67_storm_event_units.sql
-- WHAT: one row per flood event and town/city (grain key: event_id, unit_type,
--   unit_id). An event placed in no town/city has one row with unit_type 'aoi',
--   so every event of transform 66 is here at least once.
--
-- PURPOSE: where each flood event counts, for the timeline of each town/city
--   and of the whole AOI.
--
-- SOURCES: lake.storm_flood_events (66), lake.silver_storm_events_locations
--   (the location points), lake.reporting_units (59),
--   lake.silver_nws_forecast_zones (configs/23), lake.silver_gnis_places
--   (configs/24) and configs/_place_names.csv (the hand list).
--
-- THE THREE METHODS
--   'points' (county-based events with location points): the event goes to
--     every town/city holding any of its points. A point in no town/city goes
--     to the nearest one within 500 m; farther than that, it places nothing.
--     points = how many of the event's points fell in the unit.
--     PRECISION: the best there is, but a point is a range and direction from
--     a named place or a typed coordinate (1 to 5 decimals), not the flooded
--     area.
--   'name' (county-based events with no location points): begin_location and
--     end_location are each mapped to a town/city, and the event goes to each
--     town/city they map to. In this order:
--       'town'  the name is a town/city name
--       'hand'  the name is in configs/_place_names.csv
--       'gnis'  the name is a GNIS populated place: the town/city its point
--               falls in, or the nearest within 500 m
--     Names are compared in capitals, without spaces or punctuation, with
--     VLY, SHRS, PT, VLG, JCT, ARPT and IS written out. A name that fits
--     several towns/cities counts only if just one of them is in the event's
--     county. begin_match and end_match record the way each name mapped to the
--     row's unit (null when it did not).
--     PRECISION: lower than points. The name is the reference place of the
--     report, and a flood can lie miles from it.
--   'zone' (zone-based events, inland or coastal): the event goes to every
--     town/city with more than 5% of its area in the zone, measured in
--     EPSG:5070 (measure_crs, configs/_aoi.yaml) on the cartographic
--     boundaries. PRECISION: the lowest; the whole zone, not a flooded place.
--
-- LOCATION UNCERTAIN (location_uncertain, on the rows of an event placed by
--   points): none of the event's points falls in (or, within 500 m, nearest
--   to) the town/city begin_location maps to (town name, hand list or GNIS,
--   the rules of 'name' above). All the points are compared because placement
--   uses all of them. Transform 69 is a different check, of the begin point
--   alone. 33 events on 2026-12-29. Placement is unchanged: still by points.
--
-- GNIS COORDINATES ARE NEVER AN EVENT'S LOCATION: GNIS only turns a place name
--   into a town/city. A village on a town line maps to the town its GNIS point
--   falls in.
--
-- THE HAND LIST: names that neither a town name nor GNIS settles, or that a
--   person wants settled a given way, one per line, marked method 'hand'. It
--   belongs to one AOI: the run stops if it names a town/city that is not in
--   lake.reporting_units.
--
-- PLACED IN NO TOWN/CITY: unit_type 'aoi', unit_id 'AOI', method null, and
--   unplaced_reason says why.
--
-- UNIT COLUMNS: unit_type, unit_id, unit_name, unit_kind, county_fips, from
--   lake.reporting_units (59), as in the other unit tables.
--
-- WHAT IT HELD AT DESIGN TIME (Rhode Island, 2026-12-28): 344 events.

-- the hand list must fit this AOI
SELECT error('configs/_place_names.csv: ' || h.place_name || ' -> ' || h.unit_name
             || ' is not a town/city of this AOI, or method is not hand')
FROM read_csv('configs/_place_names.csv', header = true, comment = '#', all_varchar = true) h
LEFT JOIN lake.reporting_units u ON u.unit_name = h.unit_name
WHERE u.unit_id IS NULL OR h.method IS DISTINCT FROM 'hand';

-- the form names are compared in
CREATE OR REPLACE TEMP MACRO name_key(s) AS
  regexp_replace(
    regexp_replace(regexp_replace(regexp_replace(regexp_replace(
    regexp_replace(regexp_replace(regexp_replace(upper(s),
      '\bVLY\b', 'VALLEY', 'g'), '\bSHRS\b', 'SHORES', 'g'), '\bPT\b', 'POINT', 'g'),
      '\bVLG\b', 'VILLAGE', 'g'), '\bJCT\b', 'JUNCTION', 'g'), '\bARPT\b', 'AIRPORT', 'g'),
      '\bIS\b', 'ISLAND', 'g'),
    '[^A-Z0-9]', '', 'g');

CREATE OR REPLACE TABLE lake.storm_event_units AS
WITH
u AS (
  SELECT unit_type, unit_id, unit_name, unit_kind, county_fips,
         ST_Transform(geometry, 'EPSG:4326', 'EPSG:5070', true) AS g
  FROM lake.reporting_units
),

-- points
pt AS (
  SELECT e.event_id, l.LOCATION_INDEX AS i,
         ST_Transform(l.geometry, 'EPSG:4326', 'EPSG:5070', true) AS g
  FROM lake.storm_flood_events e
  JOIN lake.silver_storm_events_locations l ON l.EVENT_ID = e.event_id
  WHERE e.cz_type = 'C'
),
pt_unit AS (   -- one town/city per point: the one holding it, else the nearest
  SELECT pt.event_id, pt.i, arg_min(u.unit_id, (ST_Distance(u.g, pt.g), u.unit_id)) AS unit_id
  FROM pt JOIN u ON ST_DWithin(u.g, pt.g, 500)
  GROUP BY pt.event_id, pt.i
),
by_points AS (
  SELECT event_id, unit_id, 'points' AS method, count(*) AS points,
         NULL::VARCHAR AS begin_match, NULL::VARCHAR AS end_match
  FROM pt_unit
  GROUP BY event_id, unit_id
),

-- names
ev_name AS (   -- the names of county events
  SELECT e.event_id, e.county_fips, x.which, name_key(x.place) AS k
  FROM lake.storm_flood_events e,
       LATERAL (VALUES ('begin', e.begin_location), ('end', e.end_location)) x(which, place)
  WHERE e.cz_type = 'C' AND x.place IS NOT NULL
),
gnis AS (
  SELECT p.feature_id, name_key(any_value(p.feature_name)) AS k,
         arg_min(u.unit_id, (ST_Distance(u.g, p.g), u.unit_id)) AS unit_id
  FROM (SELECT feature_id, feature_name,
               ST_Transform(geometry, 'EPSG:4326', 'EPSG:5070', true) AS g
        FROM lake.silver_gnis_places) p
  JOIN u ON ST_DWithin(u.g, p.g, 500)
  GROUP BY p.feature_id
),
known AS (   -- every name that means a town/city, and which way
  SELECT 1 AS rank, 'town' AS way, name_key(split_part(unit_name, ', ', 1)) AS k, unit_id FROM u
  UNION ALL
  SELECT 2, 'hand', name_key(h.place_name), u.unit_id
  FROM read_csv('configs/_place_names.csv', header = true, comment = '#', all_varchar = true) h
  JOIN u ON u.unit_name = h.unit_name
  UNION ALL
  SELECT 3, 'gnis', k, unit_id FROM gnis
),
candidate AS (
  SELECT DISTINCT n.event_id, n.which, n.county_fips, m.rank, m.way, m.unit_id, u.county_fips AS unit_county
  FROM ev_name n
  JOIN known m ON m.k = n.k
  JOIN u ON u.unit_id = m.unit_id
),
settled AS (   -- per name and way: the only fit, or the only one in the county
  SELECT event_id, which, rank, way,
         CASE WHEN count(*) = 1 THEN min(unit_id)
              WHEN count(*) FILTER (unit_county = county_fips) = 1
              THEN min(unit_id) FILTER (unit_county = county_fips) END AS unit_id
  FROM candidate
  GROUP BY event_id, which, rank, way
),
mapped AS (   -- the first way that settles each name
  SELECT event_id, which, arg_min(way, rank) AS way, arg_min(unit_id, rank) AS unit_id
  FROM settled
  WHERE unit_id IS NOT NULL
  GROUP BY event_id, which
),
by_name AS (
  SELECT event_id, unit_id, 'name' AS method, NULL::BIGINT AS points,
         min(way) FILTER (which = 'begin') AS begin_match,
         min(way) FILTER (which = 'end') AS end_match
  FROM mapped
  WHERE event_id NOT IN (SELECT event_id FROM pt)   -- points win
  GROUP BY event_id, unit_id
),

-- location uncertain: no point of the event is in the named place's town/city
uncertain AS (
  SELECT m.event_id
  FROM mapped m
  WHERE m.which = 'begin'
    AND m.event_id IN (SELECT event_id FROM pt_unit)
    AND NOT EXISTS (SELECT 1 FROM pt_unit p WHERE p.event_id = m.event_id AND p.unit_id = m.unit_id)
),

-- zones
zone AS (
  SELECT ZONE AS zone_code, ST_Union_Agg(ST_Transform(geometry, 'EPSG:4326', 'EPSG:5070', true)) AS g
  FROM lake.silver_nws_forecast_zones
  GROUP BY ZONE
),
zone_unit AS (
  SELECT z.zone_code, u.unit_id
  FROM zone z JOIN u ON ST_Intersects(u.g, z.g)
  WHERE ST_Area(ST_Intersection(u.g, z.g)) > 0.05 * ST_Area(u.g)
),
by_zone AS (
  SELECT e.event_id, zu.unit_id, 'zone' AS method, NULL::BIGINT AS points,
         NULL::VARCHAR AS begin_match, NULL::VARCHAR AS end_match
  FROM lake.storm_flood_events e
  JOIN zone_unit zu ON zu.zone_code = e.zone_code
  WHERE e.cz_type = 'Z' AND e.zone_known
),

placed AS (
  SELECT * FROM by_points
  UNION ALL SELECT * FROM by_name
  UNION ALL SELECT * FROM by_zone
),
unplaced AS (
  SELECT e.event_id,
         CASE
           WHEN e.cz_type = 'Z' AND NOT e.zone_known THEN 'zone not in the current zone file'
           WHEN e.cz_type = 'Z' THEN 'no town/city has more than 5% of its area in the zone'
           WHEN EXISTS (SELECT 1 FROM pt WHERE pt.event_id = e.event_id)
             THEN 'location points over 500 m from every town/city'
           WHEN e.begin_location IS NULL AND e.end_location IS NULL
             THEN 'no location points and no place name'
           ELSE 'no location points; place name not mapped: '
                || array_to_string(list_distinct([e.begin_location, e.end_location]), ', ')
         END AS unplaced_reason
  FROM lake.storm_flood_events e
  WHERE e.event_id NOT IN (SELECT event_id FROM placed)
)
SELECT p.event_id, u.unit_type, u.unit_id, u.unit_name, u.unit_kind, u.county_fips,
       p.method, p.points, p.begin_match, p.end_match, NULL::VARCHAR AS unplaced_reason,
       p.method = 'points' AND p.event_id IN (SELECT event_id FROM uncertain) AS location_uncertain
FROM placed p
JOIN u ON u.unit_id = p.unit_id
UNION ALL
SELECT event_id, 'aoi', 'AOI', 'Area of interest', 'aoi', NULL, NULL, NULL, NULL, NULL, unplaced_reason, false
FROM unplaced
ORDER BY event_id, unit_type, unit_id;
